# 手机遥控（对标 DSH 移动端插件）

## 目标

手机连到你自己的 `user` 桌面端，能看账号状态、切换账号、给账号发消息。
**不经过任何云端**——手机和电脑在同一个局域网即可。

## 参考实现

仓库里已有 `src-tauri/src/browser_bridge.rs`（2762 行）：用 `tokio::net::TcpListener`
起裸 HTTP 服务、Token 鉴权的浏览器扩展桥。**照它的结构写，不要另起炉灶。**

## 一、后端：新增 `src-tauri/src/mobile_bridge.rs`

### 监听与鉴权

- `TcpListener::bind("0.0.0.0:<port>")`，默认端口 `17870`
- 配对 Token：复用 `browser_bridge::generate_bridge_token()` 的写法（随机串）
- 手机首次打开链接带 `?t=<token>`，校验通过后下发一个 HttpOnly Cookie（会话），
  之后请求带 Cookie 即可
- **局域网地址**：枚举本机 IPv4（排除 127.0.0.1 与 169.254.*），拼成配对链接

### 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/` | 返回手机页面（见第二节） |
| GET | `/api/state` | 返回精简快照 |
| POST | `/api/switch` | `{providerId, uuid}` 切换账号 |
| POST | `/api/send` | `{providerId, uuid, text}` 给该账号发一条消息 |

`/api/state` 只返回必要字段（**不要**整份 snapshot，避免又出现 90 MB 的情况）：

```json
{
  "accounts": [
    {"uuid":"…","providerId":"cue","alias":"…","authState":"authenticated","quotaText":"0%（剩余 300）"}
  ],
  "active": {"providerId":"cue","uuid":"…"},
  "groups": [{"id":"…","name":"…"}]
}
```

### 命令（三处登记）

- `mobile_control_start` — 启动服务，返回 `{port, token, urls:[…]}`
- `mobile_control_stop`
- `mobile_control_status` — `{running, port, urls, connectedDevices}`
- 配置项 `mobile_control_port`（默认 17870）、`mobile_control_enabled`（默认 false）

`mobile_control_start/stop/status` 必须同时登记：
`src-tauri/build.rs` 的 `APP_COMMANDS`、`capabilities/manager.json` 的
`allow-mobile-control-start/stop/status`、`lib.rs` 的 `generate_handler!`。

### 复用既有能力

- 切号：调用 `SessionManager::switch_account`
- 发消息：调用既有的直聊发送路径（`send_direct_message` 对应的内部方法）
- **不要**新写一套发送逻辑

## 二、手机页面

后端直接返回一段内联 HTML（不引入构建步骤），要求：

- `<meta name="viewport" content="width=device-width,initial-scale=1">`
- 顶部：当前账号名 + 连接状态点
- 账号列表：名称 / 平台 / 额度 / 登录态，点击切换
- 底部输入框 + 发送按钮，发给当前选中账号
- 深色适配：`prefers-color-scheme: dark`
- 每 3 秒轮询 `/api/state`（页面隐藏时暂停）

## 三、桌面端入口（本次先做最小版）

设置里加一块「手机遥控」：

- 开关（启用/停用）
- 端口输入
- 启用后显示配对链接 + 二维码
- 二维码用纯前端生成（不加新依赖；可用 qrcode 的极简实现或直接显示链接文本）

## 边界

- 允许改：`src-tauri/src/mobile_bridge.rs`（新建）、`src-tauri/src/lib.rs`、
  `src-tauri/build.rs`、`src-tauri/capabilities/manager.json`、`src-tauri/src/storage.rs`
  （设置字段）、`src/main.ts`、`src/antumi.css`、`src/locales/en.ts`
- **不要改** `browser_bridge.rs` 的现有逻辑（只参考结构）
- **不要**引入新的重量级依赖（不引 axum/hyper；沿用裸 TcpListener）
- 不要 git commit / push / build
- 服务默认关闭，必须用户手动启用；未启用时不得监听端口

## 验收

```bash
export PATH="$HOME/.cargo/bin:$PATH"
source ~/.nvm/nvm.sh && nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
NODE_ENV=development npx tsc --noEmit
```

基线：`cargo test` **151 passed**，tsc **0 错误**。

必须补的单测（纯函数部分）：

1. Token 校验：正确通过，错误拒绝
2. 局域网地址枚举：排除 127.0.0.1 与 169.254.*
3. 配对链接拼接格式正确
4. `/api/state` 的构造只包含白名单字段（不含消息正文、不含 media）

## 报告格式

```
## 改了哪些文件
## 接口与命令
## 鉴权方式
## 验证结果（cargo check / cargo test N passed / tsc）
## 未完成 / 风险
```
