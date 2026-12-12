# user 项目状态快照

> 用途：任何新会话读这一份就能接手，不必翻历史。
> 维护：每次交付后更新「版本」与「已完成 / 待办」两节。
> 最后更新：0.9.9（A99）

---

## 一、这是什么

`user`（原「叠号」）是 Tauri 2 的 macOS 桌面应用：
- 多 AI 账号工作台（Muse / Hark / Cue / 小豆 / Dot 五个网页适配器）
- DSH（DeepSeek Harness）生态接入（插件管理、插件市场、桥接服务、web 生命周期）
- 本地 CLI agent（9 条预设 + 本机探测）
- 代理池（sing-box sidecar，TUN 绕过、订阅、测速）

仓库：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager`
远端：`https://github.com/aipxu7xs/multi-agent-account-manager`（fork 自 `ldjx7/multi-agent-account-manager`）

---

## 二、当前版本与部署

| 项 | 值 |
|---|---|
| 版本 | 0.9.9 |
| CFBundleVersion | 909 |
| CFBundleDisplayName | user A99 |
| Bundle ID | com.ldjx.accountmanager |
| 已安装 | `/Applications/user.app` |
| 安装包 | `release/user_0.9.9_A99_x64.dmg` |

---

## 三、代码地图

### Rust（`src-tauri/src/`）

| 文件 | 职责 |
|---|---|
| `lib.rs` | 命令注册（`generate_handler!`）、启动、托盘 |
| `session_manager.rs` | 核心：账号会话、webview 温池、桌面布局、A2A、群聊 |
| `storage.rs` | 数据模型与迁移（accounts.json） |
| `dsh_plugins.rs` | DSH profile 插件清单读写 + `dsh plugin` 转发 + PATH 补全 |
| `dsh_web.rs` | dsh web sidecar 生命周期 + 本地 CLI 探测 |
| `plugin_market.rs` | 插件市场索引（15,449 条）拉取/检索 |
| `group_transport.rs` | 群聊传输、本地 CLI agent 执行 |
| `singbox_sidecar.rs` | 代理池 sing-box 进程与配置生成 |
| `platform.rs` | 平台能力（开浏览器、权限、弹窗） |
| `protocol_*.rs` | 五个网页适配器协议 |

### 前端（`src/`）

| 文件 | 职责 |
|---|---|
| `main.ts` | 单文件前端（约 2 万行），所有渲染与交互 |
| `antumi.css` | 视觉层（Antumi 设计语言，重定义 --wx-* 变量） |
| `styles.css` | 基础样式 |
| `types.ts` | 共享类型 |
| `background-rest.ts` | 窗口失焦暂停动画 |

### 脚本（`scripts/dsh-bridge/`）

零依赖 Node 桥：HTTP REST + MCP stdio，把 DSH 能力开放给外部客户端。
`test.mjs`（16 单测）+ `test-real.mjs`（7 真实集成测试）。

---

## 四、已完成

| 版本 | 内容 |
|---|---|
| 0.7.0 | Antumi 视觉层 |
| 0.8.0 | 修 CSS 变量循环引用（边框全失效） |
| 0.9.0 | DSH 插件页 + CLI 预设 + bridge |
| 0.9.1 | GUI 进程 PATH 补齐 |
| 0.9.2 | Bridge UI 卡片 |
| 0.9.3 | bundles 漏读修复（22→28） |
| 0.9.4 | dsh web 生命周期接入 |
| 0.9.5 | 代理池 6 处 + 暂停动画 |
| 0.9.6 | 从 DSH 插件导入 agent |
| 0.9.7 | 更名 user + 推送 |
| 0.9.8 | 插件市场 + 内嵌 DSH Web + Cue 隔离登录 |
| **0.9.9** | **分屏（后端 + 前端入口）** |

---

## 五、待办（已拆成独立任务）

每项都能在**全新会话**里独立完成，互不依赖。

| 编号 | 任务 | 交接单 | 状态 |
|---|---|---|---|
| T1 | 分屏验证与打磨（比例拖动、内存展示） | `design/task-t1-split.md` | 后端已成，**仍待目视验证** |
| T2 | 剧场（双账号自动接力） | `design/task-t2-theater.md` | 未开始 |
| T3 | 账号级内存显示 | `design/task-t3-memory.md` | **已完成**（`480d28c`，含 3 个单测） |
| T4 | 命令面板（Cmd/Ctrl+K） | `design/task-t4-command-palette.md` | **已完成**（`480d28c`），英文文案待补 `src/locales/en.ts` |
| C1 | Cue 登录后掉线（诊断） | `design/task-cue-login.md` | **已完成**（根因：本地读回为空被当成未登录） |
| C2 | Cue 修复 A/B | `task-cue-fix-a.md` / `task-cue-fix-b.md` | **已完成**（`480d28c`） |
| C3 | Cue 修复 C（token 落盘 + 回退） | `design/task-cue-fix-c.md` | 进行中 |
| U1 | 合并上游 v0.7.0（内置大脑 / 电脑操控 / MCP 桥） | `design/upstream-v0.7.0-merge-plan.md` | 未开始，**排在本批收尾之后** |

**T1 为什么还挂在那**：这个 app 是原生子 webview 叠在 HTML 层之上，AX 树报的窗口坐标属于
`Muse · 主号` 子窗口而不是屏幕上的画面。盲点会点进真实账号的会话里。要验证必须人工点，
或者找到能安全定位的方式。

### 派发方式：本地 agent 桥

不用把整个仓库塞进一个会话。桥起来之后可以按任务派给独立进程、独立上下文的 agent：

```bash
# 1) 起桥（本机已在 7717 常驻）
node scripts/dsh-bridge/bridge.mjs --mode http --port 7717

# 2) 单个任务
curl -s -X POST http://127.0.0.1:7717/turn -H 'Content-Type: application/json' \
  -d '{"profile":"web","prompt":"<任务正文>","timeoutMs":900000}'

# 3) 批量派发 + 机械合并（推荐）
node scripts/dsh-bridge/fanout.mjs --tasks design/fanout-tasks.json --concurrency 2
# 产物：.dsh-fanout/<runId>/{<id>.json,<id>.md} + report.md
```

**并发限制**：`fanout.mjs` 不会给文件加锁。两个任务都要改 `src/main.ts` 时必须串行
（`--concurrency 1` 或 `--only t3` 逐个跑），否则会互相覆盖。

**构建锁**：`cargo` 同一时刻只能一个进程占 target 目录，所以并行任务里各自跑
`cargo check` 会互相排队，不影响正确性但会变慢。

---

## 六、构建与验收（机械步骤）

```bash
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager

# 1) 静态检查
export PATH="$HOME/.cargo/bin:$PATH"
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use v26.15.0
(cd src-tauri && cargo check --target x86_64-apple-darwin --release)
NODE_ENV=development npx tsc --noEmit

# 2) 单测（基线：125 passed）
(cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib)
node scripts/dsh-bridge/test.mjs          # 16 passed
node scripts/dsh-bridge/test-real.mjs     # 7 passed

# 3) 构建
NODE_ENV=development npx tauri build --target x86_64-apple-darwin --bundles app

# 4) 签名部署（改版本号与显示名）
APP="src-tauri/target/x86_64-apple-darwin/release/bundle/macos/user.app"
cp src-tauri/binaries/sing-box-x86_64-apple-darwin "$APP/Contents/MacOS/sing-box"
chmod +x "$APP/Contents/MacOS/sing-box"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName user A<NN>" "$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion <NNN>" "$APP/Contents/Info.plist"
xattr -cr "$APP" && codesign -s - --force --deep "$APP"
pkill -f "user.app/Contents/MacOS"; sleep 1
rm -rf /Applications/user.app && cp -R "$APP" /Applications/user.app
xattr -cr /Applications/user.app && codesign -s - --force --deep /Applications/user.app
open -a /Applications/user.app

# 5) DMG（release/ 在仓库根目录，不是工作区根目录）
mkdir -p release
rm -rf /tmp/dj && mkdir -p /tmp/dj && ditto "$APP" /tmp/dj/user.app
ln -s /Applications /tmp/dj/Applications
hdiutil create -volname "user <ver>" -srcfolder /tmp/dj -ov -format UDZO -fs HFS+ \
  "release/user_<ver>_A<NN>_x64.dmg"
# 验证：挂载后 PlistBuddy 读版本 + codesign -v --deep --strict

```

**注意**：`tauri build` 会自己跑 `npm run build`（含 tsc），所以第 1 步可以省，但单独跑能更快定位错误。

---

## 七、UI 自动化（macOS）

`osascript` 的 `System Events` 可用，但**点击必须用 `click at`，不能用 CGEvent**（TCC 会静默丢弃）。

```bash
# 读窗口几何
osascript -e 'tell application "System Events" to tell process "multi-agent-account-manager" to get {position, size} of window 1'

# 点左栏导航（AXPress 最可靠）
osascript <<'EOF'
tell application "System Events"
  tell process "multi-agent-account-manager"
    set frontmost to true
    delay 0.5
    set sa to UI element 1 of UI element 1 of window 1
    set g1 to UI element 1 of UI element 1 of sa
    set rail to UI element 1 of g1
    set nav to UI element 3 of rail
    repeat with e in (every UI element of nav)
      if (name of e) contains "插件" then
        perform action "AXPress" of e
        exit repeat
      end if
    end repeat
  end tell
end tell
EOF

# 截图（需要 caffeinate，否则锁屏时失败）
caffeinate -u -t 1 && screencapture -x /tmp/shot.png
```

左栏 5 个导航按钮固定在 `UI element 3 of rail` 下，顺序：消息 / 通讯录 / 代理池 / 笔记本 / 插件。

---

## 八、已知坑

| 坑 | 说明 |
|---|---|
| **CSP 禁直连本地 HTTP** | `connect-src ipc: http://ipc.localhost`，前端 `fetch` 本地会失败，必须走 Rust |
| **Tauri v2 ACL 三处登记** | 新命令必须同时改 `build.rs` 的 `APP_COMMANDS`、`capabilities/manager.json`、`lib.rs` 的 `generate_handler!`，漏一处运行时报 `Command not allowed by ACL` |
| **capability 用 kebab-case** | `allow-list-dsh-connect-plugins`（权限名 kebab，命令名 snake） |
| **CSS 变量不能互指** | `--border: var(--wx-border)` + `--wx-border: var(--border)` 会成环，整树边框失效 |
| **插件市场字段有 null** | `stars`/`downloads`/`npm`/`version` 可为 null，`install` 是整条命令字符串（不是对象），必须用 `Option<T>` |
| **`::-webkit-scrollbar` 慎用** | 全局改会影响所有滚动容器 |
| **原生子 webview 会盖住 HTML** | 账号 webview 在 manager 之上，HTML 只能画在空隙里 |
| **`--wx-stage-header-pl` 是行内变量** | 由 JS 设置，不要用 `!important` 覆盖 |

---

## 九、上游参考

| 仓库 | 位置 | 用途 |
|---|---|---|
| `ldjx7/multi-agent-account-manager` | `../ldjx-upstream`（已克隆，v0.7.0） | 我们的 fork 源，有 CUA / MCP bridge / 群聊升级 |
| `flyhero/antumi` | `../antumi`（已克隆，落后 45 提交） | 视觉层参考，`styles.css` 换肤灵感 |
| `Uki1206/muse-desk` | 未克隆 | MuseDesk v1.5.4，分屏/标签/剧场参考 |

分析报告：
- `design/ldjx-upstream-analysis.md`（218 行）
- `design/antumi-upstream-analysis.md`（213 行）
- MuseDesk 报告在 `/Users/pxu7xs/.local/share/TeleAgent/TeleAgent的工作空间/叠号-vs-MuseDesk-源码分析报告.html`

---

## 十、工作方式约定

1. **先读本文件**，再读对应任务的交接单，不要翻聊天历史
2. 一次只做一个任务，做完跑第六节的验收
3. 不确定的地方**去源码 grep**，不要猜
4. 改动只碰交接单里列出的文件
5. 每次交付必须改版本号 + 显示名 + 包名（可辨版本）
