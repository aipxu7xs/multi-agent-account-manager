# antumi 上游 45 提交分析（090cad7..6d7b5ed）

> 分析范围：`git log 090cad7..origin/main`（共 45 个提交：38 个功能/修复/构建提交 + 7 个 merge 提交）。  
> 目标产品：「叠号」（Tauri 2 macOS 应用，`multi-agent-account-manager`）。  
> 本报告为只读源码查证结果，未修改任何现有代码或执行任何 git 写操作。

## 结论摘要

1. **最值得立刻吸收的是 `de79e8f3` 的 POSIX UTF-8 locale 兜底**：macOS GUI 应用继承 `launchd` 环境，通常缺失 `LANG`/`LC_CTYPE`；我们目前 `src-tauri/src/group_transport.rs` 和 `src-tauri/src/dsh_web.rs` 拉起子进程时只补了 `PATH`，没有补 `LANG=en_US.UTF-8`，补几行就能避免本地 CLI agent 处理中文时退化为 ASCII。
2. **视觉层 `src/antumi.css`（1501 行）完全不受影响**：上游本次 45 个提交对 `packages/desktop/src/renderer/src/styles.css` 仅新增 9 行、0 删除、0 变量/类名重命名，且这 4 个新增类名在我们的 CSS 中均无引用，无需迁移。
3. **其余功能项多为 ACP/Codex/Android 专属能力，对「叠号」属于低优先级增量**：真正值得排进后续小迭代的是「暂停后台动画（`1fef5796`）」以及「输入栏模型/权限/速度图标（`c95d4533`、`c1a851e7`）」；豆包/小浣熊 ACP、Codex 技能/速度档、Android SSH 配对均涉及我们目前不存在的协议栈或端侧能力，建议暂不强行移植。

---

## A. 我们没有的功能

> 以下结论均已通过 `grep` 查证 `src/` 与 `src-tauri/src/` 源码。

### 1. 豆包 CLI 作为 ACP Agent
- **上游 commit**：`af579733`（另附后续修复 `c3c47f5c`、`be7d9261`）
- **用途**：将 `@bytedance/doubao-cli`（`doubao acp serve`）接入为 ACP agent，支持 `_permissions` 权限模式映射、会话级模型与推理强度选择。
- **我们的现状**：**没有 ACP 协议栈**，但**已有豆包原生协议适配器** `src-tauri/src/protocol_xiaodou.rs`（`XIAODOU_WEB_ORIGIN = https://www.doubao.com`，支持扫码/短信/Cookie 登录），且 `src/main.ts:1185-1260` 的 `local_cli` 预设中不含 `doubao`。源码中 grep `acp` 无结果。
- **落地代价**：若仅加一个非 ACP 的 `local_cli` 预设，改动极小（仅 `src/main.ts` 预设列表 + `src-tauri/src/dsh_web.rs:50` 的 `CLI_CANDIDATES`）；若要像上游一样完整接入 ACP 协议（会话流、权限审批、模型探测），需在 Rust 端新建 ACP JSON-RPC 驱动，工作量较大。
- **优先级**：**P2**（我们已有小豆原生协议通道，短期收益有限；可先关注 `be7d9261` 揭示的「豆包 CLI 传 MCP 容易启动失败」的坑）。

### 2. 商汤小浣熊（Raccoon / `box-agent`）作为 ACP Agent
- **上游 commit**：`973730a3`（另附后续修复 `9625865b`、`57b40dd0`、`819ace99`、`0bd5c35e`）
- **用途**：将商汤小浣熊桌面端内置的 `box-agent` 接入为 ACP agent，并通过 `RaccoonBridge` 过滤 `action_hint` 代码块、关联权限请求与工具调用。
- **我们的现状**：**完全没有**。在 `src/` 与 `src-tauri/src/` 中 grep `raccoon|box-agent|xiaohuanxiong|小浣熊` 均无匹配。
- **落地代价**：需新增 ACP 协议层及 `RaccoonBridge` 等价逻辑（含安装路径探测与权限映射），涉及多个 Rust 模块与前端配置项，属中大型功能。
- **优先级**：**P2**（除非明确有商汤小浣熊用户需求）。

### 3. 给 Codex 传技能（`skills/extraRoots/set`）及提示不支持技能库
- **上游 commit**：`298aa96b`、`6df66657`
- **用途**：通过 Codex `app-server`（0.136+）的 `skills/extraRoots/set` 将对话专属技能目录挂入进程内存（不写 `CODEX_HOME`）；对于不支持技能库的 agent，UI 明确提示而不是静默失效。
- **我们的现状**：**完全没有**。在 `src/` 与 `src-tauri/src/` 中 grep `extraRoots|skills/extra` 无匹配。我们目前的 `local_cli` 预设通过 `codex exec {prompt}` 一次性调用（`src/main.ts:1204-1220`），不维护 `app-server` 长连接，也没有按对话分发技能包的机制。
- **落地代价**：依赖 `codex app-server` 协议栈，无法只改预设实现；需先引入会话级 Codex 适配器及技能库 UI。
- **优先级**：**P2**。

### 4. Codex 速度档（`serviceTier`）选择
- **上游 commit**：`de323952`（会话）、`ae6a3cd1`（委派）、`a90c390d`（按当前账号缓存）、`a731121f`（手机端）
- **用途**：允许为 Codex 对话/委派单独选择 `Fast` / `Standard` 等速度档，无需修改全局 `config.toml`，并按当前登录账号缓存可用档位。
- **我们的现状**：**完全没有**。在 `src/` 与 `src-tauri/src/` 中 grep `serviceTier|service_tier|speed.?tier|速度档` 无匹配。
- **落地代价**：同样依赖 `codex app-server` 的 `model/list` 与 `turn/start` 协议及账号级目录缓存；当前 `codex exec` 模式无法直接使用。
- **优先级**：**P2**。

### 5. Android 端通过 SSH 添加并配对电脑
- **上游 commit**：`cb96b752`
- **用途**：Android App 使用 Keystore 加密保存 SSH 密钥/密码，支持单跳板机 `direct-tcpip` 隧道，通过远程 `~/.antumi/bin/antumi-phone` helper 拉起后端并完成配对。
- **我们的现状**：**完全没有**。grep `antumi-phone|ssh.*pair|Keystore` 无匹配。「叠号」定位为 Tauri 2 macOS 桌面应用（另有 `singbox_mobile.rs` 与 `sync_bundle.rs` 处理代理/同步，但不具备 antumi 的 Android SSH 配对体系）。
- **落地代价**：需 Android 原生 SSH 模块 + 远程 helper + 配对协议，工作量极大（上游单 commit 53 文件、+3909 行）。
- **优先级**：**P2（建议不跟，归入 D 节）**。

### 6. 暂停后台动画（省资源开关）
- **上游 commit**：`1fef5796`
- **用途**：默认在窗口失焦或隐藏时通过 `document.documentElement.dataset.resting = ''` 暂停循环动画以降低 GPU/CPU 消耗，并在通用设置中提供开关让用户立即切换并本地持久化。
- **我们的现状**：**部分已有但缺开关与动画暂停逻辑**。
  - `src/styles.css:2108` 已有 `@media (prefers-reduced-motion: reduce)`；
  - `src/main.ts:19561-19568` 已有 `visibilitychange` 监听（仅用于清理未读和检查更新）；
  - `src/styles.css` 中有 6 处 `@keyframes`（`maam-spin`、`maam-progress`、`maam-fade-in`、`icon-spin`、`maam-update-pulse`、`group-sync-spin`）；
  - **没有** `data-resting` 或暂停后台动画的用户开关。
- **落地代价**：**很小**。在 `src/main.ts` 的 `visibilitychange` + `focus`/`blur` 中切换 `document.documentElement.dataset.resting`，在 `src/antumi.css` 加一条 `[data-resting] ... { animation-play-state: paused; }`，设置页加一个本地偏好开关即可（约 30-50 行）。
- **优先级**：**P1**（成本极低，多账号常驻后台时对 macOS 续航友好）。

### 7. 输入栏模型、速度与权限选择器图标
- **上游 commit**：`c95d4533`（模型大脑/速度闪电图标）、`c1a851e7`（权限盾牌图标）
- **用途**：在聊天输入框底部选择器按钮文字前加线性图标，让「模型 / 速度 / 权限」并排时一眼可辨。
- **我们的现状**：**无对应组件与图标**。grep `chat-picker|permission.?icon|shield|speed.?picker|model.?picker` 在 `src/` 中无匹配。
- **落地代价**：**很小**。若后续在直连/群聊输入栏补充模型/模式切换按钮，直接复用 SVG 图标与 `inline-flex; align-items: center; gap: 5px` 布局即可。
- **优先级**：**P2**（锦上添花的视觉细节，可随 UI 迭代顺手做）。

### 8. Claude Code 自动压缩窗口设置（`CLAUDE_CODE_AUTO_COMPACT_WINDOW`）
- **上游 commit**：`312e7b9b`、`61cdc8af`
- **用途**：给 Claude Code 进程注入 `CLAUDE_CODE_AUTO_COMPACT_WINDOW` 环境变量，避免自定义/第三方模型被当成 1M 上下文而无限膨胀。
- **我们的现状**：**没有**。grep `AUTO_COMPACT|compact_window|auto.?compact` 无匹配。
- **落地代价**：**很小**。若未来在 `local_cli` 配置中支持自定义环境变量或 Claude Code 专属高级项，可按需加入。
- **优先级**：**P2**。

---

## B. 上游做得更好的（同功能/同类问题对比）

### 1. GUI 启动的 macOS/POSIX 子进程缺少 UTF-8 locale 兜底
- **问题**：GUI 启动的 macOS 应用继承 `launchd` 环境变量，通常**没有** `LANG` 和 `LC_CTYPE`，导致子进程（尤其是 zsh、readline、各类 CLI agent）退化到 C/ASCII 模式，中文输入/回显/退格出现乱码或异常。
- **上游做法**（`de79e8f3`，`packages/daemon/src/pty-session.ts` 第 7-26 行）：
  ```ts
  export function ptyLocaleEnv(
    inherited: NodeJS.ProcessEnv,
    env: Readonly<Record<string, string>>,
    unsetEnv?: readonly string[],
    platform: NodeJS.Platform = process.platform
  ): Record<string, string> {
    if (platform === 'win32') return {}
    if (unsetEnv?.includes('LANG') || Object.hasOwn(env, 'LANG')) return {}
    const merged = { ...inherited, ...env }
    if (merged.LC_ALL || merged.LC_CTYPE) return {}
    const lang = merged.LANG
    if (lang && lang !== 'C' && lang !== 'POSIX') return {}
    return { LANG: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
  }
  ```
- **我们的做法**：
  - `src-tauri/src/group_transport.rs:476-482`：`Command::new(&agent.command)` 后仅设置了 `cmd.env("PATH", path_val)`；
  - `src-tauri/src/dsh_web.rs:267-280`：`Command::new(&node)` 后仅设置了 `PATH` 和 `DSH_DESKTOP_NODE_EXECUTABLE`；
  - 在 `src-tauri/src/` 中 grep `en_US\.UTF-8|C\.UTF-8|LC_CTYPE|LC_ALL` **均无结果**。
- **差距**：从 Finder/Dock 启动「叠号.app」时，拉起的本地 CLI（`claude`、`codex`、`gemini`、`dsh` 等）及 `node` 进程可能处于无 UTF-8 locale 环境，处理中文时存在隐患。
- **要不要抄 & 改哪里**：**强烈建议抄（P0）**。在 `src-tauri/src/group_transport.rs` 和 `src-tauri/src/dsh_web.rs` 公共 env 构造处加一个 ~10 行的小函数：仅在非 Windows 且 `LC_ALL` / `LC_CTYPE` 为空、`LANG` 为空或为 `C`/`POSIX` 时，设置 `LANG = en_US.UTF-8`（Linux 下 `C.UTF-8`），保留用户显式配置。

### 2. 粘贴的网址在聊天输入框里保持可编辑
- **问题**：用户粘贴 URL 到聊天输入框后，若输入框把 URL 替换成不可编辑的原子芯片（atomic widget），就无法直接改路径参数或删掉末尾标点。
- **上游做法**（`11c65394`，`packages/desktop/src/renderer/src/components/ChatMentionField.tsx` 第 100-142 行）：
  删除了 `LinkWidget`、`typing` 状态和 `linkRanges()` 装饰器，只保留结构化引用的 `ReferenceWidget`：
  ```tsx
  // Atomic widgets keep structured references together as the surrounding text is edited.
  return Decoration.set(mentions.map((mention) =>
    Decoration.replace({ widget: new ReferenceWidget(mention, transaction.state.readOnly, (target) => handlers.current.open(target)) }).range(mention.start, mention.end)), true)
  ```
- **我们的做法**：经查证，`src/main.ts` 中**没有** `contenteditable`、CodeMirror、`LinkWidget` 或 `textLinks`；我们的两处输入框监听分别是：
  - `src/main.ts:13921-13927`（`groupInputEl`）：仅当 `ev.clipboardData?.files?.length > 0` 时 `preventDefault()` 并附加文件，纯文本/URL 走浏览器原生粘贴；
  - `src/main.ts:16491-16509`（`cueDirectInput`）：仅当剪贴板含文件且为 `hark`/`muse` 时 `preventDefault()`。
- **差距**：我们目前**不会**踩上游 CodeMirror `LinkWidget` 的坑。如果之前「叠号」输入框出现过粘贴 URL 异常，更可能是**某些网页/富文本复制带了 file/image 项**（触发了 `cd.files`/`cd.items` 的 `file` 分支），而非 URL chip 替换问题。
- **要不要抄 & 改哪里**：无需抄删除 `LinkWidget` 的代码，但建议：
  1. 记住上游这条设计原则：**输入框内 URL 保持纯文本，仅在已发送消息里渲染为可点击链接**；
  2. 顺手检查 `src/main.ts:13921` 和 `16491`：如果剪贴板同时包含 `text/plain` 和富文本伴随图片时，是否误吞了纯文本粘贴。

### 3. 数据库短暂加锁时不崩溃（排队重试 + 乐观读）
- **问题**：共享文件系统/多进程偶发 SQLite `SQLITE_BUSY` 时，未捕获的写异常会导致核心进程直接退出。
- **上游做法**（`423566aa`，`packages/core/src/conversation-store.ts` 第 361-415 行、515-550 行）：
  捕获 `isSqliteBusy(error)`，把补丁放进 `pendingChatOptions` / `pendingStageContexts` 内存队列，1 秒后 `unref()` 定时器重试；读取时合并队列中待写入值（乐观读）；监听器异常单独 `try/catch`，不拖垮后续补丁。
- **我们的做法**：经查证，`src-tauri/Cargo.toml` **没有** SQLite 依赖（无 `rusqlite`/`sqlx`），`src-tauri/src/storage.rs` 采用 **JSON 文件持久化**（`STORE_VERSION = 2`）。
- **差距**：无 SQLite 锁问题；但「写失败不直接崩、新值覆盖旧排队值、通知监听器加隔离」的防御思路在多并发写入 JSON 时依然有参考价值。
- **要不要抄 & 改哪里**：**不直接抄 SQLite 代码**；如需加固，仅在 `storage.rs` 保持原子写（临时文件 + rename）即可。

### 4. 小浣熊权限请求关联到正在执行的工具调用
- **问题**：`box-agent` 1.0.8 的 `session/request_permission` 只带作用域占位名（如 `perm-filesystem-user_home`）而不带具体文件路径，导致审批卡片无意义。
- **上游做法**（`9625865b`，`packages/core/src/agents/raccoon/raccoon-bridge.ts` 第 82、187-206 行）：
  在会话状态中维护按启动顺序排列的 `running: string[]`（遇到 `tool_call` 入队，遇到 `completed`/`failed` 出队），收到 `session/request_permission` 时改写为 `toolCall: { toolCallId: held }`（指向队尾正在等待的工具调用），避免覆盖卡片原始标题和参数。
- **我们的现状**：我们没有小浣熊/ACP 适配器。
- **要不要抄 & 改哪里**：**暂不抄**。留作日后如果接入 ACP 或处理类似「无上下文权限回调」时的标准技巧。

### 5. 豆包 CLI 未登录时提示明确命令（`doubao login`）
- **问题**：豆包 CLI 未登录时，可能返回 ACP `auth_required`，或在设备注册失败时直接退出并打印 `auth_unavailable:` 到 stderr。
- **上游做法**（`c3c47f5c`，`packages/core/src/agents/doubao/doubao-adapter.ts` 第 12-18 行 & `acp-driver.ts` 第 431-432 行）：
  ```ts
  signIn: { hint: '在终端运行 doubao login ', signedOut: /^auth_unavailable:/m },
  ```
  ```ts
  explainFailure(stderr: string): string | null {
    return this.dialect.signIn?.signedOut?.test(stderr) ? this.signedOut() : null
  }
  ```
- **我们的现状**：没有豆包 CLI 预设或 ACP 驱动（我们的小豆走原生 HTTP/Cookie 登录 `src-tauri/src/protocol_xiaodou.rs:334`）。
- **要不要抄 & 改哪里**：**暂不抄**。若将来在 `local_cli` 中添加 `doubao` 预设，可借用这条 stderr 识别规则给出可操作的中文错误提示。

### 6. 其他值得记一笔的小修复（防坑参考）
- `16159757`（环境检测容错）：单个 agent 的 `detect()` 抛错时记为 `probe-failed`，不拖垮全部 agent 的环境检测。值得对照检查 `src-tauri/src/dsh_web.rs` 的 `CLI_CANDIDATES` 扫描逻辑。
- `534ff791`（监听泄漏与 close 清理隔离）：解除订阅时务必调用 `onClose` 的 unsubscribe 回调，逐个 isolate close listener 的异常。
- `84c173ee`（失败原因透传）：不吞掉错误对象里的 `data` 详情（否则用户只看到裸 `"Internal error"`），并且子进程要带上目标账号自己的环境（如 `TRAE_HOME`）。
- `953c33a7`（探测与启动用同一路径）：不要探测时用绝对路径而拉起模型列表时用裸命令名 `codex`。

---

## C. 视觉层影响评估

对上游执行 `git diff 090cad7..origin/main -- packages/desktop/src/renderer/src/styles.css` 结果如下：

- **改动总量**：**仅 1 个文件，+9 行，-0 行**。
- **会不会导致 `src/antumi.css`（1501 行）失效？** **不会。**
  - 没有删除或修改任何 `:root` CSS 变量；
  - 没有重命名或删除任何现有类名；
  - 没有改动布局骨架、色彩、圆角或聊天行节奏。
- **新增的 4 组类名**（经 grep 确认在 `src/antumi.css`、`src/ui-refactor.css`、`src/styles.css` 中均无引用）：
  1. `.update-blockers .link-button`、`.update-blocker-closed`（更新阻塞会话列表）
  2. `.settings-number`、`.settings-number .input`（设置页右对齐数字输入框，如压缩窗口）
  3. `.chat-picker-button-icon-value`（输入框选择器按钮内「图标 + 文字」容器）
  4. `.agent-row > .settings-row-control`（Agent 行右侧控件flex间距）
- **需要改什么？**：**当前零必改项。** 若将来我们做输入框选择器图标或数字设置项，直接按上述 4 条极简样式对齐即可。

---

## D. 不跟的（antumi 专属 / 与「叠号」架构无关）

以下提交属于 antumi 自身架构或其它平台端，建议明确跳过：

| 类别 | 相关提交 | 不跟理由 |
|---|---|---|
| **Mobile / Harmony / Android 端** | `cb96b752`（Android SSH 配对）、`a731121f`（手机端速度档）、`6d7b5ed9`（mobile-v0.2.2） | 「叠号」是 Tauri 2 macOS 桌面应用，无对应的 Expo Android / Harmony 客户端与 `antumi-phone` helper 体系。 |
| **Electron 壳 & macOS 自动更新器** | `d4e5a981`、`2e673aca`、`27df3b0f`（更新前停 backend/会话） | antumi 是 Electron + 独立 Node core/daemon 双进程；我们是 Tauri 2 + 内嵌 Rust 后端，更新逻辑在 `src-tauri/src/updater.rs`。 |
| **antumi SQLite 数据库迁移校验** | `fa57a2da`（迁移后校验表结构 + release CI gate） | 我们使用 JSON 存储（`src-tauri/src/storage.rs`），不依赖 SQLite。 |
| **antumi 群聊/委派/PR 轮询细节** | `25f235ad`、`42aa5724`、`534ff791` | 依赖 antumi 特有的 Task/Team/PR Watch 数据模型。 |
| **antumi 发布与测试杂项** | `5bd3a196`、`32a068c3`、`37ffaf92`、`a88b017d`、`d5c31ad1`、`0bd5c35e` | 版本号发布、单测 mock、Claude 设置弹窗重构、注释文档。 |
| **Windows 专属修复** | `57b40dd0`、`819ace99`、`953c33a7` | 注册表卸载路径与 `%LOCALAPPDATA%` 探测，当前 macOS 主线无关。 |
| **Merge commits** | `752b6678`、`06c639f4`、`b865852f`、`42aa5724`、`6e3c121a`、`fb00863d`、`7b903cd6` | 纯合并节点。 |

---

## 建议的落地顺序

按「收益 / 成本」排序：

1. **【立刻做 · P0 · ~15 分钟】POSIX 子进程 UTF-8 locale 兜底（参考 `de79e8f3`）**
   - 改动：`src-tauri/src/group_transport.rs`（`Command::new(&agent.command)`）和 `src-tauri/src/dsh_web.rs`（`Command::new(&node)`）。
   - 目标：macOS GUI 启动缺失 `LANG`/`LC_CTYPE` 时默认补 `LANG=en_US.UTF-8`，避免本地 CLI agent 处理中文异常。
2. **【立刻做 · P1 · ~30 分钟】暂停后台动画开关（参考 `1fef5796`）**
   - 改动：`src/main.ts`（`visibilitychange` + `focus`/`blur` 维护 `data-resting` 与本地偏好）+ `src/antumi.css`（暂停 6 组 `@keyframes`）。
   - 目标：窗口在后台/失焦时减少无谓重绘与耗电。
3. **【顺手查 · P1 · ~15 分钟】排查粘贴剪贴板同时带文件与文本的边界**
   - 改动：核查 `src/main.ts:13921` 与 `src/main.ts:16491`。
   - 目标：确保复制富文本或带 URL 文本时不会被误判为纯文件粘贴而吞掉文本。
4. **【单独一轮 · P2】输入框选择器图标（`c95d4533`、`c1a851e7`）与 Claude 自动压缩窗口环境变量（`312e7b9b`）**
   - 目标：随下一轮输入栏/CLI 预设打磨一起做，不单独开大改动。
5. **【长期观望 · 不急做】ACP 协议栈（豆包 CLI / 商汤小浣熊）与 Codex `app-server`（技能分发 / 速度档）**
   - 只有当「叠号」决定引入长连接 ACP / `codex app-server` 适配器时，再集中吸收 `af579733`、`973730a3`、`9625865b`、`c3c47f5c`、`298aa96b`、`de323952` 的设计。
