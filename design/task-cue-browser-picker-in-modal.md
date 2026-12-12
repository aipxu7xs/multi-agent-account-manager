# Cue 登录：把浏览器选择挪进登录弹窗，并标记「已登录过」的浏览器

## 要解决的问题

现在「Cue 登录方式」藏在**设置弹窗**里（`main.ts:7331` 的 `setting-field`），用户加账号时根本想不到去那儿找，
所以他看到的现象是「点登录就跳浏览器，没地方选」。

要改成：**新增 / 重新授权 Cue 账号时，登录卡片顶部就能选**，并且把已经登录过的浏览器标出来，
避免用户又一次登进同一个号（之前就是因此两个账号变成同一个人）。

## 一、后端：给选项补上「这个浏览器里已经登的是谁」

`src-tauri/src/platform.rs` 的 `CueBrowserOption` 加一个字段：

```rust
pub struct CueBrowserOption {
  pub id: String,
  pub label: String,
  pub detail: String,
  pub available: bool,
  /// 该浏览器「默认配置」里已经登录的显示名（读不到就是 None）。
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub logged_in_as: Option<String>,
}
```

（字段名按项目惯例用 camelCase，加上 `#[serde(rename_all = "camelCase")]`，跟其它 struct 保持一致。）

### 怎么读

只对 **`browser:<App>` 和 `system_default`** 需要读 —— 这两类是「复用浏览器已有配置」，
用户最可能在里面已经登着一个 Cue 账号。`isolated:*` 每次都是全新配置，永远没有已登录态，直接给 `None`。

Chromium 系浏览器的「默认配置」Local State 路径：

| App | 路径 |
|---|---|
| Google Chrome | `~/Library/Application Support/Google/Chrome/Local State` |
| Microsoft Edge | `~/Library/Application Support/Microsoft Edge/Local State` |
| Brave Browser | `~/Library/Application Support/BraveSoftware/Brave-Browser/Local State` |
| Chromium | `~/Library/Application Support/Chromium/Local State` |
| Arc | 读不到就返回 None，不要报错 |
| Safari | 读不到（没有 Local State），返回 None |

解析方式（JSON，不要引入新依赖，用 `serde_json`）：

```
.profile.info_cache.<任意 key>.user_name   ← 邮箱，首选
.profile.info_cache.<任意 key>.gaia_name   ← 显示名，作为补充
```

有多个 key 时取第一个非空的。`user_name` 优先，没有就 `gaia_name`。
整个读取过程包在 `catch`/`Option` 里，**任何失败都返回 None，绝不能让命令失败**。

`system_default` 的判定：系统默认浏览器可能是任意一个，实现上退化成「依次尝试上表里已安装的浏览器，
返回第一个读到的账号」，读不到就 None。

### 缓存

这个读取涉及多次文件 IO，但只在**打开登录卡片 / 打开设置**时调用，
不需要额外缓存。如果实测超过 100ms，再在函数内做一次进程内缓存（报告里说明即可）。

## 二、前端：登录卡片顶部加选择器

### 位置

Cue 账号的登录卡片在 `src/main.ts` 里，找这段：

```ts
<button id="cue-browser-login-btn" ...>重授</button>
<button id="cue-toggle-paste-btn" ...>Token</button>
```

（约 `10730` 行附近，属于 Cue stage card 的头部区域。）

在**它上方**插入一行「用哪个浏览器登录」：

```
用哪个浏览器登录
[独占实例 · Google Chrome ▾]   ← 下拉，选项来自 cue_login_browser_options
独占实例 · Microsoft Edge（未安装）
普通打开 · Google Chrome · 已登录 m1876…@gmail.com
系统默认浏览器
```

规则：

1. 选项文案 = `label`，`available === false` 时置灰并加「（未安装）」
2. `loggedInAs` 有值时，后面追加 `· 已登录 <值>`，并且**整行加一个警示样式**
   （用现有 `--warn` 或加个 `is-warn` 类到 `src/antumi.css`），因为选中它很可能又登进同一个号
3. 如果当前存储的 `cueLoginMode` 等于某项，该项后面加 `· 上次使用`
4. 改选后**立即**调 `update_app_settings({ cueLoginMode })` 持久化，
   并同步更新本地 `modal` / 快照状态，不需要用户再去设置里确认

### 「新增 Cue 账号」的流程

新增 Cue 账号时会走到同一张登录卡片（`cueBrowserWaitingUuid` 那套等待逻辑）。
确保**新增和重授两条路径都会显示这个选择器**，不要只做其中一条。

### 设置里的那个下拉

**保留**（`main.ts:7331`）。它现在是「默认值」，卡片里的是「本次登录用哪个」，
两者读写同一个 `cue_login_mode`，不冲突。

## 三、文案

新增中文文案必须同步补 `src/locales/en.ts`：

- 「用哪个浏览器登录」
- 「（未安装）」
- 「· 已登录 {0}」
- 「· 上次使用」

## 边界

- 允许改：`src-tauri/src/platform.rs`、`src-tauri/src/lib.rs`（只在命令签名/注册处必要时动）、
  `src-tauri/build.rs`、`src-tauri/capabilities/manager.json`、`src/main.ts`、
  `src/antumi.css`、`src/locales/en.ts`、`src/types.ts`
- **不要改** `session_manager.rs` 的登录主流程（`open_cue_login_page` 已经能正确处理所有 mode）
- **不要改** `cue-session.json` 相关逻辑
- **不要改** `CUSTOM_SITE_PRESETS`（另一个刚做完的任务）
- 不要 git commit / push / build
- 不要新增 Tauri 命令（复用 `cue_login_browser_options`）

## 验证（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
export PATH="$HOME/.nvm/versions/node/v26.15.0/bin:$PATH"
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
NODE_ENV=development npx tsc --noEmit
```

基线：`cargo test` **147 passed**，tsc **0 错误**。不许变差。

必须补的单元测试（用临时目录造 Local State JSON）：

1. 能从一个合法的 Local State 里读出 `user_name`
2. `user_name` 缺失时回退到 `gaia_name`
3. 文件不存在 / JSON 非法 → 返回 None，不 panic
4. `isolated:*` 选项的 `logged_in_as` 恒为 None（不做无谓 IO）

## 报告格式（严格照抄）

```
## 改了哪些文件
（每行：路径 — 改了什么）
## 已登录检测
（3~5 行：读了哪些路径、怎么取名字、失败怎么处理）
## 选择器位置
（说明插在哪个元素上方，新增和重授两条路径是否都覆盖）
## 验证结果
cargo check: <通过/失败 + 关键输出>
cargo test: <通过/失败 + N passed>
tsc: <通过/失败 + 错误数>
## 未完成 / 风险
（没有就写「无」）
```
