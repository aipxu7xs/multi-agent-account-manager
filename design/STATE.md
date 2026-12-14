# user 项目状态快照

> 用途：任何新会话读这一份就能接手，不必翻历史。
> 维护：每次交付后更新「版本」与「已完成 / 待办」两节。
> 最后更新：0.9.38 · 结构整理轮 · 详细交接见 `design/HANDOFF-v0.9.38.md`、本轮见 `HANDOFF-2026-12-14.md`

---

## 一、这是什么

`user`（原「叠号」）是 Tauri 2 桌面与多端应用（当前主力验证在 macOS，已合并上游电脑控制并补齐 Windows 专项 CI）：
- 多 AI 账号工作台（Muse / Hark / Cue / 小豆 / Dot 五个协议适配器 + 28 个自定义网页预设）
- 内置大脑 & 电脑操控（`desktop_tools.rs` 9 个桌面工具 + OpenAI 原生 `tools` 循环 + `mcp_bridge.rs` 本地 MCP 桥）
- DSH（DeepSeek Harness）生态接入（插件管理、插件市场、桥接服务、`dsh web` 生命周期）
- 本地 CLI agent + 手机遥控 v1（`mobile_bridge.rs` 局域网 HTTP + Token 配对）
- 代理池（sing-box sidecar，TUN 绕过、订阅、测速）+ 多端加密同步

仓库：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager`  
远端：`https://github.com/aipxu7xs/multi-agent-account-manager`（fork 自 `ldjx7/multi-agent-account-manager`）

---

## 二、当前版本与部署

| 项 | 值 |
|---|---|
| 版本 | 0.9.38 |
| CFBundleVersion | 938 |
| CFBundleDisplayName | user A938 |
| Bundle ID | com.ldjx.accountmanager |
| macOS 已安装 | `/Applications/user.app` |
| Windows CI | `.github/workflows/windows-build.yml`（手动触发，产 `windows-x64-nsis`）；已在本机（Windows 11 / `x86_64-pc-windows-msvc`）实编通过，安装包产出路径 `D:\aaa\dist\user_0.9.38_x64-setup.exe` |

---

## 三、代码地图

### Rust（`src-tauri/src/`）

| 文件 | 职责 |
|---|---|
| `lib.rs` | 命令注册（`generate_handler!`）、启动、托盘 |
| `session_manager.rs` | 核心：账号会话、webview 温池、桌面布局、A2A、群聊、离线 Cookie 快照与缓存 |
| `storage.rs` | 数据模型与迁移（`accounts.json` 仅存元数据，不落盘 `cueDirectChats` 消息） |
| `desktop_tools.rs` | 9 个本地电脑控制工具、风险分级审批、全局急停 `Cmd/Ctrl+Shift+Esc` |
| `mcp_bridge.rs` | 本地 MCP HTTP JSON-RPC 服务（暴露桌面工具） |
| `mobile_bridge.rs` | 局域网手机遥控 HTTP 服务 + Token 配对 |
| `browser_bridge.rs` | Chrome 扩展桥接 |
| `group_transport.rs` | 群聊传输、OpenAI 原生 `tools` 控电脑循环、本地 CLI agent 执行 |
| `dsh_plugins.rs` / `dsh_web.rs` / `plugin_market.rs` | DSH 插件清单、dsh web 生命周期、插件市场索引 |
| `singbox_sidecar.rs` | 代理池 sing-box 进程与配置生成 |
| `platform.rs` | 平台能力（macOS `WKWebsiteDataStore` / `Cookies.binarycookies` 解析、Windows WebView2、权限弹窗） |
| `protocol_*.rs` | 五个适配器协议（`cue` / `muse` / `hark` / `dot` / `xiaodou`） |
| `self_hosted_sync.rs` / `sync_bundle.rs` / `im_channel.rs` / `note_agent.rs` | 多端加密同步、微信/QQ 通道、AI 笔记动作 |

### 前端（`src/`）

| 文件 | 职责 |
|---|---|
| `main.ts` | 单文件前端（约 2.4 万行），所有渲染、命令面板、媒体懒加载与交互 |
| `antumi.css` | 视觉层（Antumi 设计语言，重定义 `--wx-*` 变量） |
| `styles.css` | 基础样式 |
| `types.ts` | 共享类型 |
| `background-rest.ts` | 窗口失焦暂停动画 |

### 脚本（`scripts/dsh-bridge/`）

零依赖 Node 桥：HTTP REST + MCP stdio，把 DSH 能力开放给外部客户端。`test.mjs`（20 单测）。

---

## 四、已完成（0.9.10 → 0.9.38 摘要）

| 版本 | 核心内容 |
|---|---|
| 0.9.10–0.9.16 | 命令面板、`t3` 账号内存、Cue 隔离浏览器、浏览器选择器、`cue-session.json` 落盘优先读取 |
| 0.9.19–0.9.30 | 快照裁剪（200 条）+ 媒体剥离 + 同帧合并 + 列表签名缓存 + 命令面板原生视图遮挡修复 |
| 0.9.31 | 手机遥控 v1（`mobile_bridge.rs`） |
| 0.9.33–0.9.34 | 移除冗余 `media-offload`，同步剥离云端聊天记录；修复懒加载死锁与 Cue 迟到附件漏收 |
| 0.9.35–0.9.36 | 合入上游 `v0.7.0`（内置大脑 / 电脑操控 / 本地 MCP 桥）；修复左侧导航裁剪与顶栏重叠 |
| 0.9.37 | 保留 Muse/小豆单聊多步控电脑上下文，接入 macOS 录屏权限主动申请与 UI 指引 |
| **0.9.38** | **macOS `WKWebsiteDataStore` 无 WebView 时兜底 `Cookies.binarycookies` + 切前快照，修通 Muse 切「⚡ 协议」丢 Cookie** |

---

## 五、当前待办

| 编号 | 任务 | 优先级 | 说明 |
|---|---|---|---|
| W1 | 触发 `windows-build.yml` 跑通 Windows x64 构建与实机流畅度验证 | **P0** | 编译/单测/打包 ✅ 全绿；实机流畅度待用户实测 |
| C4 | 收敛 `build_desktop_control_prompt()` 注入范围 | P1 | ✅ 已完成（`supports_desktop_control_prompt` 守卫，Muse 不再注入） |
| U2 | Cue 原生单聊顶栏右侧间距微调（`src/styles.css`） | P2 | 已调整右侧留白，待实机确认 |
| R1 | 清理 `release.yml` 中遗留 `"叠号"` 标题与按平台过滤开关 | P2 | ✅ 本轮完成（release.yml 三处旧名已改为 user）；平台开关现状见下方报告 |
| S1 | 结构债：拆分单体文件 | P2 | `session_manager.rs` 38828 行、`src/main.ts` 23593 行。URL 策略已抽出为 `session_manager/url_policy.rs`，后续按同样方式继续拆（quota 评估、prompt 构建、cookie 读取） |

详情、避坑与实操建议见 [design/HANDOFF-v0.9.38.md](HANDOFF-v0.9.38.md)。

---

## 六、构建与验收（机械步骤）

```bash
export RUSTUP_HOME=/Users/pxu7xs/.rustup
export CARGO_HOME=/Users/pxu7xs/.cargo
export PATH="/Users/pxu7xs/.cargo/bin:$PATH"
export HOME=/Users/pxu7xs
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager

# 1) 静态检查与单测（基线：tsc 0 / dsh-bridge 20 / cargo lib 188 passed · Windows x64 实测）
NODE_ENV=development npx tsc --noEmit
node scripts/dsh-bridge/test.mjs
(cd src-tauri && cargo test --lib)

# 2) macOS 构建（注意清掉 env 里的 CI=1）
env -u CI npm run tauri build -- --target x86_64-apple-darwin --bundles app

# 3) 仅触发 Windows NSIS 打包（GitHub Actions）
gh workflow run windows-build.yml --ref main

# 4) Windows 本机打包（Windows 11，产出 dist\user_0.9.38_x64-setup.exe）
npm run tauri build -- --target x86_64-pc-windows-msvc --bundles nsis
```

---

## 七、已知坑（关键几条）

| 坑 | 说明 |
|---|---|
| **Tauri v2 ACL 三处登记** | 新命令必须同时改 `build.rs`、`capabilities/manager.json`、`lib.rs` |
| **macOS `WKWebsiteDataStore` 无活视图读空** | 无附着 `WKWebView` 时 `getAllCookies` 常返回空；非 Cue 账号已靠 `wk-cookies.json` + `Cookies.binarycookies` 兜底 |
| **`tauri build` 与 `CI=1`** | 环境变量里带 `CI=1` 会让 `tauri-cli` 报错，必须 `env -u CI` 或设 `CI=true` |
| **本机 `open user.app` 的 `HOME`** | 从隔离终端拉起 `/Applications/user.app` 时务必加 `--env HOME=/Users/pxu7xs` |
| **Muse 控电脑限制** | Muse 会拒接用户消息前拼的 ```` ```diehao-desktop ````；稳定控电脑走「内置大脑（API）」或「本地 MCP 桥」 |
