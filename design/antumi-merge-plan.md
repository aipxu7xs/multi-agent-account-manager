# Antumi 功能并入叠号 · 路线图（草案）

来源：flyhero/antumi v0.23.1（README + `packages/desktop/src/renderer/src/agent-*.ts` 模块族）。
原则：并入的是能力与交互范式，实现按叠号现有架构（Tauri 2 + 单 WebView 温池）重写，不搬 Electron 代码。

## P0（与叠号核心直接重叠，收益最大）

| Antumi 能力 | 叠号对应 | 落点 |
|---|---|---|
| 多账号额度换号（额度耗尽自动切下一个账号） | 叠号本就是多适配器账号池 | `types.ts` 账号对象加 `quota` 字段；消息发送失败/限额返回时按适配器轮转，沿用现有 `wx-chat-row` 换行提示 |
| 代理池分组（agent-groups） | 现有「代理池」rail 页 | 把平铺代理列表升级为分组树 + 组级启停 |
| 账号状态巡视（agent-calls / account-checkin） | 额度 pill 已显示百分比 | 后台定时 check-in（复用 account-checkin.test.ts 的判定口径），主动刷新额度而非仅手动 |

## P1（新能力，架构上顺路）

| Antumi 能力 | 说明 | 落点 |
|---|---|---|
| 常驻智能体（resident agent） | 账号从「被动应答」升级为「常驻可对话」，有独立会话与身份 | 每账号一个持久会话线程；现有 chat 界面直接复用，列表加常驻标记 |
| 定时巡视（scheduled patrol） | 定时器驱动账号轮询任务，产出报告 | 一个 Rust 侧（或 TS setInterval）调度器 + 巡视结果以代理消息样式插入会话 |
| 任务看板（task board） | 跨账号任务状态总览 | rail 新增「任务」页；Antumi 的 status 色语义（pending/running/done/abandoned）已进 v3 色板 |

## P2（外围，看需求再排）

| Antumi 能力 | 说明 |
|---|---|
| 群答疑（群聊场景问答） | 多账号同群协同，需要群聊协议适配，五个适配器差异大，后置 |
| 社区库 community.json | Antumi 有社区配置分发；叠号已有同名字段，可做预设账号模板库 |

## 不并入

- Electron 桌面壳、plugin-sdk、daemon、harmony/mobile 端 —— 与 Tauri 2/macOS 单端定位冲突。
- Antumi 的协议层 —— 叠号已有自己的五适配器协议栈。

## 视觉基线（已实施）

v3 皮肤 `src/ui-refactor.css` 已按 Antumi DESIGN.md 落地：
近灰阶两表面（bg #f8f8f8/#000、surface #ffffff/#0d0d0d）、单一 terracotta 强调 #c2542d/#e0754c、
边框分栏不堆阴影、代理消息无气泡、用户消息 --fill 圆角 8、4px 刻度、`:focus-visible` 焦点环。
任务状态色 --status-pending/running/done/abandoned 已纳入令牌，供 P1 任务看板直接使用。
