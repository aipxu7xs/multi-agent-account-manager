# 任务：分析 antumi 上游 45 个新提交，找出我们能吸收的东西

## 只分析，不改代码

这是一次**只读分析任务**。禁止修改任何文件，禁止 git 操作，只输出报告。

## 两个仓库

**antumi 上游（要分析的）**
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/antumi
- 本地 HEAD: 090cad7 (2026-12-11)
- 已 fetch 的 origin/main: 6d7b5ed (2026-12-12)
- **落后 45 个提交**

**我们的产品（分析结果要落到这里）**
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager
产品名「叠号」，Tauri 2 macOS 应用。
- Rust 后端：src-tauri/src/（五适配器协议栈 Muse/Hark/Cue/小豆/Dot）
- 前端：src/main.ts（单文件 87 万字符）+ src/antumi.css（视觉层）
- 我们已经做的：DSH 插件管理页、bridge 服务、dsh web 生命周期、CLI agent 预设

## 要做什么

分析 `git log 090cad7..origin/main` 这 45 个提交，找出：

### A. 我们完全没有的功能（值得加）

对每个新功能判断：
1. 它是干什么的
2. 我们的产品里有对应能力吗（去 src/ 和 src-tauri/ 里查证，别猜）
3. 如果有缺口，加进来要动哪些文件、大概多少工作量

重点关注这几个我已知的：
- `af57973` feat: add Doubao CLI as an ACP agent —— 豆包 CLI 接成 ACP agent
- `973730a` feat: add SenseTime Raccoon as an ACP agent —— 商汤浣熊
- `298aa96` feat: hand Codex the skills a conversation is given —— 给 Codex 传技能
- `cb96b75` feat: add and pair a computer over SSH from the Android app
- `1fef579` feat: let users pause background animations —— 暂停背景动画
- `c95d453` feat: mark the model and speed pickers with icons
- `c1a851e` feat: add permission icon to chat composer

### B. 同功能但上游做得更好的（值得抄）

对每个，给出：
- 上游怎么做的（贴关键代码片段，带文件路径和行号）
- 我们现在怎么做的
- 差距在哪
- 要不要抄，抄过来改哪里

重点看这几个 fix（都是实际问题）：
- `11c6539` fix(desktop): keep pasted web addresses editable in chat composer
  —— 粘贴的网址在输入框里保持可编辑。**我们的输入框也出过类似问题**
- `423566a` fix(core): keep core alive when the database is briefly locked
- `de79e8f` fix(daemon): fall back to a UTF-8 locale in POSIX PTYs
- `9625865` fix(core): show which Raccoon call a permission request holds up
- `c3c47f5` fix(core): tell a signed-out Doubao user to run doubao login

### C. 视觉层影响评估

我们有一份 src/antumi.css（约 1500 行）是照 antumi 的设计语言写的。
跑 `git diff 090cad7..origin/main -- packages/desktop/src/renderer/src/styles.css` 看上游视觉层改了什么。
判断：我们的 antumi.css 会不会因为上游改版而失效？哪些变量/类名变了？

### D. 明确不需要的

列出那些纯粹是 antumi 自己的东西（Electron 壳、plugin-sdk、mobile 端、harmony 等），
说明为什么我们不跟。

## 输出格式

写到 /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/design/antumi-upstream-analysis.md

结构：
```
# antumi 上游 45 提交分析（090cad7..6d7b5ed）

## 结论摘要
（三句话：最值得吸收的 3 件事）

## A. 我们没有的功能
（每项：功能名 / 上游 commit / 用途 / 我们的现状 / 落地代价 / 优先级 P0-P2）

## B. 上游做得更好的
（每项：问题 / 上游做法+代码 / 我们的做法 / 差距 / 抄的成本）

## C. 视觉层影响
（会不会失效 / 需要改哪些）

## D. 不跟的
（列出来 + 理由）

## 建议的落地顺序
（按性价比排序，标明哪些能立刻做、哪些要单独一轮）
```

## 硬性约束

- **只写 design/antumi-upstream-analysis.md 这一个文件**
- 不修改任何现有文件
- 不执行 git checkout / pull / merge
- 不执行 tauri build / cargo build / npm install
- 不 git commit
- 判断「我们有没有」时必须去源码里 grep 查证，不能凭印象

## 完成后回

CREATED: design/antumi-upstream-analysis.md
行数: <N>
最值得吸收的 3 件事: <列出>
P0 项数量: <N>
