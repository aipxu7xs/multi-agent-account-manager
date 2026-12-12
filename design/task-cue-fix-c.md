# Cue 修复 C：把 token 持久化到账号级，不再依赖 WK store 读回

## 为什么还要做这一单（先读，不然会做错方向）

前两单已经做完并且提交了：

- **A**：读取失败 / 空读不再当成未登录，只有服务端 401/403 才登出；补了诊断日志
- **B**：清掉改名残留的 relay，协议注册改成每次启动无条件重注册

但 A **只是把静默失败改成了明确失败**，没有让 Cue 变可用。原因是：

> 15:36:17 `apply_cue_token_and_verify` 成功；15:36:19 三枚 Cookie 写盘
> （`~/Library/WebKit/com.ldjx.accountmanager/WebsiteDataStore/<uuid>/Cookies/Cookies.binarycookies`
> 已核实 1582 字节、`.cue.im` / `.manus.im` / `api.manus.im`）；
> **15:36:22 同一个进程内发送消息时读回为空**。

同进程、间隔 3 秒，写入成功但读回为空。这意味着 A 新加的「写入后立即读回校验」
大概率也是读到 0，从而让登录直接失败。**所以真正要治的是：不要再依赖读回。**

根本原因（Cue 账号从来没有 WebView 附着在那个 `WKWebsiteDataStore` 上，
`prewarm_account` 对 Cue 直接 `return Ok(())`）不在本单范围内 —— 本单只解决「有 token 却用不上」。

## 要做的（按顺序）

### 1. token 落盘

在 `apply_cue_token_and_verify` 里，`check_session` 通过之后、写 Cookie 之前或之后（顺序无所谓），
把 token 持久化到账号目录：

- 路径：`<app_data_dir>/profiles/<uuid>/cue-session.json`
- 内容：`{"version":1,"token":"...","issuedAtMs":<now>}`（够用即可，不要多余字段）
- 权限：**0600**（`std::fs::Permissions` 设置 `0o600`，非 unix 平台跳过）
- 用已有的原子写方式（项目里有 `save_store_atomic` 之类，复用它或照它的写法）

要求：写盘失败**不要**让登录失败，只记一条错误日志，继续走原流程。

### 2. 读取时回退

改 `read_cue_cookie_header_for_key`（`session_manager.rs:13114` 附近）：

- 先走原来的 WK store 读取
- 读到的 header 为空（`Ok(0)` / 空串）或读取 `Err` 时，**回退读 `cue-session.json`**
- 拿到 token 后构造和原来完全一样的 header：`cue_session_id=<token>; session_id=<token>`
- 回退命中时记一条日志（只记「回退命中」和 header 长度，不打 token）

**只对 Cue 生效**，不要影响其他 provider 的读取语义。

### 3. 放宽 A 引入的读回校验

A 现在在写入后读回 0 枚时 `return Err(...)`，会直接让登录失败。

改成：

- 读回 0 枚 → 记错误日志（保留 A 加的日志），但**如果 token 已经成功落盘**，继续走后续流程
  （因为回退路径能兜住），不要返回 Err
- 只有连落盘都失败、且读回也是 0，才返回可重试错误

### 4. 清理时机

`cue-session.json` 必须在这些场景被删掉，否则会变成幽灵凭据：

- 登出该 Cue 账号
- 删除该账号
- 服务端明确返回 401/403 导致 `apply_logged_out_state`（说明 token 真的失效了）
- 账号 uuid 冲突解决（如果那条路径会重建账号目录）

删除失败只记日志，不要中断流程。

## 边界

- 只允许改：`src-tauri/src/session_manager.rs`、`src-tauri/src/protocol_cue.rs`
- **不要改** `src/main.ts`、`src/antumi.css`、`src-tauri/src/platform.rs`
- 不要新增 Tauri 命令
- 不要 git commit / push / build
- 不要试图"修好 WK store 读回"（那是另一个问题，有 WebView 附着才有意义）
- 日志里绝对不能出现 token 原文

## 验证（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
source ~/.nvm/nvm.sh && nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
NODE_ENV=development npx tsc --noEmit
```

基线：`cargo test` **133 passed**，tsc **0 错误**。不许变差。

请为这几件事补单元测试（用临时目录当 app_data_dir）：

1. token 落盘后能读回，权限是 0600
2. WK 读取为空时回退命中，header 形状是 `cue_session_id=<t>; session_id=<t>`
3. 删除账号 / 登出后 `cue-session.json` 消失
4. token 文件损坏或字段缺失时，回退逻辑安全返回 None，不 panic

## 报告格式（严格照抄）

```
## 改了哪些文件
（每行：路径 — 改了什么）
## 回退链路
（3~5 行：读取顺序、什么情况回退、回退失败怎么办）
## 清理时机
（列出 4 个删除点各自在哪一行）
## 验证结果
cargo check: <通过/失败 + 关键输出>
cargo test: <通过/失败 + N passed>
tsc: <通过/失败 + 错误数>
## 未完成 / 风险
（没有就写「无」）
```
