# Cue 登录方式可选（下拉选择，选哪个用哪个）

## 目标

现在 Cue 登录只能用一种方式：`/usr/bin/open -na "Google Chrome" --args --user-data-dir=...`，
每个账号硬开一个独立 Chrome 实例。用户希望**自己选**：

- 用户装了多个浏览器，要能指定用哪个
- 要能在「隔离实例（每账号独立 profile）」和「就用已开着的浏览器」之间选

## 设置项设计（已定，照做）

在 `AppSettings`（`src-tauri/src/storage.rs:366`）新增：

```rust
/// Cue 登录用哪种方式打开登录页。默认保持现状（隔离实例）。
#[serde(default = "default_cue_login_mode")]
pub cue_login_mode: String,
```

默认值 `"isolated:Google Chrome"`（保持现状，不让老用户行为突变）。

**取值格式**（单一字符串，把两个维度编码进去，避免两个开关互相打架）：

| 值 | 含义 |
|---|---|
| `isolated:<AppName>` | 用指定浏览器开**独立实例**，`--user-data-dir` 指向 `browser-profiles/<uuid>`。AppName 例：`Google Chrome` / `Microsoft Edge` / `Brave Browser` / `Chromium` |
| `browser:<AppName>` | 用指定**已安装浏览器**打开（`open -a`，不加 `-n`，即新标签页，不隔离） |
| `system_default` | 系统默认浏览器（`open_external_browser`） |

`in_app`（软件内 webview）**在本次里先不实现**，但要预留：新增代码里如果读到 `in_app`，
按 `isolated:<第一个可用 Chromium 系>` 处理并记一条日志，不要 panic、不要报错。

## 要做的三件事

### 1. Rust：枚举可用浏览器

新增一个纯函数 + 一个命令：

```rust
pub struct CueBrowserOption {
  pub id: String,        // 直接可写进 cue_login_mode 的完整值
  pub label: String,     // 给人看的，例如「独占实例 · Google Chrome」
  pub detail: String,    // 补充说明，例如「每个账号一份独立配置」
  pub available: bool,
}
```

探测路径（macOS，按顺序检查 `Path::new(p).exists()`）：

```
/Applications/Google Chrome.app        → "Google Chrome"
/Applications/Microsoft Edge.app       → "Microsoft Edge"
/Applications/Brave Browser.app        → "Brave Browser"
/Applications/Chromium.app             → "Chromium"
/Applications/Arc.app                  → "Arc"
/Applications/Safari.app               → "Safari"
```

- Chromium 系（前三 + Chromium + Arc）支持 `--user-data-dir`，可以出 `isolated:` 和 `browser:` 两个选项
- Safari **不支持** `--user-data-dir`，只出 `browser:Safari`
- 末尾固定追加 `system_default`
- 未安装的浏览器 `available=false`，仍然返回（前端置灰），不要直接过滤掉——
  用户能看见「为什么我这个选项没了」

命令名：`cue_login_browser_options`，**必须三处登记**：
`src-tauri/build.rs` 的 `APP_COMMANDS`、`src-tauri/capabilities/manager.json` 加
`allow-cue-login-browser-options`、`src-tauri/src/lib.rs` 的 `generate_handler!`。

### 2. Rust：打开时按设置分发

现在调用点在 `src-tauri/src/session_manager.rs:11207` 附近（`start_cue_browser_login` 里那段
`let open_res = { ... open_isolated_browser ... }`）。

改成：读取 `locked.store.settings.cue_login_mode`，按取值分发：

- `isolated:<App>` → `platform::open_isolated_browser(url, &uuid, Some(<App>))`
  （给 `open_isolated_browser` 加第三个参数 `app: Option<&str>`，`None` 时保持原来的自动探测顺序）
- `browser:<App>` → 新增 `platform::open_named_browser(url, <App>)`，
  用 `/usr/bin/open -a <App> <url>`（**不要 `-n`**）
- `system_default` → 现有 `platform::open_external_browser(url)`

**兜底链**（任何一步失败都往下掉，并在成功时记清用了哪一级）：

```
用户选的方式 → isolated:<第一个可用 Chromium 系> → system_default
```

全部失败才返回错误。兜底发生时不要静默：给 `locked.notice` 写一句
「已用 XX 打开登录页（你选的方式不可用）」。

**关键：不要删掉 `open_isolated_browser` 的现有行为。** 它是 0.9.9 为了解决多账号
Cookie 互相覆盖而加的，只是现在变成「用户可选」而不是「强制」。

### 3. 前端：设置面板加一个下拉

- 在设置弹窗里加一项「Cue 登录方式」
- 打开设置时调 `cue_login_browser_options` 取列表，`available=false` 的选项要置灰并标注「未安装」
- 选中值写进 `cue_login_mode`，跟着现有的 `update_app_settings` 一起提交
  （该命令签名在 `src-tauri/src/lib.rs:1119`，按现有 `Option<T>` 风格加一个
  `cue_login_mode: Option<String>` 参数）
- 当前值如果不在返回列表里（比如用户卸载了对应浏览器），显示为「（不可用）」但不要自动改掉，
  避免用户重装浏览器后设置被悄悄重置

**前端禁止直接 fetch 本地 HTTP**，必须走 `invoke`。

## 边界

- 允许改：`src-tauri/src/storage.rs`、`src-tauri/src/platform.rs`、
  `src-tauri/src/session_manager.rs`、`src-tauri/src/lib.rs`、`src-tauri/build.rs`、
  `src-tauri/capabilities/manager.json`、`src/main.ts`、`src/antumi.css`、
  `src/locales/en.ts`（新增中文文案要同时补英文，别留中文回退）
- 不要 git commit / push / build
- 不要动 `cue-session.json` 落盘与回退逻辑（那是刚做完的 C）
- 不要动 `is_server_auth_rejection` 那套登出判定

## 验证（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
export PATH="$HOME/.nvm/versions/node/v26.15.0/bin:$PATH"
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
NODE_ENV=development npx tsc --noEmit
```

基线：`cargo test` **137 passed**，tsc **0 错误**。不许变差。

必须补的单元测试：

1. `cue_login_mode` 反序列化：缺失 → 默认 `isolated:Google Chrome`；非法值 → 有确定行为（不 panic）
2. 选项枚举：未安装的浏览器 `available=false`，且 `system_default` 永远存在
3. 模式解析：`isolated:X` / `browser:X` / `system_default` / `in_app`（预留）各自解析出正确的打开方式
4. 兜底链：首选不可用时，返回顺序正确

## 报告格式（严格照抄）

```
## 改了哪些文件
（每行：路径 — 改了什么）
## 设置项
（取值列表 + 默认值 + 非法值怎么处理）
## 兜底链
（3~5 行：失败时怎么降级、notice 怎么写）
## 验证结果
cargo check: <通过/失败 + 关键输出>
cargo test: <通过/失败 + N passed>
tsc: <通过/失败 + 错误数>
## 未完成 / 风险
（没有就写「无」）
```
