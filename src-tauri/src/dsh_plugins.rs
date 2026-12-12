//! DSH 插件桥：读写 DeepSeek Harness 的 profile 插件清单，并代为执行
//! `dsh plugin --profile <name> <pnpm-args>`。
//!
//! 设计要点：
//! - 不打包 Node / pnpm：直接复用已安装的 DeepSeek Harness.app 自带 runtime。
//! - 通过环境变量可覆盖全部路径（DSH_APP_DIR / DSH_NODE / DSH_PNPM_ENTRY / DSH_HOME）。
//! - dsh CLI 在 PATH 上找 `pnpm`，所以我们生成一个 shim 脚本指向内置 pnpm.mjs。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// 允许透传给 dsh plugin 的子命令白名单。
const ALLOWED_SUBCOMMANDS: &[&str] = &[
  "add",
  "remove",
  "install",
  "uninstall",
  "update",
  "list",
  "why",
  "allow-version",
];

#[derive(Serialize, Clone, Default)]
pub struct DshRuntimeInfo {
  pub ok: bool,
  pub dsh_home: String,
  pub dsh_entry: Option<String>,
  pub node_bin: Option<String>,
  pub pnpm_entry: Option<String>,
  pub version: Option<String>,
  pub problems: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct DshPluginDep {
  pub name: String,
  pub spec: String,
  pub source: String,
}

#[derive(Serialize, Clone)]
pub struct DshProfileSummary {
  pub name: String,
  pub dir: String,
  pub exists: bool,
  pub deps: Vec<DshPluginDep>,
}

#[derive(Serialize, Clone)]
pub struct DshPluginsStatus {
  pub runtime: DshRuntimeInfo,
  pub profiles: Vec<DshProfileSummary>,
}

#[derive(Serialize, Clone)]
pub struct DshConnectPlugin {
  pub name: String,
  pub version: String,
  pub description: String,
  pub bin_entries: Vec<String>,
  pub profile: String,
}

fn is_connect_plugin(name: &str) -> bool {
  name.starts_with("dsh-connect-")
    || (name.starts_with("dsh-") && name.ends_with("-link"))
    || name == "dsh-gemini-web"
    || name == "dshmarket"
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
  text.chars().take(max_chars).collect()
}

fn parse_dsh_connect_plugin(pkg_path: &Path, profile: &str) -> Option<DshConnectPlugin> {
  let raw = fs::read_to_string(pkg_path).ok()?;
  let parsed: serde_json::Value = serde_json::from_str(&raw).ok()?;
  let name = parsed.get("name")?.as_str()?.trim().to_string();
  if name.is_empty() || !is_connect_plugin(&name) {
    return None;
  }
  let version = parsed
    .get("version")
    .and_then(|v| v.as_str())
    .unwrap_or("")
    .trim()
    .to_string();
  let description = parsed
    .get("description")
    .and_then(|v| v.as_str())
    .map(|s| truncate_chars(s.trim(), 200))
    .unwrap_or_default();
  let bin_entries = match parsed.get("bin") {
    Some(serde_json::Value::Object(map)) => map.keys().cloned().collect(),
    Some(serde_json::Value::String(s)) if !s.trim().is_empty() => vec![name.clone()],
    _ => Vec::new(),
  };
  Some(DshConnectPlugin {
    name,
    version,
    description,
    bin_entries,
    profile: profile.to_string(),
  })
}

#[tauri::command]
pub fn list_dsh_connect_plugins() -> Vec<DshConnectPlugin> {
  let home = dsh_home();
  let mut by_name: std::collections::BTreeMap<String, DshConnectPlugin> =
    std::collections::BTreeMap::new();
  // desktop 优先，同名包只保留 desktop 那条
  for profile in ["desktop", "web"] {
    let nm_dir = home.join("profiles").join(profile).join("node_modules");
    let Ok(entries) = fs::read_dir(&nm_dir) else {
      continue;
    };
    for entry in entries.flatten() {
      let dir_name = entry.file_name().to_string_lossy().to_string();
      if !is_connect_plugin(&dir_name) {
        continue;
      }
      let pkg_path = entry.path().join("package.json");
      if let Some(plugin) = parse_dsh_connect_plugin(&pkg_path, profile) {
        by_name.entry(plugin.name.clone()).or_insert(plugin);
      }
    }
  }
  by_name.into_values().collect()
}

fn env_non_empty(key: &str) -> Option<String> {
  std::env::var(key).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn home_dir() -> PathBuf {
  env_non_empty("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp"))
}

pub fn dsh_home() -> PathBuf {
  env_non_empty("DSH_HOME")
    .map(PathBuf::from)
    .unwrap_or_else(|| home_dir().join(".dsh"))
}

fn is_file(path: &Path) -> bool {
  path.is_file()
}

/// 候选 DSH 应用根（`Contents/Resources/app/dsh`）。
fn dsh_app_candidates() -> Vec<PathBuf> {
  let mut out: Vec<PathBuf> = Vec::new();
  if let Some(dir) = env_non_empty("DSH_APP_DIR") {
    out.push(PathBuf::from(dir));
  }
  for base in ["/Applications", "/Users/Shared/Applications"] {
    out.push(PathBuf::from(base).join("DeepSeek Harness.app/Contents/Resources/app/dsh"));
  }
  out.push(
    home_dir()
      .join("Applications")
      .join("DeepSeek Harness.app/Contents/Resources/app/dsh"),
  );
  out
}

pub(crate) fn find_dsh_entry() -> Option<PathBuf> {
  for root in dsh_app_candidates() {
    let entry = root.join("node_modules/@deepseek-ai/dsh/lib/bin.js");
    if is_file(&entry) {
      return Some(entry);
    }
  }
  None
}

pub(crate) fn find_pnpm_entry() -> Option<PathBuf> {
  let mut candidates: Vec<PathBuf> = Vec::new();
  if let Some(p) = env_non_empty("DSH_PNPM_ENTRY") {
    candidates.push(PathBuf::from(p));
  }
  for root in dsh_app_candidates() {
    // .../Resources/app/dsh -> .../Resources/runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs
    if let Some(resources) = root.parent().and_then(|p| p.parent()) {
      candidates.push(
        resources.join("runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs"),
      );
    }
  }
  candidates.into_iter().find(|p| is_file(p))
}

pub(crate) fn find_node_bin() -> Option<PathBuf> {
  if let Some(p) = env_non_empty("DSH_NODE") {
    let pb = PathBuf::from(p);
    if is_file(&pb) {
      return Some(pb);
    }
  }
  for root in dsh_app_candidates() {
    if let Some(resources) = root.parent().and_then(|p| p.parent()) {
      let node = resources.join("runtime/bin/node");
      if is_file(&node) {
        return Some(node);
      }
    }
  }
  // nvm / homebrew / 系统
  let home = home_dir();
  if let Ok(entries) = fs::read_dir(home.join(".nvm/versions/node")) {
    let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path().join("bin/node")).collect();
    versions.sort();
    if let Some(last) = versions.into_iter().rev().find(|p| is_file(p)) {
      return Some(last);
    }
  }
  for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"] {
    let pb = PathBuf::from(p);
    if is_file(&pb) {
      return Some(pb);
    }
  }
  None
}

fn read_dsh_version(entry: &Path) -> Option<String> {
  // .../node_modules/@deepseek-ai/dsh/lib/bin.js -> .../node_modules/@deepseek-ai/dsh/package.json
  let pkg = entry.parent()?.parent()?.join("package.json");
  let raw = fs::read_to_string(pkg).ok()?;
  let parsed: serde_json::Value = serde_json::from_str(&raw).ok()?;
  parsed
    .get("version")
    .and_then(|v| v.as_str())
    .map(|v| v.to_string())
}

/// dsh CLI 会 `Command::new("pnpm")`，这里生成一个指向内置 pnpm.mjs 的 shim。
pub(crate) fn ensure_pnpm_shim(node: &Path, pnpm_entry: &Path) -> Result<PathBuf, String> {
  let dir = dsh_home().join("plugin-bin");
  fs::create_dir_all(&dir).map_err(|e| format!("创建 shim 目录失败: {e}"))?;
  let shim = dir.join("pnpm");
  let script = format!(
    "#!/bin/sh\nexec \"{}\" \"{}\" \"$@\"\n",
    node.display(),
    pnpm_entry.display()
  );
  let needs_write = fs::read_to_string(&shim)
    .map(|cur| cur != script)
    .unwrap_or(true);
  if needs_write {
    fs::write(&shim, script).map_err(|e| format!("写入 pnpm shim 失败: {e}"))?;
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      let mut perms = fs::metadata(&shim)
        .map_err(|e| format!("读取 shim 权限失败: {e}"))?
        .permissions();
      perms.set_mode(0o755);
      fs::set_permissions(&shim, perms).map_err(|e| format!("设置 shim 权限失败: {e}"))?;
    }
  }
  Ok(dir)
}

fn profile_summary(name: &str) -> DshProfileSummary {
  let dir = dsh_home().join("profiles").join(name);
  let pkg_path = dir.join("package.json");
  let mut deps: Vec<DshPluginDep> = Vec::new();
  let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
  if let Ok(raw) = fs::read_to_string(&pkg_path) {
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
      if let Some(obj) = parsed.get("dependencies").and_then(|v| v.as_object()) {
        for (k, v) in obj {
          seen.insert(k.clone());
          deps.push(DshPluginDep {
            name: k.clone(),
            spec: v.as_str().unwrap_or("").to_string(),
            source: "dependencies".to_string(),
          });
        }
      }
      if let Some(bundles) = parsed
        .get("dsh")
        .and_then(|v| v.get("profile"))
        .and_then(|v| v.get("bundles"))
        .and_then(|v| v.as_array())
      {
        for item in bundles {
          if let Some(pkg) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            if seen.insert(pkg.to_string()) {
              deps.push(DshPluginDep {
                name: pkg.to_string(),
                spec: String::new(),
                source: "bundles".to_string(),
              });
            }
          }
        }
      }
    }
  }
  deps.sort_by(|a, b| a.name.cmp(&b.name));
  DshProfileSummary {
    name: name.to_string(),
    dir: dir.display().to_string(),
    exists: dir.is_dir(),
    deps,
  }
}

fn resolve_runtime() -> DshRuntimeInfo {
  let mut problems: Vec<String> = Vec::new();
  let dsh_entry = find_dsh_entry();
  let node_bin = find_node_bin();
  let pnpm_entry = find_pnpm_entry();
  if dsh_entry.is_none() {
    problems.push("找不到 DeepSeek Harness 安装（可设置 DSH_APP_DIR）".to_string());
  }
  if node_bin.is_none() {
    problems.push("找不到 node 可执行文件（可设置 DSH_NODE）".to_string());
  }
  if pnpm_entry.is_none() {
    problems.push("找不到内置 pnpm（可设置 DSH_PNPM_ENTRY）".to_string());
  }
  let version = dsh_entry.as_deref().and_then(read_dsh_version);
  DshRuntimeInfo {
    ok: problems.is_empty(),
    dsh_home: dsh_home().display().to_string(),
    dsh_entry: dsh_entry.map(|p| p.display().to_string()),
    node_bin: node_bin.map(|p| p.display().to_string()),
    pnpm_entry: pnpm_entry.map(|p| p.display().to_string()),
    version,
    problems,
  }
}

#[tauri::command]
pub fn dsh_plugins_status() -> DshPluginsStatus {
  DshPluginsStatus {
    runtime: resolve_runtime(),
    profiles: vec![profile_summary("web"), profile_summary("desktop")],
  }
}

/// 往 PATH 片段列表里追加一项：空串和重复项直接跳过，保留首次出现的顺序。
pub(crate) fn push_path_part(parts: &mut Vec<String>, part: String) {
  if part.is_empty() || parts.iter().any(|p| p == &part) {
    return;
  }
  parts.push(part);
}

/// 版本目录名 → 数值键，例如 `v26.15.0` => `[26, 15, 0]`。
/// 直接按字符串排序会把 `v9` 排到 `v26` 之后，所以按数字段比较。
fn version_sort_key(name: &str) -> Vec<u64> {
  let mut key: Vec<u64> = Vec::new();
  let mut cur: u64 = 0;
  let mut in_number = false;
  for ch in name.chars() {
    if let Some(digit) = ch.to_digit(10) {
      cur = cur.saturating_mul(10).saturating_add(digit as u64);
      in_number = true;
    } else if in_number {
      key.push(cur);
      cur = 0;
      in_number = false;
    }
  }
  if in_number {
    key.push(cur);
  }
  key
}

/// `~/.nvm/versions/node/*/bin` 里版本号最大的那个（nvm 的 npm -g 产物落在这里）。
/// 目录不存在时返回 None，不会 panic。
pub(crate) fn nvm_node_bin(home: &Path) -> Option<PathBuf> {
  let entries = fs::read_dir(home.join(".nvm/versions/node")).ok()?;
  let mut best: Option<(Vec<u64>, String, PathBuf)> = None;
  for entry in entries.flatten() {
    let bin = entry.path().join("bin");
    if !bin.is_dir() {
      continue;
    }
    let name = entry.file_name().to_string_lossy().to_string();
    let key = version_sort_key(&name);
    let better = match &best {
      None => true,
      Some((best_key, best_name, _)) => (&key, &name) > (best_key, best_name),
    };
    if better {
      best = Some((key, name, bin));
    }
  }
  best.map(|(_, _, bin)| bin)
}

pub(crate) fn build_path_env(shim_dir: &Path) -> String {
  let node_bin = find_node_bin();
  let home = env_non_empty("HOME");
  let inherited = std::env::var("PATH").ok();
  compose_path_env(shim_dir, node_bin.as_deref(), home.as_deref(), inherited.as_deref())
}

/// PATH 组装本体（纯函数，便于自测）：
/// shim → node 目录 → Homebrew/系统目录 → 用户目录（含 nvm）→ 继承的 PATH。
///
/// GUI 应用从 launchd 继承的 PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`，
/// 用户装的 CLI（Homebrew / npm -g / nvm / cargo / ~/.local/bin）全部缺席；
/// 不补齐的话 probe_local_cli_agents 与所有本地 CLI agent 都找不到命令。
fn compose_path_env(
  shim_dir: &Path,
  node_bin: Option<&Path>,
  home: Option<&str>,
  inherited: Option<&str>,
) -> String {
  let mut parts: Vec<String> = Vec::new();
  // shim 必须在最前：dsh CLI 用 PATH 找 `pnpm`，要命中我们生成的 shim 脚本。
  push_path_part(&mut parts, shim_dir.display().to_string());
  if let Some(parent) = node_bin.and_then(|node| node.parent()) {
    push_path_part(&mut parts, parent.display().to_string());
  }
  for dir in ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin"] {
    push_path_part(&mut parts, dir.to_string());
  }
  // home 为空时跳过全部用户目录，只保留系统级目录。
  if let Some(home) = home.map(Path::new).filter(|home| !home.as_os_str().is_empty()) {
    for sub in [".local/bin", ".npm-global/bin", ".bun/bin", ".cargo/bin", ".volta/bin"] {
      push_path_part(&mut parts, home.join(sub).display().to_string());
    }
    if let Some(bin) = nvm_node_bin(home) {
      push_path_part(&mut parts, bin.display().to_string());
    }
  }
  // 继承的 PATH 逐个目录并入末尾：保留原有优先级，但不留重复项。
  if let Some(inherited) = inherited {
    for dir in inherited.split(':').filter(|dir| !dir.is_empty()) {
      push_path_part(&mut parts, dir.to_string());
    }
  }
  if parts.is_empty() {
    parts.push("/usr/bin:/bin:/usr/sbin:/sbin".to_string());
  }
  parts.join(":")
}

/// 执行 `dsh plugin --profile <profile> <args...>`，返回合并输出。
#[tauri::command]
pub async fn dsh_plugin_run(profile: String, args: Vec<String>) -> Result<String, String> {
  if !ALLOWED_SUBCOMMANDS.contains(&args.first().map(|s| s.as_str()).unwrap_or("")) {
    return Err("不支持的插件子命令".to_string());
  }
  if args.iter().any(|a| a.contains('\n') || a.contains('\0')) {
    return Err("参数包含非法字符".to_string());
  }
  let rt = resolve_runtime();
  let (entry, node, pnpm) = match (rt.dsh_entry, rt.node_bin, rt.pnpm_entry) {
    (Some(a), Some(b), Some(c)) => (a, b, c),
    _ => return Err(rt.problems.join("；")),
  };
  let shim_dir = ensure_pnpm_shim(Path::new(&node), Path::new(&pnpm))?;

  tauri::async_runtime::spawn_blocking(move || {
    let output = std::process::Command::new(&node)
      .arg(&entry)
      .arg("plugin")
      .arg("--profile")
      .arg(&profile)
      .args(&args)
      .env("PATH", build_path_env(&shim_dir))
      .output()
      .map_err(|e| format!("启动 dsh 失败: {e}"))?;
    let mut text = String::new();
    text.push_str(&String::from_utf8_lossy(&output.stdout));
    if !output.stderr.is_empty() {
      if !text.is_empty() {
        text.push('\n');
      }
      text.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    let trimmed: String = text.chars().rev().take(12_000).collect::<Vec<_>>().into_iter().rev().collect();
    if output.status.success() {
      Ok(trimmed)
    } else {
      Err(if trimmed.is_empty() {
        format!("dsh plugin 退出码 {:?}", output.status.code())
      } else {
        trimmed
      })
    }
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
  use super::is_connect_plugin;

  #[test]
  fn connect_plugin_matching_rules() {
    assert!(is_connect_plugin("dsh-connect-doubao-plus"));
    assert!(is_connect_plugin("dsh-agy-link"));
    assert!(is_connect_plugin("dsh-gemini-web"));
    assert!(is_connect_plugin("dshmarket"));
    assert!(is_connect_plugin("dsh-connect-teleagent"));
    assert!(is_connect_plugin("dsh-connect-workbuddy"));
    assert!(!is_connect_plugin("dsh-market"));
    assert!(!is_connect_plugin("dsh-free-search"));
    assert!(!is_connect_plugin("dsh-agent-compare"));
  }
}
