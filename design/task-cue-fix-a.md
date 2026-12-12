# Cue 掉线修复 A：不要把「本地读不到 Cookie」当成「未登录」+ 补诊断日志

## 背景（已由独立诊断确认，不要重新推导）

一次真实登录的完整时间线：

- 15:36:17 `check_session` 通过，`apply_cue_token_and_verify` 成功
- 15:36:19 3 枚 Cookie 写入 WK store，落盘为
  `~/Library/WebKit/com.ldjx.accountmanager/WebsiteDataStore/<uuid>/Cookies/Cookies.binarycookies`
  （已核实：1582 字节，域名 `.cue.im` / `.manus.im` / `api.manus.im`）
- 15:36:22 用户发了一条消息，直接被判 `needs_auth`，错误文案「缺少 Cue 登录凭据，请重新授权」
- 15:46:25 账号被写成 `logged_out`

关键事实：

- 这些 Cookie **现在仍然在盘上**，服务端也仍然接受这枚 token（用同一枚 JWT 调
  `user.v1.UserService/UserInfo` 和 `agents.v1.AgentsService/ListAgentsV2` 都是 200）
- `prewarm_account` 对 Cue 直接 `return Ok(())`（`session_manager.rs:23332` 附近），
  Cue 账号从来没有 WebView 附着在这个 `WKWebsiteDataStore` 上
- `lsof` 该 cookie 文件：没有任何进程持有
- 结论：**回调没问题、token 没问题、服务端没问题；问题在本地读回为空，
  而把空读当成了未登录**

## 本次要做的三件事

### 1. 读取失败 ≠ 未登录（核心）

现在这三处都用 `unwrap_or_default()` 把「读取错误/超时/空」静默变成空 header：

| 位置 | 用途 | 现状 |
|---|---|---|
| `session_manager.rs:14301` 附近 | 发送消息 | 空 header → `needs_auth` 直接 return，连网络请求都没发 |
| `session_manager.rs:11716` 附近 | `refresh_cue_account_status` | 空 header → `apply_logged_out_state` |
| `session_manager.rs:11894` 附近 | `sync_cue_agents` | `NeedsAuth` → `apply_logged_out_state` |

改成：

- 读取本身失败（Err）→ 返回一个**可重试**的错误，**不要**改 `authState`
- 读到 `Ok(0)` / 空 header → 也**不要**直接 `apply_logged_out_state`，
  先记录诊断信息（见第 2 条），并保留原有 `authState`
- 只有**服务端明确返回 401/403 或 `unauthenticated`** 时才允许调用
  `apply_logged_out_state`

注意：不要改变「真的没登录过」的账号表现（`authState` 本来就是 `logged_out` 的账号不受影响）。

### 2. 补诊断日志（下一次真实登录要靠它定位）

只记录**长度 / 是否存在 / 数量 / claim 键名 / HTTP 状态**，
**绝对不能打印 token 原文、cookie 值、完整 URL**。

必须覆盖这几个点：

1. `apply_cue_token_and_verify`（`session_manager.rs:10419` 附近）
   - token 长度、JWT payload 的 `type`/`email`/`exp`/`iat`（这三个字段可以打）
   - `check_session` 的结果类别（Ok / NeedsAuth / Fallback）
   - `write_imported_cookies_to_store` 的返回

2. **写入后立即读回校验**（这是最关键的一条，新增）
   - 在 `session_manager.rs:10461-10463` 写完之后，调用一次已有的
     `read_macos_cookie_specs_for_hosts` 或 `read_macos_cookies_for_url`
   - 记录：返回的是 `Ok(n)` 还是 `Err(e)`，n 是多少，读到的 cookie 名字列表
   - 如果 `n == 0`：记录一条明确的错误，并且**不要让账号状态变成「已连接」**

3. 三个读取点（14301 / 11716 / 11894）
   - 记录读取结果（`Ok(n)` / `Ok(0)` / `Err`）、最终 header 长度、
     有没有真的发起 HTTP 请求、发起的话 HTTP 状态

4. `apply_logged_out_state` 增加一个 `reason`/调用方标识参数
   - 现在完全不知道是 refresh 还是 sync 把它写成 logged_out 的
   - 参数值用常量字符串，比如 `"refresh_empty_header"` / `"sync_needs_auth"` /
     `"server_401"`

### 3. UI 文案区分

现在 `缺少 Cue 登录凭据，请重新授权` 同时覆盖了「真的没登录」和「本地读取失败」，
用户会以为是登录没成功而反复重登。

- 本地读取失败 → 提示「读取本地登录态失败，请重试或重启应用」
- 服务端 401/403 → 才提示需要重新授权

对应文案在 `protocol_cue.rs:683` 附近，以及 `session_manager.rs` 里
拼 `needs_auth` 错误的地方。**只改 Cue 相关文案，不要动别的 provider。**

## 边界（重要）

- 只允许改：`src-tauri/src/session_manager.rs`、`src-tauri/src/protocol_cue.rs`
- **不要改 `src/main.ts` 和 `src/antumi.css`**（另一个任务正在改它们，会冲突）
- 不要新增 Tauri 命令
- 不要 git commit / push / build
- 不要改 `open_isolated_browser` 相关逻辑（那是浏览器窗口策略，与本 bug 无关）

## 验证（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
source ~/.nvm/nvm.sh && nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
NODE_ENV=development npx tsc --noEmit
```

基线：`cargo test` 当前 **128 passed**，tsc **0 错误**。你的改动不许让这两个数字变差。

## 报告格式（严格照抄）

```
## 改了哪些文件
（每行：路径 — 改了什么）
## 行为变化
（3~6 行：哪些场景的结果变了，哪些没变）
## 验证结果
cargo check: <通过/失败 + 关键输出>
cargo test: <通过/失败 + N passed>
tsc: <通过/失败 + 错误数>
## 未完成 / 风险
（没有就写「无」）
```
