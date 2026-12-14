# 设计令牌层（`src/theme/tokens.css`）

UI 重构第一步的地基。目标不是"变好看"，而是**让设计能承载**：先有一个唯一真值源，后面的改动才不会被 12,239 行 `styles.css` 里的 667 个色值稀释掉。

## 现状与接入方式

```
src/theme/tokens.css      ← 唯一真值源，只增不改
src/styles.css:1          ← @import "./theme/tokens.css"
src/antumi.css            ← Antumi 语义变量 + 覆盖层（--wx-* 桥接）
```

接入点在 `styles.css` 的 `@import`，所以令牌先求值、`styles.css` 与 `antumi.css` 后覆盖。**本轮只定义新名字，不覆盖任何现有令牌**，因此对现有观感零影响。

## 令牌清单

| 组 | 令牌 | 说明 |
|---|---|---|
| 字号 | `--fs-meta` `--fs-caption` `--fs-sub` `--fs-body` `--fs-row` `--fs-title` `--fs-display` | 7 档，锚定 antumi 已在用的实际值：10.5 / 11 / 11.5 / 13 / 13.5 / 15 / 18 |
| 字重 | `--fw-regular` `--fw-medium` `--fw-semi` | 层级靠字重+留白，不靠继续缩小字号 |
| 行高 | `--lh-tight` `--lh-plain` `--lh-body` | 1.3 / 1.45 / 1.5 |
| 间距 | `--sp-1` … `--sp-9` | 2 / 4 / 6 / 8 / 10 / 12 / 16 / 20 / 24 |
| 圆角 | `--r-xl` `--r-pill` | `--r-xs/sm/base/lg` 仍归 antumi，不重复声明 |
| 尺寸 | `--sz-avatar-sm/md/lg` `--sz-icon-btn` `--sz-row-min` | 32 / 36 / 38 / 28 / 52 |
| 动效 | `--dur-fast/base/slow` `--ease-out` `--ease-in-out` | 120 / 180 / 260ms |
| 层级 | `--z-drawer` `--z-modal` `--z-toast` | 20 / 40 / 60 |

## 三条硬规则

1. **新代码只引用令牌**，不再写字面量色值、字号、间距、圆角。
2. **只增不改**。已有令牌改名是破坏性变更，单独一轮做，不夹在功能提交里。
3. **不许新增第 4 个覆盖层 CSS 文件**。`ui-refactor.css`（424 行、98 个 `!important`、零 import）就是这条规则的反面教材，它至今还躺在仓库里。

## 关于 `@layer`

`tokens.css` 顶部声明了层序 `tokens → legacy → theme → components → utilities`，但**目前没有规则被包进任何层**，所以它对现有级联完全无影响。

这是有意的：CSS 里**未分层的样式永远赢过分层样式**。如果现在先把新规则放进 `components` 层，它们会全部输给未分层的 `styles.css`，结果是新样式要靠堆选择器权重才能生效——比现在更糟。

层序真正启用的前置条件：

- 同一次提交里同时包裹 `styles.css`（→ `legacy`）与 `antumi.css`（→ `theme`）；
- 那一步必须先处理 `!important`：在层里，`!important` 的优先级顺序是**反向**的。`styles.css` 有 4 处、`antumi.css` 有 18 处，包裹前要逐条确认归属。

所以"钉死层序"是下一次提交的事，不是这次。

## 待搬迁（不在本轮）

`styles.css` 里有 8 个只被使用、从未定义的变量，缺兜底时整条声明失效（边框/背景直接不存在）：

```
--border-subtle  --bg-panel   --bg-surface  --text-primary
--text-secondary --accent-soft --hover-bg   --surface-alt
```

它们目前在 `antumi.css` 的「UI REFACTOR v2」段里被桥接到 Antumi 语义变量。把这段搬进 `tokens.css` 属于修改现有覆盖层，要和那次提交一起做，本轮不动。

## 怎么验证

```bash
npx tsc --noEmit                                   # 基线：0

npm run gallery                                     # 靶场，肉眼看
node scripts/gallery/shot.mjs \
  --url "http://localhost:1421/gallery.html?theme=light&stage=web" \
  --out .gallery-shots/after-web-light.png --width 1440 --height 900
```

改样式前后各截一组同名视图，比对 PNG 哈希：**哈希相同 = 零视觉改动**，是本轮唯一可接受的验收标准。等真的开始换视觉，就改成"只有预期区域变化"。

- 靶场：`design/gallery-harness.md`
- 完整只读审计（行数、分层、分叉、硬编码统计）：`design/UI-AUDIT.md`
