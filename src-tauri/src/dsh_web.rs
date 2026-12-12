//! DSH web sidecar 生命周期 + 本地 CLI agent 探测。
//!
//! 结构体与命令签名已冻结（前端与 Rust 注册层按此对接）。
//!
//! 实现要点：
//! - 启动 `dsh --profile web --port <p> --no-open`，从 stdout 抓
//!   `dsh web: http://127.0.0.1:<port>/?token=<token>` 这一行，解析出 url / token / port / pid；
//! - 子进程的 `Child` 与 session 一起存进 `SIDECAR`，这样 stop / status 才能 `kill` + `wait` 回收；
//! - 所有会阻塞的动作（等待启动行、跑 `--version`）都在 `spawn_blocking` 的线程里做，
//!   静态 `Mutex` 只在极短的临界区里加锁，绝不跨 `await` 持有。

use serde::Serialize;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

// ---------- 对外数据契约（已冻结，勿改字段） ----------

#[derive(Serialize, Clone, Debug)]
pub struct DshWebSession {
  /// 形如 http://127.0.0.1:63999
  pub url: String,
  /// 启动时打印的访问令牌
  pub token: String,
  pub port: u16,
  pub pid: u32,
}

#[derive(Serialize, Clone, Debug)]
pub struct DshWebStatus {
  pub running: bool,
  pub url: Option<String>,
  pub port: Option<u16>,
  pub pid: Option<u32>,
  pub uptime_secs: Option<u64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct LocalCliProbe {
  pub name: String,
  pub path: Option<String>,
  pub version: Option<String>,
}

/// 需要探测的 CLI 名单，顺序即展示顺序。
pub const CLI_CANDIDATES: &[&str] = &["codex", "gemini", "claude", "dsh", "aider", "opencode", "agy"];

/// 启动等待上限。
pub const START_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// 探测 `--version` 的超时。
const VERSION_TIMEOUT: Duration = Duration::from_secs(3);

/// 版本号最长保留字符数。
const VERSION_MAX_CHARS: usize = 120;

/// stderr 最多留多少字节给错误信息。
const STDERR_MAX_BYTES: usize = 64 * 1024;

/// 协议行前缀（正则 `dsh web: (http://\S+)\?token=(\S+)` 的锚点）。
const WEB_LINE_PREFIX: &str = "dsh web: ";

struct SidecarState {
  session: DshWebSession,
  started: Instant,
  child: Child,
}

static SIDECAR: Mutex<Option<SidecarState>> = Mutex::new(None);

/// 串行化 start，避免并发调用各起一个 dsh。
static START_GUARD: Mutex<()> = Mutex::new(());

fn lock_sidecar() -> MutexGuard<'static, Option<SidecarState>> {
  SIDECAR.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_start_guard() -> MutexGuard<'static, ()> {
  START_GUARD.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---------- 私有辅助：子进程 ----------

/// `try_wait` 判定存活；`Some` 表示已退出（已被回收），`Err` 一律按不可用处理。
fn child_alive(child: &mut Child) -> bool {
  matches!(child.try_wait(), Ok(None))
}

/// 彻底回收：还活着就 kill 再 wait，已经退出就什么都不做。
fn reap(child: &mut Child) {
  match child.try_wait() {
    Ok(Some(_)) => {}
    _ => {
      let _ = child.kill();
      let _ = child.wait();
    }
  }
}

/// 逐行读 stdout，转发给调用方。
///
/// 接收端不再需要后续日志时会 `drop(rx)`；这里**继续读**而不是退出，
/// 否则管道读端关闭会让 dsh 写日志时吃到 EPIPE 而退出。
fn spawn_stdout_reader(stdout: ChildStdout) -> mpsc::Receiver<String> {
  let (tx, rx) = mpsc::channel();
  thread::spawn(move || {
    for line in BufReader::new(stdout).lines() {
      match line {
        Ok(text) => {
          let _ = tx.send(text);
        }
        Err(_) => break,
      }
    }
  });
  rx
}

/// 后台把 stderr 收集到一个共享缓冲里，失败时拼进错误信息。
fn spawn_stderr_collector(stderr: ChildStderr) -> Arc<Mutex<String>> {
  let sink = Arc::new(Mutex::new(String::new()));
  let shared = Arc::clone(&sink);
  thread::spawn(move || {
    for line in BufReader::new(stderr).lines() {
      let Ok(text) = line else { break };
      let mut buf = shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
      if buf.len() < STDERR_MAX_BYTES {
        buf.push_str(&text);
        buf.push('\n');
      }
    }
  });
  sink
}

fn stderr_snapshot(sink: &Arc<Mutex<String>>) -> String {
  sink
    .lock()
    .unwrap_or_else(|poisoned| poisoned.into_inner())
    .trim_end()
    .to_string()
}

fn join_bounded<T>(handle: thread::JoinHandle<T>, timeout: Duration) -> Option<T> {
  let deadline = Instant::now() + timeout;
  while !handle.is_finished() {
    if Instant::now() >= deadline {
      return None;
    }
    thread::sleep(Duration::from_millis(10));
  }
  handle.join().ok()
}

// ---------- 私有辅助：解析启动行 ----------

struct ParsedWebLine {
  url: String,
  token: String,
  port: u16,
}

/// 只在出现 `dsh web: ` 锚点的行上解析，日志行一律忽略。
fn parse_web_line(line: &str) -> Option<ParsedWebLine> {
  let idx = line.find(WEB_LINE_PREFIX)?;
  let rest = line[idx + WEB_LINE_PREFIX.len()..].trim();
  let (raw_url, raw_token) = rest.split_once("?token=")?;
  let token = raw_token.trim().to_string();
  if token.is_empty() {
    return None;
  }
  let url = raw_url.trim().trim_end_matches('/').to_string();
  if !(url.starts_with("http://") || url.starts_with("https://")) {
    return None;
  }
  let port = url_port(&url)?;
  Some(ParsedWebLine { url, token, port })
}

fn url_port(url: &str) -> Option<u16> {
  let authority = url.split_once("://")?.1.split('/').next()?;
  let (_, port) = authority.rsplit_once(':')?;
  port.parse::<u16>().ok()
}

// ---------- 私有辅助：启动 ----------

/// 应用内置的 `runtime/bin/node` 是个 shim，内部 `exec "$DSH_DESKTOP_NODE_EXECUTABLE"`。
/// 从 dsh entry 反推出 `<...>/Contents/MacOS/DeepSeek Harness`，否则直接 spawn 会得到
/// `exec: : not found`。
fn desktop_node_executable(dsh_entry: &Path) -> Option<PathBuf> {
  if let Ok(value) = std::env::var("DSH_DESKTOP_NODE_EXECUTABLE") {
    let candidate = PathBuf::from(value.trim());
    if candidate.is_file() {
      return Some(candidate);
    }
  }
  for ancestor in dsh_entry.ancestors() {
    if ancestor.file_name().map(|name| name == "Contents").unwrap_or(false) {
      let candidate = ancestor.join("MacOS").join("DeepSeek Harness");
      if candidate.is_file() {
        return Some(candidate);
      }
      return None;
    }
  }
  None
}

/// 最多等 `timeout`；进程赖着不退就 kill 掉再回收，避免 `wait()` 无限阻塞。
fn wait_bounded(child: &mut Child, timeout: Duration) -> Option<std::process::ExitStatus> {
  let deadline = Instant::now() + timeout;
  loop {
    match child.try_wait() {
      Ok(Some(status)) => return Some(status),
      Ok(None) => {}
      Err(_) => return None,
    }
    if Instant::now() >= deadline {
      let _ = child.kill();
      return child.wait().ok();
    }
    thread::sleep(Duration::from_millis(50));
  }
}

fn start_blocking(port: Option<u16>) -> Result<DshWebSession, String> {
  let _start_guard = lock_start_guard();

  // 已有实例：活的直接复用，死的先回收
  {
    let mut guard = lock_sidecar();
    let alive = match guard.as_mut() {
      Some(state) => child_alive(&mut state.child),
      None => false,
    };
    if alive {
      if let Some(state) = guard.as_ref() {
        return Ok(state.session.clone());
      }
    }
    if let Some(mut dead) = guard.take() {
      reap(&mut dead.child);
    }
  }

  let node = crate::dsh_plugins::find_node_bin()
    .ok_or_else(|| "找不到 node 可执行文件（可设置 DSH_NODE）".to_string())?;
  let dsh_entry = crate::dsh_plugins::find_dsh_entry()
    .ok_or_else(|| "找不到 DeepSeek Harness 安装（可设置 DSH_APP_DIR）".to_string())?;
  let shim_dir = match crate::dsh_plugins::find_pnpm_entry() {
    Some(pnpm_entry) => crate::dsh_plugins::ensure_pnpm_shim(&node, &pnpm_entry)?,
    None => {
      // web profile 不一定要 pnpm，缺了就退化成普通目录，保证 PATH 里有个可控前缀。
      let dir = crate::dsh_plugins::dsh_home().join("plugin-bin");
      let _ = std::fs::create_dir_all(&dir);
      dir
    }
  };
  let path_env = crate::dsh_plugins::build_path_env(&shim_dir);

  let requested_port = port.unwrap_or(0);
  let mut command = Command::new(&node);
  command
    .arg(&dsh_entry)
    .arg("--profile")
    .arg("web")
    .arg("--port")
    .arg(requested_port.to_string())
    .arg("--no-open")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .env("PATH", path_env);
  if let Some(electron) = desktop_node_executable(&dsh_entry) {
    command.env("DSH_DESKTOP_NODE_EXECUTABLE", electron);
  }
  let mut child = command
    .spawn()
    .map_err(|e| format!("启动 dsh web 失败: {e}"))?;
  let pid = child.id();

  let stdout = match child.stdout.take() {
    Some(stdout) => stdout,
    None => {
      reap(&mut child);
      return Err("无法接管 dsh web 的 stdout".to_string());
    }
  };
  let stderr = match child.stderr.take() {
    Some(stderr) => stderr,
    None => {
      reap(&mut child);
      return Err("无法接管 dsh web 的 stderr".to_string());
    }
  };

  let lines = spawn_stdout_reader(stdout);
  let stderr_sink = spawn_stderr_collector(stderr);
  let deadline = Instant::now() + START_TIMEOUT;

  let parsed = loop {
    let now = Instant::now();
    if now >= deadline {
      let before = stderr_snapshot(&stderr_sink);
      reap(&mut child);
      // 等后台 stderr 线程读到 EOF，尽量把内容带进错误信息
      thread::sleep(Duration::from_millis(120));
      let after = stderr_snapshot(&stderr_sink);
      let detail = if after.len() >= before.len() { after } else { before };
      let mut msg = format!("等待 dsh web 启动超时（{} 秒）", START_TIMEOUT.as_secs());
      if detail.is_empty() {
        msg.push_str("，stderr 无输出");
      } else {
        msg.push_str("，stderr:\n");
        msg.push_str(&detail);
      }
      return Err(msg);
    }

    match lines.recv_timeout(deadline - now) {
      Ok(line) => {
        if let Some(parsed) = parse_web_line(&line) {
          break parsed;
        }
      }
      // 单个 recv 超时不算总超时，回到循环顶部按绝对 deadline 判定
      Err(RecvTimeoutError::Timeout) => continue,
      Err(RecvTimeoutError::Disconnected) => {
        // stdout 关闭 = 进程在打印地址前就退出了
        let status = wait_bounded(&mut child, Duration::from_secs(2));
        let mut msg = String::from("dsh web 在打印访问地址前退出");
        if let Some(status) = status {
          msg.push_str(&format!("（退出码 {:?}）", status.code()));
        }
        let detail = stderr_snapshot(&stderr_sink);
        if !detail.is_empty() {
          msg.push_str("：\n");
          msg.push_str(&detail);
        }
        return Err(msg);
      }
    }
  };

  let session = DshWebSession {
    url: parsed.url,
    token: parsed.token,
    port: parsed.port,
    pid,
  };

  // 插入前再确认一次：并发启动时只保留先到的那个，自己起的孩子回收掉
  {
    let mut guard = lock_sidecar();
    let alive = match guard.as_mut() {
      Some(state) => child_alive(&mut state.child),
      None => false,
    };
    if alive {
      let existing = guard.as_ref().map(|state| state.session.clone());
      if let Some(existing) = existing {
        reap(&mut child);
        return Ok(existing);
      }
    }
    if let Some(mut dead) = guard.take() {
      reap(&mut dead.child);
    }
    *guard = Some(SidecarState {
      session: session.clone(),
      started: Instant::now(),
      child,
    });
  }

  Ok(session)
}

// ---------- 私有辅助：CLI 探测 ----------

fn is_executable_file(path: &Path) -> bool {
  let Ok(meta) = std::fs::metadata(path) else {
    return false;
  };
  if !meta.is_file() {
    return false;
  }
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    if meta.permissions().mode() & 0o111 == 0 {
      return false;
    }
  }
  true
}

fn find_cli(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
  for dir in dirs {
    let candidate = dir.join(name);
    if is_executable_file(&candidate) {
      return Some(candidate);
    }
  }
  None
}

/// 跑 `<path> --version`，3 秒超时，超时 kill；非 0 退出或无输出都返回 None。
fn read_cli_version(path: &Path) -> Option<String> {
  let mut child = Command::new(path)
    .arg("--version")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .ok()?;

  let stdout = match child.stdout.take() {
    Some(stdout) => stdout,
    None => {
      reap(&mut child);
      return None;
    }
  };
  let reader = thread::spawn(move || {
    let mut buf = String::new();
    let _ = BufReader::new(stdout).take(8 * 1024).read_to_string(&mut buf);
    buf
  });

  let deadline = Instant::now() + VERSION_TIMEOUT;
  let mut success = false;
  loop {
    match child.try_wait() {
      Ok(Some(status)) => {
        success = status.success();
        break;
      }
      Ok(None) => {}
      Err(_) => break,
    }
    if Instant::now() >= deadline {
      let _ = child.kill();
      let _ = child.wait();
      return None;
    }
    thread::sleep(Duration::from_millis(20));
  }

  if !success {
    return None;
  }

  let text = join_bounded(reader, Duration::from_millis(300)).unwrap_or_default();
  let first = text.lines().next().map(str::trim).unwrap_or("");
  if first.is_empty() {
    return None;
  }
  Some(first.chars().take(VERSION_MAX_CHARS).collect())
}

fn probe_blocking() -> Vec<LocalCliProbe> {
  let shim_dir = crate::dsh_plugins::dsh_home().join("plugin-bin");
  let path_env = crate::dsh_plugins::build_path_env(&shim_dir);

  let mut dirs: Vec<PathBuf> = Vec::new();
  for part in path_env.split(':') {
    if part.is_empty() {
      continue;
    }
    let dir = PathBuf::from(part);
    if !dirs.contains(&dir) {
      dirs.push(dir);
    }
  }

  CLI_CANDIDATES
    .iter()
    .map(|name| {
      let path = find_cli(&dirs, name);
      let version = path.as_deref().and_then(read_cli_version);
      LocalCliProbe {
        name: (*name).to_string(),
        path: path.map(|p| p.display().to_string()),
        version,
      }
    })
    .collect()
}

// ---------- 命令实现 ----------

/// 启动 `dsh --profile web --port <p> --no-open`，抓出 url 与 token。
///
/// 要求：
/// 1. 复用 `crate::dsh_plugins` 的 `find_node_bin` / `find_dsh_entry` / `ensure_pnpm_shim` /
///    `build_path_env`（这些已改成 `pub(crate)`），不要重复实现 PATH 探测。
/// 2. `port` 传 `None` 时用 `0` 让 OS 选空闲端口。
/// 3. 逐行读 stdout，直到出现形如
///    `dsh web: http://127.0.0.1:63999/?token=xxxx`
///    的一行；从中解析 url（去掉 `/?token=` 之后的部分）与 token。
/// 4. 超过 `START_TIMEOUT` 未出现该行 → kill 子进程并返回 Err("...").
/// 5. 子进程必须 `Stdio::piped()` 接管 stdout 与 stderr；stderr 内容在失败时拼进错误信息。
/// 6. 成功时把子进程与 session 存进 `SIDECAR`；若已有运行中的实例，先复用（直接返回原 session）。
#[tauri::command]
pub async fn dsh_web_start(port: Option<u16>) -> Result<DshWebSession, String> {
  tauri::async_runtime::spawn_blocking(move || start_blocking(port))
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 停止 sidecar：kill + wait 回收，清空 SIDECAR。未运行时返回 Ok。
#[tauri::command]
pub async fn dsh_web_stop() -> Result<(), String> {
  let state = { lock_sidecar().take() };
  if let Some(mut state) = state {
    // 已经自行退出的也算成功；还活着就 kill 再 wait，别留僵尸
    reap(&mut state.child);
  }
  Ok(())
}

/// 查询 sidecar 状态。未运行时 `running=false`，其余字段为 None。
#[tauri::command]
pub fn dsh_web_status() -> DshWebStatus {
  let mut guard = lock_sidecar();

  let alive = match guard.as_mut() {
    Some(state) => child_alive(&mut state.child),
    None => false,
  };

  if !alive {
    // 子进程自己挂了：清掉状态，别让前端显示假的 running
    if let Some(mut dead) = guard.take() {
      reap(&mut dead.child);
    }
    return DshWebStatus {
      running: false,
      url: None,
      port: None,
      pid: None,
      uptime_secs: None,
    };
  }

  match guard.as_ref() {
    Some(state) => DshWebStatus {
      running: true,
      url: Some(state.session.url.clone()),
      port: Some(state.session.port),
      pid: Some(state.session.pid),
      uptime_secs: Some(state.started.elapsed().as_secs()),
    },
    None => DshWebStatus {
      running: false,
      url: None,
      port: None,
      pid: None,
      uptime_secs: None,
    },
  }
}

/// 按 PATH 探测本地 CLI，返回 `CLI_CANDIDATES` 顺序的完整列表（未装则 path 为 None）。
///
/// 要求：
/// 1. 查找逻辑：把 `build_path_env(...)` 得到的 PATH 按 `:` 切开，逐个目录拼 `name`，
///    文件存在且可执行即命中（macOS 下注意 `is_file()` 与权限位）。
/// 2. `version` 用 `<path> --version` 取，**必须带超时**（3 秒）；超时或非 0 退出则留 None。
///    超时实现建议：`Command::spawn` + 轮询 `try_wait()`，不要引入新依赖。
/// 3. 输出首行去空白，过长（>120 字符）截断。
/// 4. 绝不能 panic；任何异常都降级为 `path`/`version` 为 None。
#[tauri::command]
pub async fn probe_local_cli_agents() -> Vec<LocalCliProbe> {
  match tauri::async_runtime::spawn_blocking(probe_blocking).await {
    Ok(list) => list,
    // 后台线程挂了也不让 invoke 报错，降级成 6 条空结果
    Err(_) => CLI_CANDIDATES
      .iter()
      .map(|name| LocalCliProbe {
        name: (*name).to_string(),
        path: None,
        version: None,
      })
      .collect(),
  }
}
