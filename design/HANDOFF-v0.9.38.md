# `user`（multi-agent-account-manager）交接文档 · v0.9.38

> 生成时间：2026-12-13 (CST)  
> 适用范围：新会话接手开发、Windows 出包验证与多端使用落地

---

## 一、仓库与当前基线

| 项 | 状态 / 值 |
|---|---|
| 本地仓库 | `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager` |
| GitHub `origin` | `https://github.com/aipxu7xs/multi-agent-account-manager.git` |
| 上游 `upstream` | `https://github.com/ldjx7/multi-agent-account-manager.git`（已合入 `v0.7.0` / `cd2d411`） |
| 当前版本 | `package.json` / `tauri.conf.json`：`0.9.38`；`Cargo.toml`：`0.7.0` |
| macOS 本机部署 | `/Applications/user.app`（`CFBundleShortVersionString=0.9.38`、`CFBundleVersion=938`、`CFBundleDisplayName=user A938`） |
| Windows 构建状态 | **未在 Windows 上实际编测**（`v0.9.10 → v0.9.38` 共 53 个提交仅在 macOS 验证） |
| Windows 专项 CI | 已新增 `.github/workflows/windows-build.yml`（仅手动触发 `workflow_dispatch`，单跑 `windows-2025` 出 NSIS `*-setup.exe`） |

### 已验证单测基线（v0.9.38 `6b7e7a1` 构建前最后一次代码修改后实跑）

- `NODE_ENV=development npx tsc --noEmit`：**0 错误**
- `node scripts/dsh-bridge/test.mjs`：**20 passed / 0 failed**
- `cargo test --lib`（macOS）：**179 passed / 0 failed / 0 ignored**（仅 1 条既有未使用函数警告 `src-tauri/src/plugin_market.rs:346` `market_cache_exists`）

---

## 二、自 `0.9.9`（`9def61d`）以来的核心改动

1. **存储与主界面性能瘦身（对应原版 Windows 切号/打字/渲染卡顿死穴）**
   - `ad2ef09` / `9b56f89`：`cueDirectChats` 聊天记录不再落盘到 `accounts.json`（实机文件从 ~351 MB 降至 ~50 KB），备份同步仅带元数据与 Cookie，移除冗余 `media-offload` / `off-` 逻辑。
   - `c918ceb` / `528c09f`：快照裁剪（单直聊最多推最近 200 条、大于 64 KB/256 KB 的内联媒体剥离为 `local_path` 懒加载）。
   - `5c0d9a5` / `39b5741`：同帧多次快照合并为一次 `rAF` 渲染；消息列表 HTML 按签名缓存跳过未变节点。
   - `a216815`：修复 `IntersectionObserver` 监听隐藏 `<img>` 导致缓存图永不加载的死锁、CSP 外链图回退、Cue 迟到/纯图附件合并。
2. **合并上游 `v0.7.0` & 手机遥控**
   - `2a0bdbc` / `520f62a`：合入上游 **内置大脑**（OpenAI Function Calling 桌面控制循环）、**`desktop_tools.rs`**（9 个桌面工具 + 风险审批 + `Cmd/Ctrl+Shift+Esc` 急停）、**`mcp_bridge.rs`**（本地 MCP HTTP JSON-RPC 桥）、群聊并行/引用增强。
   - `660c4cb` / `6e56c78`：局域网 **手机遥控 v1**（`mobile_bridge.rs`，Token 配对与 `/api/state` / `/api/switch` / `/api/send`）。
3. **登录态、协议与 UI 修复**
   - `480d28c` / `57d5046` / `4e394d8`：Cue 隔离浏览器真隔离、`cue-session.json` 落盘优先读取、仅服务端 401/403 触发登出、命令面板（`Cmd/Ctrl+K`）与账号级内存统计。
   - `6f9ac0c`：紧凑左侧导航避免“大脑/插件”被遮挡，修正顶栏标题区与刷新按钮重叠。
   - `40e5249`：保留 Muse/小豆无状态单聊多步控电脑上下文、macOS 主动调用 `CGRequestScreenCaptureAccess()`。
   - `6b7e7a1`：根治 macOS 切「⚡ 协议」丢 Cookie —— 关闭 `WKWebView` 前快照 `wk-cookies.json`（`0o600`），`platform.rs` 新增 `Cookies.binarycookies` 直接解析兜底，并禁止 `refresh_lightweight_account_status` 本地空读误标登出。

---

## 三、关键代码入口

| 模块 | 路径 | 说明 |
|---|---|---|
| 核心会话与通道 | `src-tauri/src/session_manager.rs` | 账号生命周期、热池/回收、单聊/群聊调度、Windows 5 分钟 Cookie 缓存 `windows_protocol_cookie_cache` |
| 桌面平台适配 | `src-tauri/src/platform.rs` | macOS `WKWebsiteDataStore` / `Cookies.binarycookies` 解析、Windows `WebView2` 代理与 Cookie 读写 |
| 电脑操控 & 权限 | `src-tauri/src/desktop_tools.rs` | 9 个桌面工具（`desktop_*`）、文本注入协议 `build_desktop_control_prompt`、风控与急停 |
| 内置大脑 / 外部 Agent | `src-tauri/src/group_transport.rs` | OpenAI 原生 `tools` 控电脑循环 `execute_openai_computer_use_loop`、本地 CLI 执行 |
| 本地 MCP 桥 | `src-tauri/src/mcp_bridge.rs` | 把 9 个桌面工具暴露给本机 MCP 客户端 |
| 手机遥控 HTTP 桥 | `src-tauri/src/mobile_bridge.rs` | 局域网极简 HTTP + Token 认证 |
| 前端单页入口 | `src/main.ts` + `src/antumi.css` | 全局渲染、171 处 `invoke` 调用、弹窗与消息流 |
| CI 打包流 | `.github/workflows/windows-build.yml` / `release.yml` | `windows-build.yml` 单编 Windows NSIS；`release.yml` 全平台发版 |

---

## 四、当前已知问题与坑位

1. **Windows 端尚未实编与实测**
   - `x86_64-pc-windows-msvc` 尚未跑过 `cargo check` / `tauri build`，需先过一次编译并实测 `WebView2` 切号、群聊与 `desktop_tools` / `sing-box` 行为。
2. **Muse 网页/协议通道拒接 `[本地电脑控制协议]` 文本代码块**
   - Muse（`hatch.metaaivm.com`）自带强系统提示词与官方 Mac 配对模型，会把拼在用户消息前的 `[本地电脑控制协议]` / ```` ```diehao-desktop ```` 识别为外部注入指令并拒答（连普通 `hello` 都会被说教）。
   - 注意：Mac 本机 `~/Library/Application Support/com.ldjx.accountmanager/accounts.json` 当前 `settings.computerUse.enabled` 仍为 `true`。
3. **CI 与 UI 遗留细节**
   - `.github/workflows/release.yml` 第 87、389 行仍有 `"叠号"` 字样，且 `workflow_dispatch` 会全平台（macOS + Windows + Android + iOS）一起跑。
   - Cue 原生单聊顶栏右侧按钮在 `src/styles.css:8980` 因 `padding: 0 52px` 预留偏窄，与右上角品牌角略有重叠。
   - Mac 本机留有 351 MB 历史备份 `~/Library/Application Support/com.ldjx.accountmanager/accounts.json.bak-media`（可随时手动删）。

---

## 五、常用构建命令

### Windows 端

- **方式 A（推荐，GitHub Actions）**：在 GitHub Actions 手动运行 `Build Windows Installer`（`.github/workflows/windows-build.yml`），或通过 CLI：
  ```bash
  gh workflow run windows-build.yml --ref main
  ```
  完成后下载 artifact `windows-x64-nsis`（`*-setup.exe`）。
- **方式 B（Windows 本机直接编）**：
  ```powershell
  git clone https://github.com/aipxu7xs/multi-agent-account-manager.git
  cd multi-agent-account-manager
  npm ci
  node scripts/fetch-sing-box.mjs --targets x86_64-pc-windows-msvc
  npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis --config src-tauri/tauri.desktop.conf.json
  ```

### macOS 本机验收

```bash
export RUSTUP_HOME=/Users/pxu7xs/.rustup
export CARGO_HOME=/Users/pxu7xs/.cargo
export PATH="/Users/pxu7xs/.cargo/bin:$PATH"
export HOME=/Users/pxu7xs

NODE_ENV=development npx tsc --noEmit
node scripts/dsh-bridge/test.mjs
(cd src-tauri && cargo test --lib)
env -u CI npm run tauri build -- --target x86_64-apple-darwin --bundles app
```

---

## 六、推荐实施路线（接下来怎么做比较好）

1. **先用 `windows-build.yml` 单端出包，不走 `release.yml` 全量发版**
   - 直接触发 `.github/workflows/windows-build.yml`（仅跑 `windows-2025`），避开 `release.yml` 里 Android/iOS 耗时与签名阻塞。编译若有 `#[cfg(windows)]` 报错直接按 CI 日志修完再重新跑。
2. **Windows 上重用「轻量协议 + 多端加密同步」，压住 `WebView2` 内存**
   - 原版 Windows 卡顿的主因是全量快照序列化 + 过多常驻 `WebView2` 进程。
   - 上机后把能走协议的账号（Cue / Dot / Muse / 小豆 / Hark）一律切到原生协议模式，`maxWarmDesktopViews` 保持 `2`（仅留给自定义网页站如 Gemini）。
   - Mac 端 `0.9.38` 同步包已保证只带账号元数据与 Cookie、不带聊天记录，Windows 装好后可直接加密拉取恢复。
3. **电脑控制边界收敛，不再污染网页号正常对话**
   - 普通聊天场景先关闭 **「大脑 → 电脑控制」**。
   - 真要控电脑时只走两条正路：**「内置大脑（OpenAI Function Calling + Vision API）」** 或 **「本地 MCP 扩展（Claude Code / Codex / DSH）」**；后续可在 `session_manager.rs` 里把 `build_desktop_control_prompt()` 改为仅对显式开启控电脑的成员/非 Muse 成员生效，彻底杜绝普通对话被强注代码块说明。
