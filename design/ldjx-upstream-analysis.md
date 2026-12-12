# 上游 ldjx7 v0.7.0 分析

> 对比基准：上游 `9869545`（v0.6.2）→ `cd2d411`（v0.7.0，单 commit 汇总，45 文件，`+15,184 / -1,606`）。
> 我方仓库 `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager`（基线 `5de8e24`，产品版本 0.9.4，含未提交改动）。
> 所有「我们有没有」均以 grep 实测为准，未命中即视为不存在。

## 结论摘要（三句话）

1. v0.7.0 的主线是把「一个 OpenAI 兼容主模型（内置大脑）+ 9 个桌面工具 + 双轨执行循环（API 走 `tool_calls`、网页账号走 diehao-desktop 代码块）+ 双向 MCP 网关 + 跨设备派发」拼成桌面 Agent 闭环，剩下的群聊与代理池改动都是围绕这条主线的实战修复。
2. 这四条主线在我们仓库里是**零实现**（`src-tauri/src` 全库 grep `desktop_tools` / `computer_use` / `mcp` / `cross_member_context` 全部 0 命中），但我们在 DSH 生态、CLI 预设广度、视觉层和低配机调优上明显领先，产品版本也高一个代际。
3. MCP 部分**不重叠**：上游是「叠号 ↔ 外部 MCP 服务」的双向网关，我们是「外部客户端 → DSH CLI」的单向桥，互补大于冲突，代码不必合并、协议层可以互通。

---

## A. 上游 v0.7.0 新增

新增 Rust 文件只有两个：`src-tauri/src/desktop_tools.rs`（2,109 行）、`src-tauri/src/mcp_bridge.rs`（930 行）；新增 Tauri command 12 个；`Cargo.toml` 新增 `xcap 0.8`、`enigo 0.6`、`image 0.25`，`arboard` 从 `macos|windows` 专用依赖提为通用依赖并启用 `image-data`。

### A-1 内置大脑（built-in brain）

**代码位置**
- `src/main.ts:1392-1393`：`BUILTIN_BRAIN_AGENT_ID = ...0b01`（桌面）、`MOBILE_BRAIN_AGENT_ID = ...0b02`（移动）
- `src/main.ts:1395-1440`：`BRAIN_MODEL_PRESETS` 六个预设（Magpie 本地 `127.0.0.1:3425/v1`、OpenAI、OpenRouter、Gemini 兼容、DeepSeek、Ollama）
- `src/main.ts:4504-4528`：`getLocalBrainCandidates` / `getConfiguredLocalBrainAgent`
- `src/main.ts:7484-7509`：三 Tab 弹窗（模型配置 / 电脑控制 / MCP 扩展）
- `src-tauri/src/storage.rs:426`：`ComputerUseSettings.local_brain_agent_id`
- `src-tauri/src/lib.rs`：`fetch_openai_models`（拉 `/models`）

**用途**
它不是新的推理内核，也不是新的 Agent 类型——`ExternalAgentKind` 仍是 `"openai_api" | "local_cli"`（`src/types.ts:426`）。「内置大脑」本质是**把一个 `openai_api` 外部 Agent 升格为默认主模型**，再用 `local_brain_agent_id` 记住选中的是谁，界面上给它一个左侧 Rail 顶级入口。因此它天然同时服务三件事：单聊的主模型、群聊的默认成员（文案：「为叠号配置唯一的主大模型（支持视觉识图与控制电脑），可用于单聊与群聊协作」）、以及电脑控制的决策端。移动端可独立选「本机大脑」，不覆盖桌面端配置。

**是否值得跟**：**部分跟**。`/models` 动态拉取 + `supportsVision` 能力标记这两点非常实用（我们的模型名还是纯手填）；三 Tab 的入口形态不建议照抄——我们已经有 DSH 插件页和外部 Agent 页，再叠一个顶级入口会重复。

### A-2 本地 Computer Use（CUA）

**代码位置**
- `desktop_tools.rs:285-435`：9 个工具 schema，统一 `0..1000` 归一化坐标
- 执行层：控件树走 `osascript`（`:678`、`:829`）、截屏走 `xcap::Monitor`（`:732`）、鼠标键盘走 `enigo`（`:1092+`）、剪贴板 `arboard`、网页抓取走 `reqwest` + headless Chrome `--dump-dom`、搜索走 DuckDuckGo
- 双轨执行：`group_transport.rs:552 execute_openai_computer_use_loop`（API 模型，真 `tools`/`tool_calls` 循环）；`session_manager.rs:17100 execute_chat_desktop_action_blocks`（网页账号，解析代码块）
- 提示词：`desktop_tools.rs:187 build_desktop_control_prompt`，注入点 `session_manager.rs:14165 / 17467 / 29908`
- 急停：`session_manager.rs:6796`，`CommandOrControl+Shift+Escape`

**用途**
九个工具：`desktop_ui_tree` / `desktop_screenshot` / `desktop_mouse` / `desktop_keyboard` / `desktop_clipboard` / `desktop_open` / `desktop_file` / `desktop_shell` / `desktop_browser`。

关键是**双轨**，这是最值得学的地方：
- **API 模型**走原生 function calling。`group_transport.rs:616-619` 组装 tools 并把 MCP 工具合并进来；带 `prune_old_screenshots`（历史截图只留最近 2 张，其余替换成占位文本，控 token）、连续 4 次重复同一动作熔断、连续 5 次失败停止、步数上限弹窗确认。
- **网页账号**（Muse/Hark/Cue/Dot）没有 function calling，于是靠提示词约定输出 diehao-desktop 围栏代码块（单块最多 6 个动作），`parse_desktop_action_blocks` 解析 → 风险分类 → 审批 → 执行 → 把文本结果和截图当作新附件回灌，形成循环。`max_steps` 默认 0（不限），到限时才弹「已执行 N 步，是否继续？」

**安全护栏**：三档审批 `always_ask` / `auto_gui_ask_shell`（默认）/ `auto_all`（`storage.rs:380-390`）；应用黑白名单默认拦 Keychain / 1Password / Bitwarden / Passwords / System Settings；macOS 录屏 + 辅助功能权限探测（`check_permissions`）；本地 MCP 通道也复用同一套判据。

**是否值得跟**：**值得，但别默认进包**。`xcap` / `enigo` / `image` 三个原生 crate + macOS 权限弹窗 + 签名要求，跟我们 `opt-level = "s"` + `lto = "thin"` + `strip` 的瘦身路线直接冲突。建议做成编译期 feature，先只上 `screenshot` / `mouse` / `keyboard` / `ui_tree` 四个工具跑通闭环。

### A-3 远程 Computer Use

**代码位置**
- `storage.rs:445` `RemoteHostPresence`
- `self_hosted_sync.rs:92-140` 四个新 `SyncEventPayload`：`RemoteHostPresence` / `RemoteTaskDispatch` / `RemoteApprovalDecision` / `RemoteTaskCancel`
- `session_manager.rs:21152 push_local_host_presence`；`self_hosted_sync.rs:787-813` 心跳 25s、每 2 拍推一次 presence（≈50s）
- 门禁三处：`session_manager.rs:13970`、`:21769`、`:21802`

**用途**
手机或另一台电脑把任务派给目标电脑，目标电脑本地执行 CUA 并回传进度、审批请求、取消信号。三道硬门禁：目标机必须 `computer_use.enabled && allow_remote_control`；心跳 120s 内；附件必须是 base64（纯本地路径不支持），单次总 base64 ≤ 1.2MB。

**是否值得跟**：**暂不急**。它强依赖自建同步服务长期在线；我们的 `self_hosted_sync_*` 命令已经齐全（`build.rs` 有五个），缺的是 presence 语义和派发协议，属于「有了 CUA 才谈得上」的第二层能力。

### A-4 MCP bridge

**代码位置**：`mcp_bridge.rs` 全文；`storage.rs:461-520`（`McpServerConfig` / `LocalMcpServerConfig` / `LocalMcpStatus`）；`lib.rs` 12 个新命令里有 5 个直接服务它（`upsert_mcp_server` / `delete_mcp_server` / `test_mcp_server` / `get_local_mcp_status` / `update_local_mcp_server`）。

**用途**：双向。Client 侧吃外部 MCP 工具喂给大脑；Server 侧把 9 个桌面工具吐给 Claude Code / Cursor。细节见 C 节。

**是否值得跟**：**Client 侧值得，Server 侧看 CUA 是否落地**。

### A-5 群聊、附件与协议

| 改动 | 代码位置 | 说明 |
|---|---|---|
| 成员互看开关 | `session_manager.rs:27896` 写入、`:29961 / 30024 / 30088 / 30149` 组装 | `cross_member_context`，默认 `true`；关掉即多模型盲测 |
| @模糊点名 | `session_manager.rs:29963-30020` | 按别名字符数倒序匹配提问文本，最多取 2 个成员的最近回复注入 |
| 引用回复 | `session_manager.rs:28378` | 新增 `reply_to_id` |
| 附件规格 | `session_manager.rs:13939`、`:28401` | 单/群聊统一 6 个；base64 上限 20MB；带本地路径可放宽到 50MB（`local_path` 直达，不 base64 上传） |
| 选本地附件 | `lib.rs` `pick_local_attachment_files` | 原生文件选择器，返回路径而非 base64 |
| Dot 协议 | `protocol_dot.rs` `poll_room_dot_messages` / `assemble_asb_turn_text` | Room 后续消息轮询 + ASB 回合文本组装 |
| Muse 协议 | `protocol_muse.rs` `send_muse_fs_write` | FS 写入独立通道 |
| 排序/筛选 | `lib.rs` 补注册 `reorder_group_chats` / `reorder_providers`；`main.ts:2287` `CHAT_FILTER_PREFS_STORAGE_KEY` | 缺权限声明的陈年 bug + 顶部标签自定义 |

并行 / 评审流 / A2A 三种协作模式 **v0.6.2 就有**（`git show 9869545:src/main.ts` 里三个词各命中 7 次），不是本次新增，别误判。

**是否值得跟**：**最值得**。全部是低成本高收益，且不依赖 CUA。

### A-6 代理池升级

**代码位置与改动**
- `singbox_sidecar.rs:1050`：`is_virtual_tun_iface` 的厂商前缀表新增 `meta` / `verge` / `flclash`
- `singbox_sidecar.rs:1073-1090`（macOS）：默认路由判定从 `iface.starts_with("utun")` 改为通用虚拟网卡判断；新增 `198.18.*` Fake-IP 识别，路由前缀从只认 `/1` `/2` 扩到 `/3`~`/8`
- `singbox_sidecar.rs:1129-1150`（Windows）：`Get-NetRoute` 从只查 `0.0.0.0/0` 改为 `0.0.0.0/0` + `0.0.0.0/1` + `128.0.0.0/1`，输出新增 `Prefix` 字段，排序改为 `RouteMetric + InterfaceMetric`，并要求 TUN 真正接管默认路由才认
- `singbox_sidecar.rs:1187-1201`：IPv4 直连 DNS 从 `223.5.5.5` 改为 DoH `https://223.5.5.5/dns-query`
- `singbox_sidecar.rs:1487` / `:1555`：DNS 块从「仅 mobile / ipv6 / 无 IPv4 路由才写」改为**所有场景都写**
- `platform.rs:3859`：`probe_generate_204` 超时，或 connect 失败且冷启动耗时 ≥300ms 时允许回退重测
- `singbox_sidecar.rs:2120+`：`test_subscription_nodes_temp` 拆出 `run_singbox_test_batch`，双探针（gstatic → cloudflare）、超时 6s→7s、bypass 全失败时自动无 bypass 重跑

**用途**：让叠号的 sing-box 在国内 Clash Verge / FlClash 半接管 TUN 的环境下不再互相打架，并让订阅节点测速不再一失败就全红。

**是否值得跟**：**最值得，P0**。改动小、纯收益、无新依赖。

---

## B. 我们缺的

> 分析期间该仓库有并行会话在改动（10:51 落了代理池补丁），因此下表的「现状」标注了复核时间；同一条目请以最新工作区为准。除此之外所有结论均为静态读码 + grep 实测。

| # | 缺口 | 我方现状（grep 证据） | 落地代价 | 优先级 |
|---|---|---|---|---|
| 1 | **代理池：DoH + 全场景 DNS 块 + 双探针测速**（TUN 识别部分已落地） | 复核于 10:52。**已落地**（并行会话 10:51 写入工作区，行内注释「移植自上游 ldjx7 v0.7.0 (cd2d411)」）：`is_virtual_tun_iface` 增 `meta`/`verge`/`flclash`、macOS `198.18.*` 与 `/3`~`/8` 前缀、Windows `Prefix` 字段与 `RouteMetric+InterfaceMetric` 排序、`platform.rs:3859` 的 `should_fallback`。**仍缺三处**：`singbox_sidecar.rs:1193` 仍是 `"223.5.5.5"`（未换 DoH `https://223.5.5.5/dns-query`）；`:1493` 与 `:1561` 仍是 `else if cfg!(mobile) || enable_ipv6 || !ipv4_route`（未改为全场景写 DNS 块）；`run_singbox_test_batch` **0 命中**（测速仍单探针、6s 超时、无 bypass 全失败重跑） | **0.3 天**。只补上述三处 + 单测，涉及 `singbox_sidecar.rs` | ~~**P0**~~ **已完成** |
| 2 | **MCP Client（外部工具接入）** | `src-tauri/src` 全库 grep `mcp` **0 命中**；`ExternalAgentRecord` 无任何 mcp 字段；`group_transport.rs` grep `tool_calls`/`"tools"` **0 命中**（我们的 API 成员是纯文本，没有 function calling 链路） | **2-3 天**。移植 `mcp_bridge.rs` 的 Client 半（约 500 行）+ 给 `group_transport` 的 API turn 加 `tools` 循环骨架，涉及 `storage.rs`/`lib.rs`/`build.rs`/`manager.json`/`types.ts`/`main.ts` | **P1** |
| 3 | **群聊成员互看 + @模糊点名 + 引用回复** | grep `cross_member_context` / `reply_to_id` 全库 **0 命中** | **1.5-2 天**。`storage.rs` 加字段 + 迁移、`session_manager.rs` 上下文组装（这是最细的一块）、`types.ts`、`main.ts` 引用条 UI、`antumi.css` 补样式 | **P1** |
| 4 | **附件 6 个 / 20MB / 50MB 本地路径** | `main.ts:13366` 群聊「单次最多附加 3 个文件」、`:13370` 20MB；`main.ts:15970` 单聊 3 个、`:15974` 8MB/60KB；grep `localPath` 在附件链路 **0 命中**；无 `pick_local_attachment_files` | **1 天**。`lib.rs` 加原生选择器、`session_manager.rs` 放行 `local_path` 直通、`protocol_client.rs` 适配、前端两处上限 | **P1** |
| 5 | **Dot / Muse 协议稳定性修复** | grep `poll_room_dot_messages` / `assemble_asb_turn_text` / `send_muse_fs_write` **0 命中** | **1-2 天**。`protocol_dot.rs`、`protocol_muse.rs` 按上游 diff 移植 | **P1** |
| 6 | **本地 CUA（9 工具）+ 内置大脑入口** | `src-tauri/src` grep `desktop_tools` / `computer_use` / `desktop_ui_tree` / `diehao-desktop` **0 命中**；`types.ts` 的 `ExternalAgentRecord` 只有 10 个字段，无 `supportsVision` / `enableComputerUse`；`Cargo.toml` 无 `xcap`/`enigo`/`image`，`arboard` 未启 `image-data` | **4-6 天**。新增 `desktop_tools.rs`（可先裁到 4 个工具）、`storage.rs` 加 `ComputerUseSettings` + 迁移、`session_manager.rs` 网页侧代码块循环、`group_transport.rs` API 侧 `tool_calls` 循环、`lib.rs` 5 个命令（`check_desktop_control_permissions` / `open_desktop_permission_settings` / `update_computer_use_settings` / `stop_desktop_control` / `resolve_desktop_approval`）、`build.rs`+`manager.json`、`Cargo.toml`、`main.ts` 大脑弹窗；另需 macOS 权限与签名联调 | **P2** |
| 7 | **本地 MCP Server（把桌面工具给 Claude Code）** | grep `LocalMcpServerConfig` **0 命中**；依赖 #6 | **+300 行 / 1 天**（在 #6 之上） | **P2** |
| 8 | **跨设备远程派发** | grep `RemoteHostPresence` / `allow_remote_control` **0 命中**；`self_hosted_sync_*` 命令已有 | **3-4 天**，依赖 #6；`self_hosted_sync.rs` 四事件 + `session_manager.rs` presence 与派发 + `sync-server`/`sync-server-cf` 配合 | **P2** |
| 9 | **顶部筛选标签自定义显示与排序** | grep `CHAT_FILTER_PREFS` **0 命中** | **0.5 天**，纯前端 `main.ts` + `antumi.css` | **P2** |
| 10 | **`supportsVision` / `providerPreset` 字段** | `types.ts` 的 `ExternalAgentRecord` 无这两个字段（上游多 5 个：`providerPreset`/`supportsVision`/`enableComputerUse`/`hostDeviceId`/`hostDeviceName`） | **0.5 天**，是 #2/#6 的前置 | **P1** |

> **状态更新（11:10）**：上述三处已于 11:09 补齐并通过验收 —— `DIRECT_DNS_SERVER = "https://223.5.5.5/dns-query"`（singbox_sidecar.rs:1192）、两处 `else if cfg!(mobile) ...` 已去掉改为无条件 `build_direct_dns_block`、`run_singbox_test_batch`（:2132，12 并发/双探针/5s 超时/bypass 失败重试）。全量单测 120 passed。本表 P0 项全部关闭。

**明确不是缺口的一项**：`reorder_providers` / `reorder_group_chats`。上游这次是在补它自己 v0.6.2 的权限漏注册（`git show 9869545:src-tauri/build.rs` 里没有这两个），而我们**已经补过**：`src-tauri/build.rs:60-61` 已列入 `APP_COMMANDS`，`src-tauri/capabilities/manager.json` 有 `allow-reorder-providers` / `allow-reorder-group-chats`，`session_manager.rs:10156 / 10205` 有实现，`permissions/autogenerated/` 下两个 toml 也在。不要重复做。

---

## C. MCP bridge 对比

### 上游：`src-tauri/src/mcp_bridge.rs`（930 行，编译进 Tauri 主进程）

**入口**：不是独立进程，由 `lib.rs` 的 5 个命令驱动；Server 侧由 `LocalMcpServerRuntime`（`mcp_bridge.rs:512`）托管一个 `tokio::TcpListener`，绑 `127.0.0.1:19732`，端点 `/mcp`（`storage.rs:default_local_mcp_port`）。

**协议**：JSON-RPC 2.0，`protocolVersion` `2024-11-05`，`serverInfo` `{"name":"diehao-desktop"}`。
- Server 侧：**无状态 POST**。`initialize` / `tools/list` / `tools/call` 三个方法；`notifications/initialized` 与无 id 的通知返回 202；`GET /mcp` 只返回一段状态 JSON（不是 SSE 流）；鉴权是 `Authorization: Bearer <token>` + `constant_time_eq` 定时安全比较，token 为空或错配直接 401；请求体支持 `Content-Length` 和 `chunked`，上限约 2MB，读超时 10s。
- Client 侧：`Stdio`（按次 `Command::new` 起子进程，`stdio_jsonrpc_exchange`）与 `Http`（`http_jsonrpc_exchange`，同时兼容直出 JSON 和 `data:` 前缀的 SSE 两种响应体）。

**工具集**：Server 侧 = 9 个 `desktop_*` 工具，由 `desktop_tools_to_mcp_list` 从 OpenAI schema 机械转 `inputSchema`；Client 侧 = 动态发现任意外部工具，命名空间化成 `mcp__{server_id}__{tool_name}`，超长自动截断并加 `_2` 去重（`build_namespaced_tool_name`，上限 64 字符）。

**门禁**：`tools/call` 先看 `computer_use.enabled`；再按 `classify_tool_risk` × `approval_mode` 放行——`always_ask` 下只允许只读工具，`auto_gui_ask_shell` 下高危（Shell / 写文件）被拒。

### 我们：`scripts/dsh-bridge/`（`bridge.mjs` 273 + `mcp.mjs` 243 + `dsh.mjs` 601 行，另有 `test.mjs` 569 / `test-real.mjs` 635 行）

**入口**：独立 Node ESM CLI，`node scripts/dsh-bridge/bridge.mjs --mode http|mcp`，零外部依赖，只用 `node:http` / `node:readline` / `node:child_process`。

**协议**：
- HTTP 模式：`:7717` 上 `GET /health`、`GET|POST /plugins`、`POST /turn`，无鉴权，只绑 `127.0.0.1`；业务失败也返回 200，靠 `ok` 字段区分。
- MCP 模式：**换行分隔的 JSON-RPC 2.0 over stdio**（不是 `Content-Length`），`2024-11-05`，`serverInfo` `{"name":"dsh-bridge","version":"0.1.0"}`，支持 `initialize` / `ping` / `notifications/initialized` / `tools/list` / `tools/call`。

**工具集**：固定 3 个，全是 DSH 专用——`dsh_plugins_list`、`dsh_plugin_manage`（只有 `add` / `remove`）、`dsh_turn`（headless 单轮）。

### 逐项对照

| 维度 | 上游 `mcp_bridge.rs` | 我们 `scripts/dsh-bridge/` |
|---|---|---|
| 方向 | **双向**：Client（吃外部工具）+ Server（吐桌面工具） | **单向**：只做 Server，吐 DSH 能力 |
| 运行时 | 编译进 Rust 主进程，随 App 启动/停止 | 独立 Node 进程，由客户端或用户手动拉起 |
| 传输 | Server: HTTP POST + Bearer Token；Client: Stdio + HTTP/SSE | HTTP REST（无鉴权）+ stdio（无鉴权） |
| 工具数 | Server 9 个，Client 动态 | 3 个固定 |
| 鉴权 | `constant_time_eq` Bearer token | 无，仅靠绑 127.0.0.1 |
| 状态 | Server 无状态；Client Stdio 每次调用起新进程 | stdio 会话内进程常驻，stdin 关闭即退出 |
| 覆盖面 | 通用 MCP 生态 | 只覆盖 DeepSeek Harness |
| 测试 | 3 个单测（命名空间、SSE 解析、schema 转换） | 1,204 行测试（含真实联调 `test-real.mjs`） |
| 独特价值 | 让 Claude Code / Codex 能用上叠号的桌面能力 | 让任何 MCP 客户端用上 DSH 的插件管理与 headless 推理，且自动处理 `pnpm` shim 与 `MISSING_CREDENTIAL` 临时 patch 回退 |

**结论：不是同一个东西，功能零重叠，不应合并代码。**

- 职责不同：上游解决「叠号 ↔ 通用 MCP 生态」，我们解决「外部 ↔ DSH」。一个是通用网关，一个是专用适配器。
- 技术栈不同：Rust 进程内 vs 零依赖 Node 脚本。硬合并只会让 DSH 那套 pnpm shim / 凭据回退逻辑污染 Rust 主进程，得不偿失。
- **真正该做的是协议层互通**：如果做了 B-2（MCP Client），把我们自己的 bridge 挂成一条默认 Stdio 预设（`command: node`，`args: [".../scripts/dsh-bridge/bridge.mjs", "--mode", "mcp"]`），大脑立刻就能调 DSH 的插件管理和 headless 推理。这是一行配置的收益，比合并代码大得多。

**各自的短板要认清**：
- 上游 Server 的 `GET /mcp` 不提供 SSE 流，是「无状态 POST」而非严格 Streamable HTTP；对要求先建会话（`Mcp-Session-Id`）再 POST 的严格客户端可能握手失败——接 Claude Code 前得实测。
- 上游 Client 的 Stdio 每次调用重起子进程，带状态的 MCP server（需要跨调用保持会话）用不了，且高延迟。
- 我们的 HTTP 模式**完全无鉴权**，一旦把 `--host` 改成 `0.0.0.0` 等于把本机 DSH 的装插件与对话能力开放给局域网；`allow-version` 传不进去（`dsh.mjs` 拒绝 `-` 开头的参数），版本放行只能走 GUI 的 Rust 命令。
- 我们的 bridge 在叠号自己的 WKWebView 里用不了——CSP 是 `connect-src ipc: http://ipc.localhost`，前端 `fetch("http://127.0.0.1:7717")` 会被拦，只能走 Rust `invoke`。这是设计使然，不是 bug。

---

## D. 我们领先的

1. **Antumi 视觉层**：`src/antumi.css` 1,501 行，`src/main.ts:21` 导入，通过重定义 `--wx-*` 与遗留令牌做变量级联，以变量覆盖为主、仅少量定点 `!important`，不改 DOM 结构。上游 grep `antumi` 零命中。
   （注：`src/ui-refactor.css` 424 行当前**未被任何入口引用**——`main.ts` 只 import `styles.css` 与 `antumi.css`，`index.html` 也没有 link。它现在是废弃稿，别当成生效代码。）
2. **DSH 插件管理页**：`src-tauri/src/dsh_plugins.rs`（419 行）+ `src/main.ts:3951 renderDesktopPluginsTab`。支持 `web` / `desktop` 两个 profile 差异对比、`dsh.profile.bundles` 内置包读取（`dsh_plugins.rs:207-219`）、外部插件风险提示。上游对 DSH 零集成（grep `DeepSeek Harness` 全库零命中）。
3. **DSH Web 生命周期**：`src-tauri/src/dsh_web.rs`（593 行），`dsh_web_start` / `stop` / `status`，起 `dsh --profile web --port <p> --no-open`，从 stdout 解析一次性 `?token=`，退出时 `kill + wait` 回收防孤儿。上游没有对应物。
4. **外置 DSH Bridge 与测试**：`scripts/dsh-bridge/` 三个源文件 1,117 行 + 1,204 行测试 + 两篇文档（`README.md` 189 行、`QUICKSTART.md` 59 行）。上游唯一的 MCP 是 Rust 内嵌的通用网关，不覆盖 DSH。
5. **CLI Agent 预设广度**：我们 11 条（3 条 API + 8 条 CLI：Claude Code、Codex CLI、Codex CLI JSON、Gemini CLI、DSH headless、Aider、OpenCode、Antigravity `agy`，`main.ts:1158`）；上游 7 条（5 条 API + 2 条 CLI：Claude CLI、Codex CLI，`git show cd2d411:src/main.ts` 实测）。外加 `dsh_web.rs:580 probe_local_cli_agents` 探测本机 CLI 可用性与版本。
6. **GUI 应用 PATH 补全**：`dsh_plugins.rs:302 nvm_node_bin` / `:336 compose_path_env`，`group_transport.rs:392 compose_augmented_path`（`:414` 复用 nvm 逻辑），覆盖 Homebrew / `.local/bin` / `.npm-global/bin` / `.bun/bin` / `.cargo/bin` / `.volta/bin` / `~/.nvm`，并修了 `v9` vs `v26` 的字符串排序错位。macOS 从 launchd 启动 GUI 时 PATH 极简，这条是刚需。
7. **低配机 / 黑苹果性能与包体调优**：`storage.rs:181-183`（温池默认 3、上限 8、空闲回收 10 分钟），`Cargo.toml` release profile `opt-level = "s"` + `lto = "thin"` + `codegen-units = 1` + `strip = "symbols"`。上游没有这层考虑。
8. **产品代际**：我们 0.9.4，上游 0.7.0；我们基线之后还有 `+1,509 / -477`（10 文件）的未提交改动集中在 `main.ts` 与 `ui-refactor.css`。

**要清醒的一点**：上面 8 条里没有一条是「Agent 能力」层面的。我们领先的是**周边工程与生态接入**，上游领先的是**Agent 内核**（CUA + MCP 网关 + 多端派发）。这两块不冲突，但也不能拿「我们有 11 个 CLI 预设」去掩盖「我们没有任何工具调用能力」这个事实——`group_transport.rs` 里连 `"tools"` 这个字段都没出现过。

---

## 建议

**保持独立分支，不整仓 merge；按「补丁移植 → 能力补齐 → 内核自研」三段推进。**

**为什么不能 merge**：上游 `cd2d411` 是单 commit 砸下来的 15,184 行，其中 `session_manager.rs` +4,487、`main.ts` +3,568，和我们 `main.ts` 的 +971 未提交改动、`antumi.css` 的整套变量体系正面相撞。冲突量不是「解几个 hunk」，而是「两个不同产品的 UI 与状态模型对撞」，解完大概率两边都坏。

**第一段：立刻做（1 周内，纯收益、零架构风险）**
1. **P0 代理池收尾**：TUN 识别（macOS Fake-IP / Windows 前缀）与 `probe_generate_204` 回退在 10:51 已被并行会话落进工作区，**还剩三处没补**——DoH、全场景 DNS 块、双探针测速。这三处不改，Clash Verge 半接管场景下的 DNS 泄漏和「一个节点超时整批变红」都还在。
2. **P1 群聊三件套**：`cross_member_context`、@模糊点名、`reply_to_id`。盲测对比是群聊产品的核心卖点，我们缺这一块等于少一个功能维度。
3. **P1 附件规格**：6 个 / 20MB / 50MB 本地路径 + `pick_local_attachment_files`。我们的 8MB 单聊上限在 2026 年已经明显偏紧。
4. **P1 Dot/Muse 协议修复**：直接照 diff 移植，属于稳定性补丁。

**第二段：补齐 Agent 底座（2-3 周）**
5. 先做 **B-10 字段**（半天），再做 **B-2 MCP Client**。注意顺序：MCP Client 必须依赖 `group_transport` 里那条 `tool_calls` 循环骨架，而**这条骨架我们现在完全没有**——所以实际工作量比「移植 500 行」大，得先把 API 成员的调用链从「一问一答」改成「带工具的 ReAct 循环」。这一步做完，顺手就能把 `dsh-bridge` 挂成默认预设，等于用一行配置换来 DSH 全套能力进大脑。
6. 同步做 **B-9 筛选标签排序**（半天，纯前端，可并行）。

**第三段：看需求再决定（不排期）**
7. **本地 CUA**：技术上不难抄，难在包体（三个原生 crate）和 macOS 权限体验。建议先做一个**编译期 feature + 4 个工具**的 PoC（`screenshot` / `ui_tree` / `mouse` / `keyboard`），验证「让大脑帮忙点一下微信发张图」这条主链路是否真有用户价值，再决定要不要上全 9 个工具、要不要进默认包。
8. **远程派发**：等 CUA 稳定、且确认用户真的会长期挂自建同步服务之后再谈。它是 CUA 的下游，不是上游。

**一句话**：上游这次给的是「Agent 内核」，我们手里是「生态与体验」。先把上游那些**不需要动架构的补丁**（代理池、群聊、附件、协议）全部吃掉，再用 MCP Client 把工具调用这条腿接上；CUA 留作可选项，不要为了对齐版本号把 3 个原生 crate 和一堆系统权限塞进一个正在做瘦身的包。
