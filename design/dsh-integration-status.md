# 叠号 × DSH 集成状态快照

> 快照日期：2026-12-12。只记录能追溯到代码或实测记录的事实；未做的单列在第 3 节。
> 本轮按约束**没有**跑 `tauri build` / `cargo build` / `npm install`，也没有 commit。

## 1. 三条集成路线对比

| 路线 | 具体做法 | 完整度 | 工作量 | 耦合方式 |
|---|---|---|---|---|
| ① dsh web 当 provider | 起 `dsh --profile web --port 0 --no-open`，从 stdout 解析 `url + token`；叠号把这两项当成外部 provider 的配置 | 后端已完成：`dsh_web_start/stop/status` 在 `dsh_web.rs` 里有完整实现，含超时、复用、僵尸回收；前端 provider 配置尚未接 | 小：Rust 侧不用再写，只需前端把 session 填进 provider 表单 | 进程级：叠号只持有 url/token，不读 dsh 内部状态，不碰 dsh 源码 |
| ② sidecar + ACP | 用 `scripts/dsh-bridge` 做工具侧桥，再接一层 ACP 客户端协议，由 ACP 管理会话 | 桥接服务已完成并自检通过（HTTP + MCP）；**ACP 客户端未做** | 中到大：要实现 ACP 会话/工具映射，还要处理连接生命周期 | 协议级：依赖 ACP 规范与桥接工具集，多一层状态同步 |
| ③ 搬运 cordis 容器 | 把 dsh 的 cordis 容器搬进叠号进程内直接调用 | 未开始 | 大：要跟 dsh 内部模块和版本 | 代码级：dsh 升级就得跟着改，维护成本最高 |

**结论：选路线 ①。**

理由：

- dsh web 本身已经是标准 HTTP 服务，`dsh_web.rs` 已经能把 `url + token + port + pid` 解析出来并管理生命周期，离"填进 provider"只差前端一层配置。
- 路线 ② 的桥接服务虽然已经跑通，但 ACP 客户端从零开始，多一层协议就多一层状态要维护。
- 路线 ③ 跟 dsh 内部实现绑死，dsh 一升级就可能破坏叠号。
- ① 不影响 ②/③ 后续继续做：桥接服务独立存在，两者不互斥。

---

## 2. 已验证的事实清单

### 2.1 `dsh plugin --profile web add` 能装插件

**实测**：`dsh-free-search` 与 `dsh-agent-compare` 都已装进 `web` profile。

**证据**：

- `scripts/dsh-bridge/README.md` 自检记录里 `GET /plugins?profile=web` 返回：

  ```json
  {"profile":"web","deps":[{"name":"dsh-agent-compare","spec":"^3.6.1"},{"name":"dsh-free-search","spec":"^1.0.6"}],"runtime":{"version":"0.2.1-rc.4","problems":[]}}
  ```

- 本机 `$HOME/.dsh/profiles/web/package.json` 的 `dependencies` 与上面一致，`bundles` 里同时列了这两个包。
- 本次复核 `POST /plugins`（body `{"action":"add","packages":["dsh-free-search"]}`）返回 `ok:true`，日志里有 `+ dsh-free-search 1.0.7` 和 `Done in 1.5s using pnpm v11.28.5`。
- 执行链在 `scripts/dsh-bridge/dsh.mjs` 的 `managePlugins()`：`<node> <dshEntry> plugin --profile web add <packages...>`，超时 300 秒。

### 2.2 引擎网关会拒绝不兼容版本

**事实**：`dsh-better-sidebar@0.33.0` 要求 `dsh >=0.2.2-rc.3 <0.3.0`，当前 `0.2.1-rc.4`，被拒；这是预期行为，不是 bug。

**证据**：`design/handoff-teleagent-frontend.md` §7.3 记录的真实报错：

```
dsh: installation rejected: Plugin dsh-better-sidebar@0.33.0 is incompatible with dsh 0.2.1-rc.4:
requirements {"engines.dsh":">=0.2.2-rc.3 <0.3.0"}.
...
dsh: to accept the risk, run: dsh plugin --profile web allow-version dsh-better-sidebar@0.33.0
     --dsh-version 0.2.1-rc.4 --accept-risk
```

- 当前 dsh 版本经本机 `@deepseek-ai/dsh/package.json` 复核为 `0.2.1-rc.4`。
- 放行路径已落代码：Rust 侧 `dsh_plugins.rs` 的 `ALLOWED_SUBCOMMANDS` 含 `allow-version`；前端在 `design/handoff-teleagent-frontend.md` T2 里有「允许并重试」按钮，走的是 Rust `dsh_plugin_run`。
- 桥接服务虽然也在 `dsh.mjs` 的 `ALLOWED_PLUGIN_ACTIONS` 里列了 `allow-version`，但它拒绝以 `-` 开头的 `packages` 元素，实测返回 `{"ok":false,"log":"Invalid package specifier: --dsh-version"}`；所以放行只能走 GUI 或 CLI，不能走桥接。

### 2.3 `dsh web` 起得来，无 token 401、带 token 303

**证据**：`design/handoff-doubao-rust.md` §T1 的实测记录：

```
dsh web: http://127.0.0.1:63999/?token=we1BAaDySOTzL0rwo57Y3APEfDfE6J81QIqxa7Wv-sE
```

- 无 token 访问 → HTTP 401；带 token 访问 → HTTP 303（跳会话）。
- `src-tauri/src/dsh_web.rs` 的 `parse_web_line()` 按 `dsh web: ` 锚点解析 url / token / port，忽略其它日志行；启动命令是 `<node> <dsh bin.js> --profile web --port <p> --no-open`，`START_TIMEOUT` 为 60 秒。
- `DshWebSession` 四个字段 `url / token / port / pid` 已冻结，前端按这些字段取值。

### 2.4 GUI 进程 PATH 缺用户目录，导致 CLI 探测全空 —— 已修复

**事实**：叠号作为 GUI 应用从 launchd 继承的 `PATH` 只有 `/usr/bin:/bin:/usr/sbin:/sbin`，用户装的 CLI（Homebrew / npm -g / nvm / cargo / `~/.local/bin`）全部缺席；不补齐的话 `probe_local_cli_agents` 会漏掉本机实际存在的命令。

**证据**：

- `src-tauri/src/dsh_plugins.rs` 的 `compose_path_env()` 上方注释明确写了这一点（约 311–313 行），并说明"不补齐的话 probe_local_cli_agents 与所有本地 CLI agent 都找不到命令"。
- 修复已在代码里：`compose_path_env()` 按 `shim → node 目录 → Homebrew/系统目录 → 用户目录 → 继承 PATH` 顺序去重合并；`nvm_node_bin()` 用数字段比较选最高版本，避免把 `v9` 排在 `v26` 后面；`build_path_env()` 是对外入口。
- `src-tauri/src/dsh_web.rs` 的 `probe_blocking()` 就是拿 `build_path_env()` 拆目录逐个找 `<dir>/<name>`，`read_cli_version()` 带 3 秒超时、首行、截 120 字符。
- 注意区分两件事：`design/handoff-doubao-rust.md` §T4 记录本机 `codex / gemini / claude / dsh / aider / opencode` **本来就没装**，所以 6 条结果全 `path: None` 是预期输出；PATH 修复解决的是"装了但找不到"。

本次未跑 `cargo check`，"已修复"指代码已落地，构建验证留给集成方。

---

## 3. 未做的事

| 事项 | 现状 | 归属 |
|---|---|---|
| ACP 客户端 | 桥接服务的 HTTP/MCP 已完成，ACP 客户端一行没写 | 路线 ② 启用时才需要 |
| profile 切换的持久化 | 前端 `dshPluginProfile` 是模块级变量，明确要求**不写 localStorage**，重启回 `web` | 前端 agent（见 `design/handoff-teleagent-frontend.md` T1） |
| 插件市场镜像 | 没有本地镜像，装插件仍走 npm / pnpm 公网 | 未排期 |
| 路线 ① 的前端 provider 配置 | Rust session 已可用，前端还没把 url/token 填进 provider 表单 | 前端 agent |
| 构建 / 签名 / DMG / 实机验收 | 未执行（本轮红线禁止构建） | 集成方 |

---

## 4. 分工边界

| 谁 | 接什么 | 当前状态 |
|---|---|---|
| 桥接 agent（agy） | `scripts/dsh-bridge/**`：把 DSH 做成 HTTP + MCP 桥，给别的软件用 | 已完成并自检通过；文档见 `design/dsh-bridge.md` |
| 前端 agent（teleagent） | `src/main.ts`、`src/antumi.css`、`src/types.ts`：插件页 profile 切换、allow-version、逐包同步、CLI 预设与探测；第二轮 T5–T7 | 第一轮已验收；第二轮按 `design/handoff-teleagent-frontend-2.md` 收尾 |
| Rust agent（豆包） | `src-tauri/src/dsh_web.rs` 四个命令；`dsh_plugins.rs` 仅按需补 `pub(crate)` | 代码已写，未构建；交接单 `design/handoff-doubao-rust.md` |
| 集成方 | 构建、签名、部署 `/Applications/叠号.app`、出 DMG、实机验收；路线 ① 的 provider 联调 | 待接 |

跨边界规则：前端一律通过 `invoke` 调 Rust，不直连本地 HTTP（CSP 限制见 `design/dsh-bridge.md`）；`scripts/dsh-bridge/**` 与 `design/**` 对前端/Rust agent 都是只读参考。
