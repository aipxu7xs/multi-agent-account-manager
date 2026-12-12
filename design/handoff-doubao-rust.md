# 交接单：叠号 · Rust 后端（DSH web sidecar + 本地 CLI 探测）

> 交付对象：接手的 agent（豆包会话）。
> 本单自足，不需要项目历史。按单子实现即可验收。
> **你只写 Rust，不碰前端、不跑构建。**

---

## 1. 你接手的是什么

仓库：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager`
产品：**叠号**，Tauri 2 的 macOS 桌面端。前端是单个 WKWebView，账号页由 Rust 创建原生子 webview。

现状：已经有 `src-tauri/src/dsh_plugins.rs`（读写 DeepSeek Harness 的 profile 插件清单、转发 `dsh plugin` 命令，**已完成可用**）。
**你要做的是它旁边那个文件：`src-tauri/src/dsh_web.rs`，现在只有一个 98 行的骨架，函数体是 `Err("未实现")`。**

你的产出 = 把这个骨架填成能跑的实现。

---

## 2. 环境

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri
cargo check --target x86_64-apple-darwin --release
```

- rustc / cargo 1.100.1，在 `~/.cargo/bin`
- **不要跑 `tauri build`**：一次 12 分钟，由集成方独占
- **不要 `git commit` / `git push`**
- 不要新增任何 Cargo 依赖（`reqwest` / `tokio` / `serde` 都已具备）

### 文件白名单

```
src-tauri/src/dsh_web.rs        ← 你主要改这个
src-tauri/src/dsh_plugins.rs    ← 只允许在需要时补 pub(crate) 导出，不改逻辑
```

### 黑名单

```
src/**                         前端由别人负责
scripts/dsh-bridge/**          另一个 agent 的产物，只读参考
design/**                      文档区
dist/**  src-tauri/target/**   产物
```

---

## 3. 已经给你铺好的东西（不用重做）

`src-tauri/src/dsh_plugins.rs` 里这几个函数已改成 `pub(crate)`，直接调：

```rust
pub(crate) fn find_node_bin() -> Option<PathBuf>;
pub(crate) fn find_dsh_entry() -> Option<PathBuf>;          // <app>/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js
pub(crate) fn find_pnpm_entry() -> Option<PathBuf>;         // runtime/.../pnpm/bin/pnpm.mjs
pub(crate) fn ensure_pnpm_shim(node: &Path, pnpm_entry: &Path) -> Result<PathBuf, String>;
pub(crate) fn build_path_env(shim_dir: &Path) -> String;    // 已含 shim 目录 + node 目录 + 继承 PATH
pub fn dsh_home() -> PathBuf;
```

命令已在三处登记完毕，**你不要再动注册**：

| 位置 | 内容 |
|---|---|
| `src-tauri/src/lib.rs` | `mod dsh_web;` + `dsh_web::dsh_web_start/dsh_web_stop/dsh_web_status/probe_local_cli_agents` 四行已在 `generate_handler!` 里 |
| `src-tauri/build.rs` | `APP_COMMANDS` 已有 `dsh_web_start` / `dsh_web_stop` / `dsh_web_status` / `probe_local_cli_agents` |
| `src-tauri/capabilities/manager.json` | `allow-dsh-web-start` / `allow-dsh-web-stop` / `allow-dsh-web-status` / `allow-probe-local-cli-agents` 已加 |

`cargo check` 目前是**通过**的（骨架能编译），所以你的基线是干净的。

---

## 4. 要实现的四件事

文件头部的类型（`DshWebSession` / `DshWebStatus` / `LocalCliProbe` / `CLI_CANDIDATES` / `START_TIMEOUT` / `SIDECAR`）**已冻结，字段一个都不要改**，前端和文档按这些字段写好了。

### T1 `dsh_web_start(port: Option<u16>) -> Result<DshWebSession, String>`

启动命令（实际执行）：

```
<node> <dsh bin.js> --profile web --port <p> --no-open
```

- `port` 为 `None` → 传 `0`，让 OS 选空闲端口
- 子进程必须 `.stdin(Stdio::null())`、`.stdout(Stdio::piped())`、`.stderr(Stdio::piped())`，并 `.env("PATH", build_path_env(&shim_dir))`
- 逐行读 stdout，**等到出现这一行**：

```
dsh web: http://127.0.0.1:63999/?token=we1BAaDySOTzL0rwo57Y3APEfDfE6J81QIqxa7Wv-sE
```

  从中解析：
  - `url` = `http://127.0.0.1:63999`（去掉 `/?token=...` 部分）
  - `token` = `we1BAaDy...`（`token=` 之后的整串）
  - `port` = URL 里的端口
  - `pid` = 子进程 id
- 超过 `START_TIMEOUT`（60 秒）还没出现 → `kill()` + `wait()` 回收，返回 `Err`，错误信息里**必须带上 stderr 已收到的内容**
- 已有运行中实例 → 直接返回原 `DshWebSession`，不要起第二个
- 成功时把 `SidecarState { session, started: Instant::now() }` 存进 `SIDECAR`（`Mutex`）

> 已知真实输出（我实测过）：
> - 无 token 访问 → HTTP 401
> - 带 token 访问 → HTTP 303（跳会话）
> 所以解析正则只需匹配 `dsh web: (http://\S+)\?token=(\S+)`。

**重要**：`SIDECAR` 是静态 `Mutex`，不要把它锁在 `async` 的 await 点之间跨 await 持有——先算完参数、锁内只做 insert。

### T2 `dsh_web_stop() -> Result<(), String>`

- 取出 `SIDECAR` 里的子进程 → `kill()` → `wait()`（必须 wait，否则留僵尸）
- 清空 `SIDECAR`
- 未运行时返回 `Ok(())`，不报错
- 子进程已自行退出（`try_wait()` 返回 `Some`）也算成功

**难点**：`Child` 需要能在 `stop` 里取回来。建议 `SidecarState` 里存 `std::process::Child`（骨架目前只存了 session，**允许你改 `SidecarState` 的内部字段**，那是私有结构，不算违反"契约冻结"）。

### T3 `dsh_web_status() -> DshWebStatus`

- 有实例时 `running=true`，`url/port/pid` 从 session 取，`uptime_secs` = `started.elapsed().as_secs()`
- **顺便做一次存活检查**：`try_wait()` 发现子进程已退出 → 清空 `SIDECAR` 并按未运行返回（避免前端显示假的 running）
- 未运行：`running=false`，其余全 `None`

### T4 `probe_local_cli_agents() -> Vec<LocalCliProbe>`

按 `CLI_CANDIDATES` 顺序（`codex / gemini / claude / dsh / aider / opencode`）逐个探测，**必须返回 6 条，没装的 path 为 `None`**：

1. 用 `build_path_env(&shim_dir)` 拿到 PATH，按 `:` 切目录，逐个拼 `<dir>/<name>`，`is_file()` 且可执行即命中
2. 取版本：`<path> --version`
   - **必须带 3 秒超时**。建议 `Command::spawn()` + 循环 `try_wait()` + `sleep(20ms)`，超时则 `kill()`
   - 非 0 退出码 → `version = None`（但 `path` 保留）
   - 输出取**第一行**、`trim()`、超过 120 字符截断
3. 任何异常都降级成 `None`，**绝不能 panic**（这是被 `invoke` 直接调的命令，panic 会让前端报错）

> 本机实测事实（省得你重复验证）：
> - `codex` / `gemini` / `claude` / `dsh` / `aider` / `opencode` **全都没装**，所以正常结果就是 6 条全 `path: None`。这不代表你写错了。
> - 唯一有东西的是 `~/.local/bin/agy`，但它**不在** `CLI_CANDIDATES` 里，别加。

---

## 5. 自检命令

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri
cargo check --target x86_64-apple-darwin --release 2>&1 | tail -20
```

要求：**无 error**。原本就有的一条 warning（`unused dependency tauri-plugin-account-session`）不算你的问题。

### 允许的实机验证（可选，但推荐）

```bash
# 直接验证 dsh web 的输出格式，确认你的解析逻辑
/Applications/DeepSeek\ Harness.app/Contents/Resources/runtime/bin/node \
  "/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  --profile web --port 63999 --no-open
# 看到 `dsh web: http://127.0.0.1:63999/?token=...` 就 Ctrl-C，别把进程留着
```

---

## 6. 已知坑

| # | 坑 | 后果 |
|---|---|---|
| 1 | `Mutex` 跨 `await` 持有 | 编译报 `future is not Send`，Tauri 命令直接编不过 |
| 2 | `Child` 没 `wait()` 就丢 | 僵尸进程，重复 start 会堆积 |
| 3 | 超时分支忘了 `kill()` | 起不来的 dsh 会常驻后台占端口 |
| 4 | `probe` 里 `Command::output()` 不设超时 | 某个 CLI 卡住 → invoke 永不返回，界面转圈 |
| 5 | 在 stdout 里读 `--no-open` 之前的东西 | 日志行不是协议行，正则要锚定 `dsh web: ` 前缀 |
| 6 | 改 `DshWebSession` 字段名 | 前端按 `url/token/port/pid` 取值，改了会拿到 undefined |

---

## 7. 完成定义（DoD）

- [ ] `cargo check --target x86_64-apple-darwin --release` 零 error
- [ ] `dsh_web_start`：能拿到 url + token + port + pid；超时会 kill；重复调用复用
- [ ] `dsh_web_stop`：kill + wait，清空状态，未运行时不报错
- [ ] `dsh_web_status`：能识别子进程自己挂掉的情况
- [ ] `probe_local_cli_agents`：返回 6 条；单条探测失败不影响其它；有 3 秒超时
- [ ] 四个冻结类型的字段名一个没改
- [ ] 只改了 `dsh_web.rs`（如需，`dsh_plugins.rs` 仅加 `pub(crate)`）
- [ ] 没有新增 Cargo 依赖，没跑构建，没 commit

### 交付格式（最后一条回复）

```
CHANGED: src-tauri/src/dsh_web.rs [src-tauri/src/dsh_plugins.rs]
T1 start: <一句话 + 实测输出样例>
T2 stop:  <一句话>
T3 status: <一句话>
T4 probe: <一句话 + 6 条结果示例>
CARGO CHECK: 0 error
```

---

## 8. 不属于你的部分

| 谁 | 负责 |
|---|---|
| 前端 agent | `src/main.ts` 插件页收尾、CLI 预设、探测 UI |
| 另一个 agent | `scripts/dsh-bridge/**`（把 DSH 做成 MCP/HTTP 桥，**已完成并自检通过**） |
| 集成方 | 构建、签名、部署 `/Applications/叠号.app`、出 DMG、实机验收 |
