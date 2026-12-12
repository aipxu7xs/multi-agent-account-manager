# T2 剧场：双账号自动接力

## 参考

MuseDesk 的「双 Muse 互动剧场」，截图特征：

```
模式：正反辩论 | 互杠点评 | 故事接龙 | 自由闲聊
配置：[免写入长期记忆] [开启旁路]
输入：[狮子老虎谁更厉害]  [左屏开场] [传给右屏] [传给左屏]  [3轮] [自动接力]
```

跨账号消息带来源标记：`【来自 Clawwww】：...`

## 我们已有的基础

- 群聊已经能做多账号协同（`group_orchestrator.rs` / `group_transport.rs`）
- 分屏（T1）完成后，两个账号可以同屏
- 每个账号的 webview 可以 `executeJavaScript` 注入文本并触发发送

## 要做的

### 1. 数据模型

```rust
// storage.rs
pub struct TheaterSession {
  pub id: String,
  pub left_key: AccountKey,
  pub right_key: AccountKey,
  pub mode: TheaterMode,      // debate | roast | story | chat
  pub topic: String,
  pub rounds: u8,             // 1-9
  pub auto_relay: bool,
  pub avoid_memory_write: bool,
  pub current_side: TheaterSide,  // left | right
  pub completed_rounds: u8,
  pub created_at_ms: u64,
}
```

### 2. 接力执行器

参考 `session_manager.rs` 里已有的 A2A 接力（`31503–31662` 行附近），
复用它的「抓取最后一条回复 → 注入到另一侧 → 等待稳定」流程。

关键差异：
- A2A 是群聊内部，这里是两个独立账号的 webview
- 需要跨 webview 注入（用 `wv.eval()`）

### 3. 前端

在分屏模式下，舞台顶部出现剧场栏：
- 模式选择（4 个胶囊按钮）
- 主题输入框 + 「左屏开场」按钮
- 轮数 + 自动接力开关
- 当前轮次显示

## 验收

- [ ] 选模式、输主题、点「左屏开场」，左屏发出消息
- [ ] 点「传给右屏」，右屏收到并回复
- [ ] 自动接力能跑完 N 轮后停下
- [ ] 消息带 `【来自 X】` 标记

## 风险

**DOM 依赖**：注入文本需要知道各平台的输入框选择器。
每个适配器（`site_adapters.rs`）已有 `composerSelectors` / `sendButtonSelectors`，直接复用。
