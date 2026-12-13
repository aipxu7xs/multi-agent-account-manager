//! 手机遥控：在局域网里用裸 `TcpListener`（不引 axum / hyper）提供一份极简 HTTP 服务，
//! 让手机浏览器能看账号状态、切换账号、给账号发一条消息。
//!
//! 结构与 `browser_bridge.rs` 对齐：
//! - 用户手动启用后才会 `bind`，未启用时绝不监听端口；
//! - 配对靠 Token（`?t=<token>`），校验通过后下发 HttpOnly 会话 Cookie；
//! - `/api/state` 只输出白名单字段，绝不整份 snapshot 出网；
//! - 切号 / 发消息直接复用 `SessionManager` 的既有方法，不另起一套发送逻辑。

use crate::browser_bridge::{constant_time_eq, generate_bridge_token};
use crate::session_manager::SessionManager;
use crate::storage::{
  AccountKey, AccountRecord, GroupChatRecord, MobileControlConfig, MobileControlStartResult,
  MobileControlStatus, DEFAULT_MOBILE_CONTROL_PORT,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

const MAX_HEAD_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const SESSION_COOKIE: &str = "maam_mobile";
/// 会话 Cookie 最长保留 30 天，实际存活时间还受 `SESSION_TTL` 限制。
const SESSION_TTL: Duration = Duration::from_secs(60 * 60 * 24 * 30);
const SESSION_COOKIE_MAX_AGE_SECS: u64 = 60 * 60 * 24 * 30;
/// 最近 5 分钟内来过请求的会话才算「已连接设备」。
const DEVICE_ALIVE: Duration = Duration::from_secs(300);
/// `/api/state` 快照缓存，避免多台手机同时轮询时反复克隆整份 snapshot。
const STATE_CACHE_TTL: Duration = Duration::from_millis(1200);
/// 发消息最多等这么久，超时就返回「已发送，等待回复」由页面继续轮询。
const SEND_WAIT: Duration = Duration::from_secs(20);
const CONFIG_FILE_NAME: &str = "mobile-control.json";

// ---------------------------------------------------------------------------
// 纯函数：鉴权判定 / 局域网地址 / 配对链接 / 精简快照
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MobileAuth {
  /// 请求里带了正确的 `?t=<token>`，应当下发会话 Cookie。
  Pair,
  /// 会话 Cookie 有效。
  Authenticated,
  /// 没有任何有效凭据。
  Denied,
}

fn find_header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
  headers
    .iter()
    .find(|(k, _)| k == name)
    .map(|(_, v)| v.as_str())
}

/// 从 `Cookie` 头里取出指定名字的值（可能有多条 Cookie 头）。
pub(crate) fn cookie_value(headers: &[(String, String)], name: &str) -> Option<String> {
  for (key, raw) in headers {
    if key != "cookie" {
      continue;
    }
    for part in raw.split(';') {
      let item = part.trim();
      if let Some((k, v)) = item.split_once('=') {
        if k.trim() == name {
          let value = v.trim();
          if !value.is_empty() {
            return Some(value.to_string());
          }
        }
      }
    }
  }
  None
}

/// 从 query string 里取出指定参数（Token 是十六进制串，不需要百分号解码）。
pub(crate) fn query_param(raw_query: &str, key: &str) -> Option<String> {
  for pair in raw_query.split('&') {
    let item = pair.trim();
    if item.is_empty() {
      continue;
    }
    let (k, v) = match item.split_once('=') {
      Some(kv) => kv,
      None => (item, ""),
    };
    if k.trim() == key {
      let value = v.trim();
      if !value.is_empty() {
        return Some(value.to_string());
      }
    }
  }
  None
}

/// 鉴权判定：`?t=` 配对成功下发新会话，否则只认已登记的会话 Cookie。
pub(crate) fn decide_auth(
  expected_token: &str,
  raw_path: &str,
  raw_query: &str,
  headers: &[(String, String)],
  session_known: impl Fn(&str) -> bool,
) -> MobileAuth {
  let token = expected_token.trim();
  let pairing_route = matches!(raw_path, "/" | "/index.html");
  if pairing_route && !token.is_empty() {
    if let Some(candidate) = query_param(raw_query, "t") {
      if constant_time_eq(candidate.trim(), token) {
        return MobileAuth::Pair;
      }
    }
  }
  if let Some(session) = cookie_value(headers, SESSION_COOKIE) {
    if session_known(session.trim()) {
      return MobileAuth::Authenticated;
    }
  }
  MobileAuth::Denied
}

/// 可对外暴露的局域网 IPv4：排除回环、169.254.*（link-local）与不可用地址。
pub(crate) fn is_pairing_lan_ipv4(ip: Ipv4Addr) -> bool {
  !ip.is_loopback()
    && !ip.is_link_local()
    && !ip.is_unspecified()
    && !ip.is_broadcast()
    && !ip.is_multicast()
}

fn enumerate_pairing_ipv4() -> Vec<Ipv4Addr> {
  let mut out: Vec<Ipv4Addr> = Vec::new();
  if let Ok(ifaces) = if_addrs::get_if_addrs() {
    for iface in ifaces {
      if iface.is_loopback() {
        continue;
      }
      if let IpAddr::V4(ip) = iface.ip() {
        if is_pairing_lan_ipv4(ip) && !out.contains(&ip) {
          out.push(ip);
        }
      }
    }
  }
  if out.is_empty() {
    if let Some(ip) = crate::sync_bundle::detect_lan_ipv4() {
      if is_pairing_lan_ipv4(ip) {
        out.push(ip);
      }
    }
  }
  out
}

/// 把局域网地址拼成配对链接：`http://<ip>:<port>/?t=<token>`。
pub(crate) fn build_pairing_urls(ips: &[Ipv4Addr], port: u16, token: &str) -> Vec<String> {
  let token = token.trim();
  if token.is_empty() {
    return Vec::new();
  }
  ips.iter()
    .filter(|ip| is_pairing_lan_ipv4(**ip))
    .map(|ip| format!("http://{ip}:{port}/?t={token}"))
    .collect()
}

fn pairing_urls(port: u16, token: &str) -> Vec<String> {
  let urls = build_pairing_urls(&enumerate_pairing_ipv4(), port, token);
  if !urls.is_empty() {
    return urls;
  }
  // 没有可用网卡（离线 / 全部是回环）时给出本机地址，方便同机调试。
  let token = token.trim();
  if token.is_empty() {
    return Vec::new();
  }
  vec![format!("http://127.0.0.1:{port}/?t={token}")]
}

/// `/api/state` 的输入：只接受能取到白名单字段的引用，其余内容一律不外泄。
pub(crate) struct MobileStateSource<'a> {
  pub accounts: &'a [AccountRecord],
  pub active: Option<&'a AccountKey>,
  pub groups: &'a [GroupChatRecord],
}

/// 构造 `/api/state` 响应体。
///
/// 白名单字段：account = uuid / providerId / alias / authState / quotaText，
/// active = providerId / uuid，group = id / name。
/// 消息正文、media、cookie、代理等一律不输出。
pub(crate) fn build_mobile_state(src: &MobileStateSource<'_>) -> Value {
  let accounts: Vec<Value> = src
    .accounts
    .iter()
    .map(|acc| {
      json!({
        "uuid": acc.uuid.clone(),
        "providerId": acc.provider_id.as_str(),
        "alias": acc.alias.clone(),
        "authState": acc.auth_state,
        "quotaText": acc.quota_text.clone().unwrap_or_default(),
      })
    })
    .collect();
  let active = src.active.map(|key| {
    json!({
      "providerId": key.provider_id.as_str(),
      "uuid": key.uuid.clone(),
    })
  });
  let groups: Vec<Value> = src
    .groups
    .iter()
    .map(|group| json!({ "id": group.id.clone(), "name": group.name.clone() }))
    .collect();
  json!({ "accounts": accounts, "active": active, "groups": groups })
}

// ---------------------------------------------------------------------------
// 极简 HTTP 报文
// ---------------------------------------------------------------------------

struct HttpRequest {
  method: String,
  path: String,
  query: String,
  headers: Vec<(String, String)>,
  body: Vec<u8>,
}

struct HttpResponse {
  status: u16,
  content_type: &'static str,
  headers: Vec<String>,
  body: Vec<u8>,
}

impl HttpResponse {
  fn new(status: u16, content_type: &'static str, body: Vec<u8>) -> Self {
    Self {
      status,
      content_type,
      headers: Vec::new(),
      body,
    }
  }

  fn json(status: u16, value: Value) -> Self {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
    Self::new(status, "application/json; charset=utf-8", body)
  }

  fn html(body: &str) -> Self {
    Self::new(200, "text/html; charset=utf-8", body.as_bytes().to_vec())
  }

  fn text(status: u16, body: &str) -> Self {
    Self::new(status, "text/plain; charset=utf-8", body.as_bytes().to_vec())
  }

  fn redirect(location: &str) -> Self {
    Self::new(302, "text/plain; charset=utf-8", Vec::new()).with_header(format!(
      "Location: {location}"
    ))
  }

  fn with_header(mut self, header: String) -> Self {
    self.headers.push(header);
    self
  }
}

fn status_reason(status: u16) -> &'static str {
  match status {
    200 => "OK",
    204 => "No Content",
    302 => "Found",
    400 => "Bad Request",
    401 => "Unauthorized",
    404 => "Not Found",
    405 => "Method Not Allowed",
    500 => "Internal Server Error",
    _ => "OK",
  }
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
  if needle.is_empty() || haystack.len() < needle.len() {
    return None;
  }
  haystack
    .windows(needle.len())
    .position(|window| window == needle)
}

async fn read_request(stream: &mut TcpStream) -> Result<HttpRequest, String> {
  let mut buf: Vec<u8> = Vec::with_capacity(1024);
  let mut chunk = [0u8; 4096];
  let head_end = loop {
    if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
      break pos;
    }
    if buf.len() > MAX_HEAD_BYTES {
      return Err("请求头过大".to_string());
    }
    match tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk)).await {
      Ok(Ok(0)) => return Err("连接已关闭".to_string()),
      Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
      Ok(Err(err)) => return Err(format!("读取请求失败: {err}")),
      Err(_) => return Err("读取请求超时".to_string()),
    }
  };

  let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
  let mut lines = head.split("\r\n");
  let request_line = lines.next().unwrap_or_default();
  let mut parts = request_line.split_whitespace();
  let method = parts.next().unwrap_or_default().to_ascii_uppercase();
  let target = parts.next().unwrap_or("/").to_string();
  let (path, query) = match target.split_once('?') {
    Some((p, q)) => (p.to_string(), q.to_string()),
    None => (target, String::new()),
  };
  let mut headers: Vec<(String, String)> = Vec::new();
  for line in lines {
    if line.trim().is_empty() {
      continue;
    }
    if let Some((key, value)) = line.split_once(':') {
      headers.push((key.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
  }

  let declared_len = find_header(&headers, "content-length")
    .and_then(|raw| raw.parse::<usize>().ok())
    .unwrap_or(0);
  if declared_len > MAX_BODY_BYTES {
    return Err("请求体过大".to_string());
  }
  let mut body = buf[head_end + 4..].to_vec();
  while body.len() < declared_len {
    match tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk)).await {
      Ok(Ok(0)) => break,
      Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
      Ok(Err(err)) => return Err(format!("读取请求体失败: {err}")),
      Err(_) => return Err("读取请求体超时".to_string()),
    }
  }
  body.truncate(declared_len.min(MAX_BODY_BYTES));

  Ok(HttpRequest {
    method,
    path,
    query,
    headers,
    body,
  })
}

async fn write_response(stream: &mut TcpStream, response: HttpResponse) {
  let mut head = format!(
    "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n",
    response.status,
    status_reason(response.status),
    response.content_type,
    response.body.len()
  );
  head.push_str(
    "Content-Security-Policy: default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:\r\n",
  );
  for header in &response.headers {
    head.push_str(header);
    head.push_str("\r\n");
  }
  head.push_str("\r\n");
  let _ = stream.write_all(head.as_bytes()).await;
  if !response.body.is_empty() {
    let _ = stream.write_all(&response.body).await;
  }
  let _ = stream.flush().await;
}

// ---------------------------------------------------------------------------
// 运行时
// ---------------------------------------------------------------------------

struct MobileServer {
  stop: oneshot::Sender<()>,
  handle: tauri::async_runtime::JoinHandle<()>,
}

pub struct MobileBridgeRuntime {
  config: StdMutex<MobileControlConfig>,
  running: AtomicBool,
  bound_port: AtomicU16,
  generation: AtomicU64,
  last_error: StdMutex<Option<String>>,
  pairing_urls: StdMutex<Vec<String>>,
  sessions: Arc<StdMutex<HashMap<String, Instant>>>,
  state_cache: StdMutex<Option<(Instant, Value)>>,
  server: tokio::sync::Mutex<Option<MobileServer>>,
  lifecycle: tokio::sync::Mutex<()>,
}

impl MobileBridgeRuntime {
  fn new(config: MobileControlConfig) -> Self {
    Self {
      config: StdMutex::new(config),
      running: AtomicBool::new(false),
      bound_port: AtomicU16::new(0),
      generation: AtomicU64::new(0),
      last_error: StdMutex::new(None),
      pairing_urls: StdMutex::new(Vec::new()),
      sessions: Arc::new(StdMutex::new(HashMap::new())),
      state_cache: StdMutex::new(None),
      server: tokio::sync::Mutex::new(None),
      lifecycle: tokio::sync::Mutex::new(()),
    }
  }

  fn config(&self) -> MobileControlConfig {
    self
      .config
      .lock()
      .map(|guard| guard.clone())
      .unwrap_or_default()
  }

  fn connected_devices(&self) -> usize {
    let Ok(mut guard) = self.sessions.lock() else {
      return 0;
    };
    guard.retain(|_, seen| seen.elapsed() < SESSION_TTL);
    guard
      .values()
      .filter(|seen| seen.elapsed() < DEVICE_ALIVE)
      .count()
  }

  fn touch_session(&self, session: &str) -> bool {
    let Ok(mut guard) = self.sessions.lock() else {
      return false;
    };
    match guard.get_mut(session) {
      Some(seen) if seen.elapsed() < SESSION_TTL => {
        *seen = Instant::now();
        true
      }
      Some(_) => {
        guard.remove(session);
        false
      }
      None => false,
    }
  }

  fn remember_session(&self, session: &str) {
    if let Ok(mut guard) = self.sessions.lock() {
      guard.insert(session.to_string(), Instant::now());
    }
  }

  fn qr_svg(&self) -> Option<String> {
    let url = self
      .pairing_urls
      .lock()
      .ok()
      .and_then(|guard| guard.first().cloned())?;
    crate::sync_bundle::render_qr_svg(&url).ok()
  }

  pub fn status(&self) -> MobileControlStatus {
    let cfg = self.config();
    let running = self.running.load(Ordering::SeqCst);
    let port = if running {
      self.bound_port.load(Ordering::SeqCst)
    } else {
      cfg.port
    };
    let urls = if running {
      self
        .pairing_urls
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
    } else {
      Vec::new()
    };
    MobileControlStatus {
      enabled: cfg.enabled,
      running,
      port,
      urls,
      connected_devices: self.connected_devices(),
      qr_svg: if running { self.qr_svg() } else { None },
      last_error: self.last_error.lock().ok().and_then(|guard| guard.clone()),
    }
  }

  async fn shutdown(&self) {
    if let Some(server) = self.server.lock().await.take() {
      let _ = server.stop.send(());
      let _ = tokio::time::timeout(Duration::from_millis(600), server.handle).await;
    }
    self.running.store(false, Ordering::SeqCst);
    if let Ok(mut guard) = self.pairing_urls.lock() {
      guard.clear();
    }
  }

  async fn apply(
    self: &Arc<Self>,
    app: &AppHandle,
    mgr: &Arc<SessionManager>,
    next: MobileControlConfig,
  ) -> Result<(), String> {
    let _guard = self.lifecycle.lock().await;
    self.generation.fetch_add(1, Ordering::SeqCst);
    self.shutdown().await;
    if let Ok(mut guard) = self.config.lock() {
      *guard = next.clone();
    }
    if let Ok(mut guard) = self.last_error.lock() {
      *guard = None;
    }
    if let Ok(mut guard) = self.state_cache.lock() {
      *guard = None;
    }
    save_config(app, &next)?;

    if !next.enabled {
      return Ok(());
    }

    let port = if next.port >= 1024 {
      next.port
    } else {
      DEFAULT_MOBILE_CONTROL_PORT
    };
    let token = next.token.trim().to_string();
    if token.is_empty() {
      let message = "配对密钥为空，请重新启用手机遥控".to_string();
      if let Ok(mut guard) = self.last_error.lock() {
        *guard = Some(message.clone());
      }
      return Err(message);
    }

    let listener = match TcpListener::bind(("0.0.0.0", port)).await {
      Ok(listener) => listener,
      Err(err) => {
        let message = format!("绑定端口 {port} 失败: {err}");
        if let Ok(mut guard) = self.last_error.lock() {
          *guard = Some(message.clone());
        }
        return Err(message);
      }
    };

    if let Ok(mut guard) = self.pairing_urls.lock() {
      *guard = pairing_urls(port, &token);
    }
    self.bound_port.store(port, Ordering::SeqCst);
    self.running.store(true, Ordering::SeqCst);

    let generation = self.generation.load(Ordering::SeqCst);
    let (stop_tx, mut stop_rx) = oneshot::channel::<()>();
    let rt = Arc::clone(self);
    let mgr_owned = Arc::clone(mgr);
    let app_owned = app.clone();
    let handle = tauri::async_runtime::spawn(async move {
      loop {
        tokio::select! {
          _ = &mut stop_rx => break,
          accepted = listener.accept() => {
            match accepted {
              Ok((stream, _peer)) => {
                let rt_conn = Arc::clone(&rt);
                let mgr_conn = Arc::clone(&mgr_owned);
                let app_conn = app_owned.clone();
                tauri::async_runtime::spawn(async move {
                  rt_conn.serve(stream, mgr_conn, app_conn).await;
                });
              }
              Err(err) => {
                if let Ok(mut guard) = rt.last_error.lock() {
                  *guard = Some(format!("手机遥控服务接收连接失败: {err}"));
                }
                break;
              }
            }
          }
        }
      }
      if rt.generation.load(Ordering::SeqCst) == generation {
        rt.running.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = rt.pairing_urls.lock() {
          guard.clear();
        }
      }
    });
    *self.server.lock().await = Some(MobileServer {
      stop: stop_tx,
      handle,
    });
    Ok(())
  }

  async fn serve(self: Arc<Self>, mut stream: TcpStream, mgr: Arc<SessionManager>, app: AppHandle) {
    let response = match read_request(&mut stream).await {
      Ok(request) => self.route(request, mgr, app).await,
      Err(message) => HttpResponse::text(400, &message),
    };
    write_response(&mut stream, response).await;
  }

  async fn route(
    &self,
    request: HttpRequest,
    mgr: Arc<SessionManager>,
    app: AppHandle,
  ) -> HttpResponse {
    let token = self.config().token;
    let decision = decide_auth(
      &token,
      &request.path,
      &request.query,
      &request.headers,
      |session| self.touch_session(session),
    );

    match decision {
      MobileAuth::Pair => {
        let session = generate_bridge_token();
        self.remember_session(&session);
        let mut response = HttpResponse::redirect("/");
        response.headers.push(format!(
          "Set-Cookie: {SESSION_COOKIE}={session}; HttpOnly; Path=/; SameSite=Lax; Max-Age={SESSION_COOKIE_MAX_AGE_SECS}"
        ));
        response
      }
      MobileAuth::Denied => {
        if request.path.starts_with("/api/") {
          HttpResponse::json(
            401,
            json!({ "ok": false, "error": "未配对或配对已失效，请在电脑上重新扫码" }),
          )
        } else {
          HttpResponse::new(
            401,
            "text/html; charset=utf-8",
            PAIRING_REQUIRED_PAGE.as_bytes().to_vec(),
          )
        }
      }
      MobileAuth::Authenticated => match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => HttpResponse::html(MOBILE_PAGE),
        ("GET", "/api/state") => HttpResponse::json(200, self.state_json(&mgr).await),
        ("POST", "/api/switch") => self.handle_switch(&request, &mgr, &app).await,
        ("POST", "/api/send") => self.handle_send(&request, &mgr, &app).await,
        ("GET", "/favicon.ico") => HttpResponse::new(204, "text/plain; charset=utf-8", Vec::new()),
        ("GET", _) | ("POST", _) => HttpResponse::json(404, json!({ "ok": false, "error": "接口不存在" })),
        _ => HttpResponse::json(405, json!({ "ok": false, "error": "不支持的请求方法" })),
      },
    }
  }

  async fn state_json(&self, mgr: &Arc<SessionManager>) -> Value {
    if let Ok(guard) = self.state_cache.lock() {
      if let Some((built_at, value)) = guard.as_ref() {
        if built_at.elapsed() < STATE_CACHE_TTL {
          return value.clone();
        }
      }
    }
    let snapshot = mgr.get_snapshot().await;
    let value = build_mobile_state(&MobileStateSource {
      accounts: &snapshot.accounts,
      active: snapshot.active_account.as_ref(),
      groups: &snapshot.group_chats,
    });
    if let Ok(mut guard) = self.state_cache.lock() {
      *guard = Some((Instant::now(), value.clone()));
    }
    value
  }

  async fn handle_switch(
    &self,
    request: &HttpRequest,
    mgr: &Arc<SessionManager>,
    app: &AppHandle,
  ) -> HttpResponse {
    let Ok(body) = serde_json::from_slice::<SwitchRequest>(&request.body) else {
      return HttpResponse::json(400, json!({ "ok": false, "error": "请求格式无效" }));
    };
    // 复用桌面端同一套切号逻辑（热切换 / 保活 / 快照推送都在里面）。
    match mgr
      .switch_account(app, &body.provider_id, &body.uuid)
      .await
    {
      Ok(_) => {
        if let Ok(mut guard) = self.state_cache.lock() {
          *guard = None;
        }
        HttpResponse::json(200, json!({ "ok": true }))
      }
      Err(err) => HttpResponse::json(400, json!({ "ok": false, "error": err })),
    }
  }

  async fn handle_send(
    &self,
    request: &HttpRequest,
    mgr: &Arc<SessionManager>,
    app: &AppHandle,
  ) -> HttpResponse {
    let Ok(body) = serde_json::from_slice::<SendRequest>(&request.body) else {
      return HttpResponse::json(400, json!({ "ok": false, "error": "请求格式无效" }));
    };
    let text = body.text.trim().to_string();
    if text.is_empty() {
      return HttpResponse::json(400, json!({ "ok": false, "error": "请输入要发送的消息内容" }));
    }
    // 复用既有的单聊发送路径；回复可能很慢，这里最多等 SEND_WAIT，之后交由页面轮询。
    let (result_tx, result_rx) = oneshot::channel::<Result<(), String>>();
    let mgr_task = Arc::clone(mgr);
    let app_task = app.clone();
    let provider_id = body.provider_id;
    let uuid = body.uuid;
    tauri::async_runtime::spawn(async move {
      let outcome = mgr_task
        .send_direct_message(&app_task, &provider_id, &uuid, &text, None)
        .await
        .map(|_| ());
      let _ = result_tx.send(outcome);
    });
    match tokio::time::timeout(SEND_WAIT, result_rx).await {
      Ok(Ok(Ok(()))) => HttpResponse::json(200, json!({ "ok": true })),
      Ok(Ok(Err(err))) => HttpResponse::json(400, json!({ "ok": false, "error": err })),
      Ok(Err(_)) => HttpResponse::json(500, json!({ "ok": false, "error": "发送任务被中断" })),
      Err(_) => HttpResponse::json(200, json!({ "ok": true, "pending": true })),
    }
  }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SwitchRequest {
  provider_id: String,
  uuid: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendRequest {
  provider_id: String,
  uuid: String,
  #[serde(default)]
  text: String,
}

// ---------------------------------------------------------------------------
// 配置读写 + 单例运行时
// ---------------------------------------------------------------------------

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|err| format!("读取应用数据目录失败: {err}"))?;
  Ok(dir.join(CONFIG_FILE_NAME))
}

fn load_config(app: &AppHandle) -> MobileControlConfig {
  let Ok(path) = config_path(app) else {
    return MobileControlConfig::default();
  };
  let Ok(raw) = std::fs::read_to_string(&path) else {
    return MobileControlConfig::default();
  };
  serde_json::from_str::<MobileControlConfig>(&raw).unwrap_or_default()
}

fn save_config(app: &AppHandle, cfg: &MobileControlConfig) -> Result<(), String> {
  let path = config_path(app)?;
  if let Some(parent) = path.parent() {
    std::fs::create_dir_all(parent).map_err(|err| format!("创建配置目录失败: {err}"))?;
  }
  let raw = serde_json::to_string_pretty(cfg).map_err(|err| format!("序列化配置失败: {err}"))?;
  std::fs::write(&path, raw).map_err(|err| format!("写入手机遥控配置失败: {err}"))
}

static RUNTIME: OnceLock<Arc<MobileBridgeRuntime>> = OnceLock::new();

fn runtime(app: &AppHandle) -> Arc<MobileBridgeRuntime> {
  RUNTIME
    .get_or_init(|| Arc::new(MobileBridgeRuntime::new(load_config(app))))
    .clone()
}

pub fn status(app: &AppHandle) -> MobileControlStatus {
  runtime(app).status()
}

pub async fn start(
  app: AppHandle,
  mgr: Arc<SessionManager>,
  port: Option<u16>,
  regenerate_token: bool,
) -> Result<MobileControlStartResult, String> {
  let rt = runtime(&app);
  let mut cfg = rt.config();
  if let Some(next_port) = port {
    if next_port < 1024 {
      return Err("端口号须在 1024 ~ 65535 之间".to_string());
    }
    cfg.port = next_port;
  }
  if cfg.port < 1024 {
    cfg.port = DEFAULT_MOBILE_CONTROL_PORT;
  }
  cfg.enabled = true;
  if regenerate_token || cfg.token.trim().is_empty() {
    cfg.token = generate_bridge_token();
  }
  rt.apply(&app, &mgr, cfg.clone()).await?;
  let status = rt.status();
  Ok(MobileControlStartResult {
    port: cfg.port,
    token: cfg.token,
    urls: status.urls,
    qr_svg: status.qr_svg,
  })
}

pub async fn stop(
  app: AppHandle,
  mgr: Arc<SessionManager>,
) -> Result<MobileControlStatus, String> {
  let rt = runtime(&app);
  let mut cfg = rt.config();
  cfg.enabled = false;
  rt.apply(&app, &mgr, cfg).await?;
  Ok(rt.status())
}

/// 启动时按持久化配置恢复：只有上次手动启用过才会监听端口。
pub async fn autostart(app: AppHandle, mgr: Arc<SessionManager>) {
  let rt = runtime(&app);
  let cfg = rt.config();
  if !cfg.enabled || cfg.token.trim().is_empty() {
    return;
  }
  let _ = rt.apply(&app, &mgr, cfg).await;
}

// ---------------------------------------------------------------------------
// 手机页面
// ---------------------------------------------------------------------------

const PAIRING_REQUIRED_PAGE: &str = r##"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>需要配对</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#f6f7fb;color:#111827;padding:24px}main{max-width:360px;text-align:center}h1{font-size:18px;margin:0 0 8px}p{color:#6b7280;margin:0}@media (prefers-color-scheme:dark){body{background:#0b1120;color:#e5e7eb}p{color:#9ca3af}}</style>
</head><body><main><h1>未配对</h1><p>请在电脑端「设置 → 手机遥控」里重新扫码，或复制完整配对链接打开。</p></main></body></html>"##;

const MOBILE_PAGE: &str = r##"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<title>user · 手机遥控</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f7fb;
    --card: #ffffff;
    --text: #111827;
    --muted: #6b7280;
    --line: #e5e7eb;
    --accent: #2563eb;
    --ok: #22c55e;
    --warn: #f59e0b;
    --err: #ef4444;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1120;
      --card: #111827;
      --text: #e5e7eb;
      --muted: #9ca3af;
      --line: #1f2937;
      --accent: #3b82f6;
    }
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body {
    margin: 0;
    padding: 0 0 132px;
    background: var(--bg);
    color: var(--text);
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
  }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); flex: 0 0 auto; }
  .dot.ok { background: var(--ok); }
  .dot.err { background: var(--err); }
  .head-main { flex: 1 1 auto; min-width: 0; }
  .head-title { font-weight: 600; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .head-sub { color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  main { padding: 12px 12px 0; }
  .group-title { margin: 10px 4px 6px; color: var(--muted); font-size: 12px; letter-spacing: .04em; text-transform: uppercase; }
  .acc {
    width: 100%;
    display: block;
    text-align: left;
    padding: 12px 14px;
    margin-bottom: 8px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--card);
    color: var(--text);
    font: inherit;
  }
  .acc.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent) inset; }
  .acc-row { display: flex; align-items: center; gap: 8px; }
  .acc-name { font-weight: 600; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag { flex: 0 0 auto; font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); }
  .tag.on { color: var(--ok); border-color: var(--ok); }
  .tag.off { color: var(--err); border-color: var(--err); }
  .acc-meta { margin-top: 4px; color: var(--muted); font-size: 12px; display: flex; gap: 10px; flex-wrap: wrap; }
  .empty { color: var(--muted); font-size: 13px; padding: 18px 4px; }
  footer {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
    background: var(--bg);
    border-top: 1px solid var(--line);
  }
  .target { color: var(--muted); font-size: 12px; margin-bottom: 6px; }
  .compose { display: flex; align-items: flex-end; gap: 8px; }
  textarea {
    flex: 1 1 auto;
    min-height: 44px;
    max-height: 120px;
    resize: none;
    padding: 10px 12px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--card);
    color: var(--text);
    font: inherit;
  }
  textarea:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
  button.primary {
    flex: 0 0 auto;
    min-width: 72px;
    height: 44px;
    border: none;
    border-radius: 12px;
    background: var(--accent);
    color: #ffffff;
    font: inherit;
    font-weight: 600;
  }
  button.primary:disabled { opacity: .55; }
  button.ghost {
    flex: 0 0 auto;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
  }
  .toast {
    position: fixed;
    left: 50%;
    bottom: 148px;
    transform: translateX(-50%);
    max-width: 88vw;
    padding: 8px 14px;
    border-radius: 10px;
    background: rgba(17, 24, 39, .92);
    color: #ffffff;
    font-size: 13px;
    opacity: 0;
    transition: opacity .18s ease;
    pointer-events: none;
  }
  .toast.show { opacity: 1; }
</style>
</head>
<body>
<header>
  <span id="conn-dot" class="dot"></span>
  <div class="head-main">
    <div id="active-name" class="head-title">正在连接…</div>
    <div id="active-meta" class="head-sub">user 桌面端</div>
  </div>
  <button id="refresh-btn" class="ghost" type="button">刷新</button>
</header>
<main>
  <div class="group-title">账号</div>
  <div id="accounts"></div>
  <div id="groups-wrap" hidden>
    <div class="group-title">群聊</div>
    <div id="groups"></div>
  </div>
</main>
<footer>
  <div id="target" class="target">先选择一个账号</div>
  <div class="compose">
    <textarea id="text" rows="2" placeholder="给当前账号发一条消息…"></textarea>
    <button id="send-btn" class="primary" type="button" disabled>发送</button>
  </div>
</footer>
<div id="toast" class="toast"></div>
<script>
(function () {
  var PROVIDERS = { cue: "Cue", hark: "Hark", dot: "Dot", muse: "Muse", xiaodou: "小豆", api: "API", cli: "CLI" };
  var POLL_MS = 3000;
  var state = { accounts: [], active: null, groups: [] };
  var selected = null;
  var pollTimer = null;
  var loading = false;
  var sending = false;
  var toastTimer = null;

  function $(id) { return document.getElementById(id); }

  function providerName(id) { return PROVIDERS[id] || String(id || ""); }

  function sameKey(a, b) {
    return !!a && !!b && a.providerId === b.providerId && a.uuid === b.uuid;
  }

  function toast(message) {
    var box = $("toast");
    if (!box) return;
    box.textContent = message;
    box.className = "toast show";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.className = "toast"; }, 2600);
  }

  function setConn(kind, text) {
    var dot = $("conn-dot");
    if (dot) dot.className = "dot" + (kind ? " " + kind : "");
    if (text) $("active-meta").textContent = text;
  }

  function renderHeader() {
    var active = state.active;
    var account = null;
    for (var i = 0; i < state.accounts.length; i += 1) {
      if (sameKey(state.accounts[i], active)) { account = state.accounts[i]; break; }
    }
    if (!selected && account) selected = { providerId: account.providerId, uuid: account.uuid };
    $("active-name").textContent = account ? (account.alias || account.uuid) : "未选择账号";
    var pill = account ? providerName(account.providerId) : "user 桌面端";
    if (account && account.quotaText) pill += " · " + account.quotaText;
    $("active-meta").textContent = pill;
  }

  function renderAccounts() {
    var box = $("accounts");
    box.textContent = "";
    if (!state.accounts.length) {
      var empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "桌面端还没有已登录的账号。";
      box.appendChild(empty);
      return;
    }
    state.accounts.forEach(function (acc) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "acc" + (sameKey(acc, state.active) ? " active" : "");

      var row = document.createElement("div");
      row.className = "acc-row";
      var name = document.createElement("span");
      name.className = "acc-name";
      name.textContent = acc.alias || acc.uuid;
      var tag = document.createElement("span");
      var authed = acc.authState === "authenticated";
      tag.className = "tag " + (authed ? "on" : "off");
      tag.textContent = authed ? "已登录" : (acc.authState === "logged_out" ? "需重登" : "待登录");
      row.appendChild(name);
      row.appendChild(tag);

      var meta = document.createElement("div");
      meta.className = "acc-meta";
      var platform = document.createElement("span");
      platform.textContent = providerName(acc.providerId);
      meta.appendChild(platform);
      if (acc.quotaText) {
        var quota = document.createElement("span");
        quota.textContent = acc.quotaText;
        meta.appendChild(quota);
      }
      if (sameKey(acc, state.active)) {
        var badge = document.createElement("span");
        badge.textContent = "当前";
        meta.appendChild(badge);
      }

      button.appendChild(row);
      button.appendChild(meta);
      button.addEventListener("click", function () {
        selected = { providerId: acc.providerId, uuid: acc.uuid };
        renderTarget();
        void doSwitch();
      });
      box.appendChild(button);
    });
  }

  function renderGroups() {
    var wrap = $("groups-wrap");
    var box = $("groups");
    box.textContent = "";
    if (!state.groups || !state.groups.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    state.groups.forEach(function (group) {
      var row = document.createElement("div");
      row.className = "acc";
      var name = document.createElement("div");
      name.className = "acc-name";
      name.textContent = group.name || group.id;
      row.appendChild(name);
      box.appendChild(row);
    });
  }

  function renderTarget() {
    var label = "先选择一个账号";
    for (var i = 0; i < state.accounts.length; i += 1) {
      if (sameKey(state.accounts[i], selected)) {
        label = "发送给 " + (state.accounts[i].alias || state.accounts[i].uuid);
        break;
      }
    }
    $("target").textContent = label;
    $("send-btn").disabled = sending || !selected;
  }

  async function request(path, options) {
    var response = await fetch(path, Object.assign({ headers: { "Accept": "application/json" } }, options || {}));
    var payload = null;
    try { payload = await response.json(); } catch (err) { payload = null; }
    if (response.status === 401) {
      setConn("err", "配对已失效");
      throw new Error("配对已失效，请在电脑上重新扫码");
    }
    if (!response.ok) {
      throw new Error((payload && payload.error) || ("请求失败 (" + response.status + ")"));
    }
    return payload;
  }

  async function load() {
    if (loading) return;
    loading = true;
    try {
      var next = await request("/api/state");
      state = {
        accounts: (next && next.accounts) || [],
        active: (next && next.active) || null,
        groups: (next && next.groups) || []
      };
      setConn("ok", null);
      renderHeader();
      renderAccounts();
      renderGroups();
      renderTarget();
    } catch (err) {
      setConn("err", "连接中断");
      if (String(err && err.message).indexOf("配对") >= 0) toast(String(err.message));
    } finally {
      loading = false;
    }
  }

  async function doSwitch() {
    if (!selected) return;
    try {
      await request("/api/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ providerId: selected.providerId, uuid: selected.uuid })
      });
      toast("已切换");
      await load();
    } catch (err) {
      toast(String((err && err.message) || err));
    }
  }

  async function sendMessage() {
    var box = $("text");
    var text = (box.value || "").trim();
    if (!selected) { toast("先选择一个账号"); return; }
    if (!text) { toast("请输入消息内容"); return; }
    sending = true;
    renderTarget();
    try {
      var res = await request("/api/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ providerId: selected.providerId, uuid: selected.uuid, text: text })
      });
      box.value = "";
      toast(res && res.pending ? "已发送，等待回复…" : "已发送");
      await load();
    } catch (err) {
      toast(String((err && err.message) || err));
    } finally {
      sending = false;
      renderTarget();
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(function () { void load(); }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  $("send-btn").addEventListener("click", function () { void sendMessage(); });
  $("refresh-btn").addEventListener("click", function () { void load(); });
  $("text").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      void sendMessage();
    }
  });
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      stopPolling();
    } else {
      void load();
      startPolling();
    }
  });

  void load();
  startPolling();
})();
</script>
</body>
</html>"##;

// ---------------------------------------------------------------------------
// 单测
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
  use super::*;
  use crate::providers::ProviderId;
  use crate::storage::{
    AuthState, GroupChatMessage, GroupChatRecord, GroupMediaAttachment, GroupReplyStatus,
  };

  fn headers_with_cookie(value: &str) -> Vec<(String, String)> {
    vec![("cookie".to_string(), value.to_string())]
  }

  fn test_account(provider_id: ProviderId, uuid: &str, alias: &str) -> AccountRecord {
    AccountRecord {
      provider_id,
      uuid: uuid.to_string(),
      alias: alias.to_string(),
      created_at_ms: 1,
      auto_alias: false,
      proxy_url: Some("http://user:pass@10.0.0.1:8080".to_string()),
      proxy_via_relay: false,
      proxy_pool_id: None,
      proxy_pool_node_id: None,
      proxy_session_nonce: None,
      timezone: None,
      avatar_url: None,
      quota_text: Some("0%（剩余 300）".to_string()),
      quota_percent: Some(0),
      quota_detail: None,
      auth_state: AuthState::Authenticated,
      auth_updated_at_ms: 0,
      cookie_expires_at_ms: None,
      cookie_session_only: false,
      lightweight_chat: false,
      cue_agents: Vec::new(),
      active_cue_agent_uid: None,
    }
  }

  #[test]
  fn pairing_token_is_checked_in_both_directions() {
    let headers: Vec<(String, String)> = Vec::new();
    assert_eq!(
      decide_auth("abc123", "/", "t=abc123", &headers, |_| false),
      MobileAuth::Pair
    );
    assert_eq!(
      decide_auth("abc123", "/", "t=deadbeef", &headers, |_| false),
      MobileAuth::Denied
    );
    assert_eq!(
      decide_auth("abc123", "/index.html", "x=1&t=abc123", &headers, |_| false),
      MobileAuth::Pair
    );
    // 没配 Token 时永远不能配对成功。
    assert_eq!(
      decide_auth("", "/", "t=", &headers, |_| false),
      MobileAuth::Denied
    );
    // 非页面路由不接受配对参数。
    assert_eq!(
      decide_auth("abc123", "/api/state", "t=abc123", &headers, |_| false),
      MobileAuth::Denied
    );
  }

  #[test]
  fn session_cookie_is_required_after_pairing() {
    let known = headers_with_cookie("theme=dark; maam_mobile=session-1");
    assert_eq!(
      decide_auth("abc123", "/api/state", "", &known, |sid| sid == "session-1"),
      MobileAuth::Authenticated
    );
    assert_eq!(
      decide_auth("abc123", "/api/state", "", &known, |sid| sid == "session-2"),
      MobileAuth::Denied
    );
    assert_eq!(
      decide_auth("abc123", "/api/state", "", &[], |_| true),
      MobileAuth::Denied
    );
  }

  #[test]
  fn lan_address_filter_drops_loopback_and_link_local() {
    assert!(!is_pairing_lan_ipv4(Ipv4Addr::new(127, 0, 0, 1)));
    assert!(!is_pairing_lan_ipv4(Ipv4Addr::new(169, 254, 10, 20)));
    assert!(!is_pairing_lan_ipv4(Ipv4Addr::new(0, 0, 0, 0)));
    assert!(!is_pairing_lan_ipv4(Ipv4Addr::new(255, 255, 255, 255)));
    assert!(is_pairing_lan_ipv4(Ipv4Addr::new(192, 168, 1, 8)));
    assert!(is_pairing_lan_ipv4(Ipv4Addr::new(10, 0, 0, 5)));

    let mixed = [
      Ipv4Addr::new(127, 0, 0, 1),
      Ipv4Addr::new(169, 254, 1, 1),
      Ipv4Addr::new(192, 168, 1, 8),
    ];
    let urls = build_pairing_urls(&mixed, 17870, "tok");
    assert_eq!(urls, vec!["http://192.168.1.8:17870/?t=tok".to_string()]);
  }

  #[test]
  fn pairing_url_format_is_stable() {
    let ips = [
      Ipv4Addr::new(192, 168, 1, 8),
      Ipv4Addr::new(10, 1, 2, 3),
    ];
    assert_eq!(
      build_pairing_urls(&ips, 17870, "  abc123  "),
      vec![
        "http://192.168.1.8:17870/?t=abc123".to_string(),
        "http://10.1.2.3:17870/?t=abc123".to_string(),
      ]
    );
    assert!(build_pairing_urls(&ips, 17870, "   ").is_empty());
  }

  #[test]
  fn mobile_page_keeps_mobile_viewport_dark_mode_and_polling() {
    assert!(MOBILE_PAGE.contains(r#"name="viewport" content="width=device-width,initial-scale=1""#));
    assert!(MOBILE_PAGE.contains("prefers-color-scheme: dark"));
    assert!(MOBILE_PAGE.contains("POLL_MS = 3000"), "页面需每 3 秒轮询 /api/state");
    assert!(
      MOBILE_PAGE.contains("visibilitychange"),
      "页面隐藏时需要暂停轮询"
    );
    assert!(MOBILE_PAGE.contains("/api/switch"));
    assert!(MOBILE_PAGE.contains("/api/send"));
  }

  #[test]
  fn mobile_state_only_contains_whitelisted_fields() {
    let account = test_account(ProviderId::cue(), "uuid-1", "主号");
    let other = test_account(ProviderId::hark(), "uuid-2", "备用");
    let account_key = AccountKey {
      provider_id: ProviderId::cue(),
      uuid: "uuid-1".to_string(),
    };
    let groups = vec![GroupChatRecord {
      id: "group-1".to_string(),
      name: "架构评审".to_string(),
      members: vec![account_key.clone()],
      created_at_ms: 1,
      messages: vec![GroupChatMessage {
        id: "msg-1".to_string(),
        role: "user".to_string(),
        sender: Some(account_key.clone()),
        sender_name: "主号".to_string(),
        content: "机密消息正文-不应外泄".to_string(),
        created_at_ms: 2,
        status: GroupReplyStatus::Done,
        targets: Vec::new(),
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        media: vec![GroupMediaAttachment {
          kind: "image".to_string(),
          url: "data:image/png;base64,AAAA".to_string(),
          mime_type: None,
          name: Some("shot.png".to_string()),
          local_path: None,
          text_preview: None,
          size_bytes: None,
          sync_blob_sha256: None,
        }],
        pending_approval: None,
        remote_id: None,
        note_actions: Vec::new(),
        reply_to_id: None,
      }],
      shared_context: "共享上下文-不应外泄".to_string(),
      shared_skills: Vec::new(),
      member_roles: Vec::new(),
      workflow_mode: Default::default(),
      max_relay_hops: 1,
      commander: None,
      thread_bindings: Vec::new(),
      cross_member_context: true,
    }];

    let state = build_mobile_state(&MobileStateSource {
      accounts: &[account, other],
      active: Some(&account_key),
      groups: &groups,
    });

    let keys: Vec<String> = state["accounts"][0]
      .as_object()
      .expect("账号应为对象")
      .keys()
      .cloned()
      .collect();
    let mut sorted = keys.clone();
    sorted.sort();
    assert_eq!(
      sorted,
      vec![
        "alias".to_string(),
        "authState".to_string(),
        "providerId".to_string(),
        "quotaText".to_string(),
        "uuid".to_string(),
      ],
      "账号只允许白名单字段"
    );
    assert_eq!(state["accounts"][0]["authState"], json!("authenticated"));
    assert_eq!(state["accounts"][0]["quotaText"], json!("0%（剩余 300）"));
    assert_eq!(state["active"]["uuid"], json!("uuid-1"));
    assert_eq!(state["groups"][0]["name"], json!("架构评审"));
    assert_eq!(
      state["groups"][0]
        .as_object()
        .expect("群聊应为对象")
        .keys()
        .count(),
      2,
      "群聊只返回 id 与 name"
    );

    let serialized = state.to_string();
    for forbidden in [
      "机密消息正文",
      "data:image/png;base64",
      "共享上下文",
      "shot.png",
      "messages",
      "media",
      "cookie",
      "10.0.0.1",
      "members",
    ] {
      assert!(
        !serialized.contains(forbidden),
        "精简快照不得包含 {forbidden}"
      );
    }
  }
}
