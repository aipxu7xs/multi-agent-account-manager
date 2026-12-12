# Cue 账号登录后立刻掉线（凭证丢失）

## 现象（用户实测，0.9.9）

1. 添加 Cue 账号 → 打开一个 Chrome 窗口
2. 在该浏览器里登录成功
3. 点「同步 Agent」或「发送消息」→ 直接要求重新获取 tokens/cookie（提示未找到有效的 Cue 登录凭证）
4. 那个浏览器窗口已经关闭
5. 账号状态显示已退出

## 已经确认的事实（不要重复验证）

### 1. `cuedev://` 回调链路是通的

用探针做过隔离实验：把 `cue-callback-port` 临时指向自建监听，`open "cuedev://probe?nonce=bridgeprobe&x=1"`，
relay 立刻回来打：

```
GET /cue-callback?url=cuedev%3a%2f%2fprobe%3fnonce%3dbridgeprobe%26x%3d1 HTTP/1.1
Host: 127.0.0.1:53999
```

结论：AppleScript relay → curl → 本地监听这一段工作正常，**不要把它当成坏的重点去重写**。

### 2. 本地监听在线且端口一致

- `~/Library/Application Support/com.ldjx.accountmanager/cue-callback-port` = `53076`
- `lsof -iTCP:53076` → `multi-age 71796 ... LISTEN`
- `cue-callback-pid` = `71796`（与运行中的 app 一致）
- `cue-callback-app` = `/Applications/user.app`

### 3. 账号最终是 `logged_out`

`accounts.json` 里该账号：

```
"providerId": "cue",
"uuid": "dcffd8e6-d8d0-4369-8a70-ca215de1e492",
"authState": "logged_out",
"authUpdatedAtMs": 1797060977887
```

说明**跑过一次校验并且失败了**（`apply_cue_token_and_verify` 里 `check_session` 返回 NeedsAuth 会走到 Err 分支）。

### 4. 隔离浏览器确实起来了

`~/Library/Application Support/com.ldjx.accountmanager/browser-profiles/dcffd8e6-.../`
里面有 `Default/` 和 `Local State`，说明 Chrome 真的用了这个 `--user-data-dir` 启动，路径里的空格不是问题。

## 已经发现的两个确定缺陷

### 缺陷 A：`cuedev://` 有两个注册者，其中一个是改名前的残留

`lsregister -dump` 里 `cuedev:` 被两个 bundle 同时 claim：

```
claim id: Cue Auth Callback → bundle: user  (0xf9c)   rank Default
claim id: Cue Auth Callback → bundle: 叠号  (0xa24)   rank Default
```

磁盘上两个 relay 都在：

```
~/Library/Application Support/com.ldjx.accountmanager/cue-relay/user.app
~/Library/Application Support/com.ldjx.accountmanager/cue-relay/叠号.app   ← 改名前的残留
```

`叠号.app` 是 2025-12-10 建的，改名后没清掉。两个 app 抢同一个 scheme，谁赢看 LaunchServices 心情。
现在碰巧赢了，但这是定时炸弹。

### 缺陷 B：注册永远不会刷新

`src-tauri/src/platform.rs` 的 `ensure_cue_callback_scheme_registered` 开头：

```rust
if relay_app.exists() && plist_path.exists()
   && read(marker_path) == Some(RELAY_MARKER) { return Ok(()); }
```

marker 命中就直接 return，不再 `lsregister -R -f`。
所以 app 被换路径 / 改名 / LaunchServices 数据库重建之后，注册状态永远不会被修复。
改名 `叠号 → user` 正好踩中这一点。

## 需要你做的事

**先只做诊断，不要改代码。** 输出一份根因报告，回答：

1. 用户那次真实登录，回调到底有没有到达 `handle_cue_desktop_callback`？依据是什么？
   （提示：如果想确认，只能靠加日志再让用户重试一次，所以请把「需要的日志点」列出来，先不要加）
2. `extract_cue_callback_token` 的期望（`token` 或 `login_code`，且必须带 `nonce`）与 Cue 现在的
   login-success 页面实际回跳的参数是否一致？不确定就明说。
3. `check_session` 用的 cookie 是 `cue_session_id=<token>; session_id=<token>`。
   如果回调里拿到的是 desktop-agent token 而不是 session cookie，这一步必然 NeedsAuth。
   请判断这两者是不是同一个东西，依据是什么。
4. 缺陷 A / B 中，哪一个足以单独造成「登录成功但立刻掉线」？还是说都不足以，只是恶化因素？

**报告格式**：

```
## 根因判断
（一句话结论 + 置信度：高/中/低）

## 证据链
（每条：代码位置 行号 → 推出什么）

## 能确定的修复
（不依赖额外信息就能改对的项，逐条列出）

## 需要一次真实登录才能确认的项
（列出要加的日志点 + 各自能区分什么情况）

## 判断不了的地方
（明说，不要编）
```

## 边界

- 只读，不要改任何文件，不要 git，不要 build。
- 不要重写 relay / 监听链路。
- 不确定就写不确定，这份报告的价值在于「知道自己不知道什么」。
