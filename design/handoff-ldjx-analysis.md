# 任务：分析上游仓 ldjx7 v0.7.0，找出我们缺的功能

## 只分析，不改代码

**纯只读分析任务。只写一份报告文件，禁止修改任何现有文件，禁止 git 操作。**

## 两个仓库

**上游原仓（要分析的）**
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/ldjx-upstream
- HEAD: cd2d411 (2026-12-10) chore(release): v0.7.0
- 版本: 0.7.0
- 来源: https://github.com/ldjx7/multi-agent-account-manager

**我们的产品（对比基准）**
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager
- 产品名「叠号」
- 基线 commit: 5de8e24 (2026-12-11)
- 当前版本: 0.9.4（基线之后我们做了大量未提交改动）

## 我们在基线上做了什么（供你判断"我们有没有"）

- Antumi 视觉层：src/antumi.css（约 1500 行，重定义 --wx-* 与遗留 CSS 变量）
- DSH 插件管理页：src-tauri/src/dsh_plugins.rs + src/main.ts 的 renderDesktopPluginsTab
- DSH 桥接服务：scripts/dsh-bridge/（HTTP REST + MCP over stdio，零依赖 Node）
- dsh web 生命周期：src-tauri/src/dsh_web.rs（起进程、抓 token、stop/status）
- 本地 CLI agent：src/main.ts 的 EXTERNAL_AGENT_PRESETS（9 条）+ probe_local_cli_agents
- 一堆修复：GUI PATH 补全、bundles 漏读、CSS 变量循环引用

## 要做什么

### A. 上游 v0.7.0 相对 v0.6.2 新增了什么

  cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/ldjx-upstream
  git log --oneline 9869545..cd2d411
  git diff --stat 9869545..cd2d411

v0.7.0 的 release message 说：
  built-in brain, local & remote computer use, MCP bridge, group chat & proxy pool upgrades

逐个查清：
1. **built-in brain**（内置大脑）：是什么、代码在哪、怎么用
2. **local & remote computer use**：与 CUA 有关吗、怎么实现的
3. **MCP bridge**：是什么 —— **重点，可能与我们 scripts/dsh-bridge 重叠**
4. **group chat & proxy pool upgrades**：具体升级了什么

### B. 我们缺的功能

对 A 每一项，去我们仓库 grep 查证（不要猜）：
- 我们有对应能力吗
- 没有的话，落地要动哪些文件、大概工作量、优先级 P0/P1/P2

### C. MCP bridge 对比（重点）

上游的 MCP bridge 和我们的 scripts/dsh-bridge 是不是同一个东西？
- 上游做法：读代码，说明它的入口、协议、工具集
- 我们的做法：读 scripts/dsh-bridge/bridge.mjs + mcp.mjs + dsh.mjs
- 各自优劣、是否互补、要不要合并

### D. 我们领先的地方

反过来列：我们做了什么上游没有的（附证据路径）

## 输出

写到 /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/design/ldjx-upstream-analysis.md

结构：
```
# 上游 ldjx7 v0.7.0 分析

## 结论摘要（三句话）

## A. 上游 v0.7.0 新增
（逐项：功能 / 代码位置 / 用途 / 是否值得跟）

## B. 我们缺的
（逐项：功能 / 现状+证据 / 落地代价 / 优先级）

## C. MCP bridge 对比
（上游 vs 我们，优劣，是否合并）

## D. 我们领先的

## 建议
（合并上游 / 只吸收某些点 / 保持独立）
```

## 硬性约束

- 只写 design/ldjx-upstream-analysis.md 一个文件
- 不改任何现有文件
- 不执行 git pull / merge / checkout / commit
- 不执行 tauri build / cargo build / npm install
- 判断「我们有没有」必须 grep 查证

## 完成后回

CREATED: design/ldjx-upstream-analysis.md
行数: <N>
上游 v0.7.0 最重要的 3 个新功能: <列出>
MCP bridge 是否重叠: <结论>
建议: <一句话>
