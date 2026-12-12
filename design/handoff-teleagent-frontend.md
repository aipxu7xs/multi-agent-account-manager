# 交接单：叠号 · 前端（插件页收尾 + 本地 CLI agent 预设）

> 交付对象：接手的 agent（teleagent 会话）。
> 本单是**自足**的：不需要知道项目历史，按单子做完即可验收。

---

## 1. 你接手的是什么

仓库：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager`
产品：**叠号**，Tauri 2 的 macOS 桌面端（Rust 后端 + 单个 WKWebView 前端）。
现状：左栏已有一页「插件」，能读本机 DeepSeek Harness 的 profile 插件清单、能装/卸；还差四件收尾工作，全部在前端。

**你的产出 = 只改前端三个文件，让这一页达到可交付状态。**

---

## 2. 环境与硬约束

- Node 用 nvm 的 v26.15.0；每条命令前面加 `NODE_ENV=development`
- **不要跑 `tauri build` / `cargo build`**：这台机器一次构建 12 分钟，且由另一个人独占；你只做静态检查
- **不要 `git commit` / `git push`**
- 后端命令已经写好（见 §3），你按契约调用即可，**不要改 Rust**

### 文件白名单（只能改这三个）

```
src/main.ts
src/antumi.css
src/types.ts
```

### 黑名单（碰了就算失败）

```
src-tauri/**          后端由别人负责
scripts/dsh-bridge/** 另一个 agent 正在写，目录可能随时变动
design/**             文档区，不要改，只读参考
dist/**               构建产物
```

---

## 3. 冻结接口契约（后端已实现或正在实现，签名不变）

```ts
// 3.1 插件清单
invoke<DshPluginsStatus>("dsh_plugins_status")

// 3.2 执行插件动作（args[0] 只能是 add / remove / allow-version / list / why / install / update）
invoke<string>("dsh_plugin_run", { profile: string, args: string[] })
//   profile: "web" | "desktop"
//   成功 → 返回 dsh 原始输出文本；失败 → reject，message 就是 dsh 的报错文本

// 3.3 探测本机可用的 agent CLI
invoke<LocalCliProbe[]>("probe_local_cli_agents")
//   LocalCliProbe: { name: string; path: string | null; version: string | null }
//   name 取值：codex | gemini | claude | dsh | aider | opencode
//   命令未实现时会 reject，前端必须 catch 后提示「探测不可用」，不能崩

// 3.4 隐藏/显示原生子 webview（切页时用，已有）
invoke<void>("set_desktop_stage_hidden", { hidden: boolean })
```

类型现状：`DshPluginDep` / `DshProfileSummary` / `DshRuntimeInfo` / `DshPluginsStatus` 已在 `src/types.ts` 末尾定义好，直接用。`LocalCliProbe` **需要你新增**到 `src/types.ts`。

---

## 4. 具体任务（四项，按序做）

### T1 插件页支持 profile 切换

现在页面固定操作 `web` profile。加一个 `web / desktop` 切换：

- 切换控件放在舞台右侧面板顶部（`renderDesktopPluginsStage` 的 header 区域），用现有的 `.wx-mode-seg` + `.wx-mode-opt` 样式即可
- 切到 `desktop` 时，标题旁提示「只读清单，不建议在此安装」，并禁用所有安装/卸载/同步按钮（reason: desktop 是 Electron 主程序在用的 profile，乱动会导致它起不来）
- 切换后：已装清单、desktop 独有、可同步计数、运行时卡片**四块一起跟着变**
- 记住选择：模块级 `let dshPluginProfile: "web" | "desktop" = "web";`，不要写 localStorage

锚点：`renderDesktopPluginsTab()` @ `main.ts:3689`、`renderDesktopPluginsStage()` @ `main.ts:3746 附近`、`dshPendingSyncNames()` @ `main.ts:3633`（这个函数目前硬编码读 web/desktop 两侧，改成按参数取）。

### T2 失败行加「允许该版本」一键

当 `dsh_plugin_run` 的 reject 文本里出现 `allow-version` 且带形如 `dsh-better-sidebar@0.33.0` 的串时：

1. 用正则从报错里解析出 `<pkg>@<ver>`（报错样例见 §7.3）
2. 在该次失败的日志行下面渲染一个按钮「允许 dsh-better-sidebar@0.33.0 并重试」
3. 点击执行：
   ```ts
   ["allow-version", `${pkg}@${ver}`, "--dsh-version", runtime.version, "--accept-risk"]
   ```
   成功后自动重试一次原始安装动作（同 profile、同包名）

注意：`runtime.version` 来自 `dshPluginsStatus.runtime.version`，为 `null` 时不渲染该按钮。

### T3「全部同步」跳过不兼容，不整批失败

现在是 `["add", ...所有包名]` 一把梭，一个被引擎网关拒绝就整批失败。

改成逐个 `["add", name]`：
- 每个包单独 try/catch
- 成功 → 日志记 `+ name`
- 失败 → 日志记 `! name：<报错首行>`，继续下一个
- 全部跑完刷新一次清单

### T4 本地 CLI agent 预设补全 + 探测回填

当前 `EXTERNAL_AGENT_PRESETS`（`main.ts:1152`）只有 5 条。补到 ≥9 条，字段保持七项
（`label / kind / name / baseUrl / model / command / args`）：

| label | kind | command | args |
|---|---|---|---|
| Claude Code | local_cli | `claude` | `-p --output-format text {prompt}` |
| Codex CLI | local_cli | `codex` | `exec {prompt}` |
| Codex CLI (JSON) | local_cli | `codex` | `exec --json {prompt}` |
| Gemini CLI | local_cli | `gemini` | `-p {prompt}` |
| DSH headless | local_cli | `dsh` | `headless {prompt}` |
| Aider | local_cli | `aider` | `--message {prompt}` |
| OpenCode | local_cli | `opencode` | `run {prompt}` |

已有的 OpenAI / DeepSeek / Ollama（`openai_api`）三条保留不动。

另外在「添加外部 agent」表单里加一个「探测本机」按钮：
- 点击 → `invoke("probe_local_cli_agents")`
- 有结果的项渲染成一行：`name` + 版本号 + `path`，`path` 非空才可点
- 点一下把该项的 `path`（或 `name`）回填到表单的 command 输入框
- 失败 → 表单里显示一行灰字「探测不可用（后端未实现或未装该 CLI）」，页面不能报错

---

## 5. 视觉规范（Antumi，强制）

只用这些令牌，不要写死颜色：

```
--bg --surface --border --fill --fill-2
--text --text-muted --text-faint
--accent(#c2542d) --accent-text --accent-bg --focus
--r-xs(4) --r-sm(6) --r-base(8) --r-lg(12)
```

- 禁止微信绿 `#07c160`、禁止新加投影（除 `0 1px 2px rgba(11,20,26,.06)`）
- 按钮高度 22–34px，圆角 `--r-sm`/`--r-base`
- 文案走 `t()` / `tHtml()`，不要硬编码中文到 HTML 里

现有样式段在 `src/antumi.css:953` 起（`/* ---------- 9. DSH 插件页 ---------- */`），新样式往后追加即可。

---

## 6. 自检（唯一的验收命令）

```bash
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use v26.15.0
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager
NODE_ENV=development npx tsc --noEmit
```

要求：**零 error**。warning 不管。

---

## 7. 已知坑（不看完会返工）

### 7.1 CSP 禁直连本地 HTTP

`tauri.conf.json` 的 CSP 是 `connect-src ipc: http://ipc.localhost`，**前端 `fetch("http://127.0.0.1:...")` 会被拦**。所有本地服务调用必须走 Rust `invoke`，不要自己 fetch。

### 7.2 原生子 webview 会盖住舞台

叠号的账号页是 Rust 创建的原生子 webview，画在 HTML 上面。切到「插件」页必须调
`invoke("set_desktop_stage_hidden", { hidden: true })`，切走要 `hidden: false`。
现有实现在 `syncDesktopStageVisibility()`（`main.ts:3677`），新增切页逻辑要复用，不要另起一套。

### 7.3 引擎网关的拒绝是正常行为

真实报错长这样，**不要当 bug 修**，按 T2 处理即可：

```
dsh: installation rejected: Plugin dsh-better-sidebar@0.33.0 is incompatible with dsh 0.2.1-rc.4:
requirements {"engines.dsh":">=0.2.2-rc.3 <0.3.0"}.
...
dsh: to accept the risk, run: dsh plugin --profile web allow-version dsh-better-sidebar@0.33.0
     --dsh-version 0.2.1-rc.4 --accept-risk
```

### 7.4 CSS 自定义属性不能互相指

`antumi.css` 里**不要**写 `--border: var(--wx-border)` 配 `--wx-border: var(--border)`，会形成循环 →
整棵子树的边框全部失效（这个坑刚修完）。要映射就写成单向，且不要覆盖 `:root` 已有的同名令牌。

### 7.5 提权命令要三处登记

如果你（不推荐）要加新的后端命令，必须同时改 `src-tauri/build.rs` 的 `APP_COMMANDS`、
`src-tauri/capabilities/manager.json` 的 `permissions`、`src-tauri/src/lib.rs` 的 `generate_handler!`，
漏一处运行时就报 `Command xxx not allowed by ACL`。**本单不需要你加命令。**

---

## 8. 完成定义（DoD）

一条条对，缺一不算完成：

- [ ] `tsc --noEmit` 零 error
- [ ] 插件页可在 web / desktop 间切换，desktop 侧所有写操作被禁用且有提示
- [ ] 报错里带 `allow-version` 时出现「允许并重试」按钮，点击后自动重试一次
- [ ] 「全部同步」逐包执行，单包失败不影响其余
- [ ] 预设 ≥9 条，七字段齐全，参数与 §4 T4 表一致
- [ ] 「探测本机」按钮：有结果可回填，无结果/后端未实现时不崩
- [ ] 只改了 `src/main.ts`、`src/antumi.css`、`src/types.ts`
- [ ] 没有新增 npm 依赖，没有跑构建，没有 commit

### 交付格式（在你的最后一条回复里）

```
CHANGED: src/main.ts src/antumi.css src/types.ts
T1 profile 切换: <一句话结论>
T2 allow-version: <一句话结论>
T3 同步逐包: <一句话结论>
T4 预设+探测: <一句话结论>
TSC: 0 error
```

---

## 9. 不属于你的部分（别碰）

| 谁 | 负责什么 |
|---|---|
| 后端 | `dsh_plugins_status` / `dsh_plugin_run` / `probe_local_cli_agents` / `set_desktop_stage_hidden` 的实现与 ACL 登记 |
| 另一个 agent | `scripts/dsh-bridge/**`（把 DSH 能力做成 MCP/HTTP 桥，给别的软件用） |
| 集成方 | 构建、签名、部署 `/Applications/叠号.app`、出 DMG、实机验收 |
