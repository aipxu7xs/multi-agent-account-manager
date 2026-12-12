# 任务：窗口失焦时暂停无限循环动画（省电/省 GPU）

## 背景

叠号有很多「无限循环」的动画（旋转 loading、进度条、更新脉冲等），
在窗口失焦但可见时（比如切到别的窗口、副屏），它们仍在持续绘制，
一直让 GPU 合成器保持唤醒。

上游 antumi 用 `[data-resting]` 属性统一暂停这些循环，实现很轻。

## 上游实现（完整，直接照抄逻辑）

参考文件：
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/antumi/packages/desktop/src/renderer/src/background-rest.ts

核心逻辑（60 行，我已读过）：
```ts
function apply(): void {
  const resting = document.hidden || (!document.hasFocus() && pageFocused === null)
  if (resting) document.documentElement.dataset.resting = ''
  else delete document.documentElement.dataset.resting
}
export function startBackgroundRest(): void {
  apply()
  window.addEventListener('focus', () => { pageFocused = null; apply() })
  window.addEventListener('blur', apply)
  document.addEventListener('visibilitychange', apply)
}
```

上游 CSS 用法（`styles.css:12029` 附近）：
```css
:root[data-resting] :is(...选择器...) { animation-play-state: paused; }
```

## 我们的现状（已 grep 确认）

`src/styles.css` 有 6 个 `@keyframes`，其中 5 个是 `infinite` 无限循环：

| keyframes | 使用位置（行号） |
|---|---|
| `maam-spin` | 633, 1640 |
| `maam-progress` | 1695, 2202 |
| `icon-spin` | 381 |
| `maam-update-pulse` | 2085 |
| `group-sync-spin` | 4760 |
| `maam-fade-in`（一次性，不用管） | — |

`src/antumi.css` 里没有 keyframes。

## 要做的

### A. 新建 src/background-rest.ts

内容照上游，但要简化（我们没有 pageFocused 那套内嵌浏览器概念）：

```ts
// 移植自 antumi (flyhero/antumi) background-rest.ts
// 窗口失焦但可见时暂停无限循环动画，减少 GPU 合成器唤醒。
// 只暂停循环动画；进入/退出的一次性动画不受影响（避免回来时看到半截状态）。

function apply(): void {
  const resting = document.hidden || !document.hasFocus();
  if (resting) document.documentElement.dataset.resting = "";
  else delete document.documentElement.dataset.resting;
}

export function startBackgroundRest(): void {
  apply();
  window.addEventListener("focus", apply);
  window.addEventListener("blur", apply);
  document.addEventListener("visibilitychange", apply);
}
```

### B. 在 src/main.ts 里启动它

找到 `main.ts` 的启动位置（`grep -n "function bootstrap\|^start\|void start" src/main.ts`），
在合适处调用 `startBackgroundRest()`。加 import。

### C. 在 src/styles.css 末尾追加暂停规则

```css
/* 移植自 antumi：窗口失焦时暂停无限循环动画 */
:root[data-resting] :is(
  .maam-spinner,
  .wx-rail-util-btn .icon-spinning,
  ...
) { animation-play-state: paused; }
```

**关键**：选择器不能靠猜。你要做的：
1. 去看 5 个 keyframes 各自**用在哪个 class 上**（读 633/1640/381/2085/4760 行附近的规则块，取选择器）
2. 把这些选择器列进 `:is(...)`
3. 如果某个动画用的是伪元素（`::after` / `::before`），要写成 `选择器::after`

### D. 加一个设置开关？**先不加**

上游有设置项控制。我们这轮**不加设置**，直接默认开启 —— 因为它没有副作用
（暂停的只是循环动画，不改变任何功能）。如果用户抱怨，下一轮再加开关。

## 硬性约束

- 只能新建/修改：`src/background-rest.ts`（新建）、`src/main.ts`（加 import + 调用）、`src/styles.css`（追加 CSS）
- 不要动 `src-tauri/**`、`scripts/**`、`design/**`、`src/antumi.css`
- 不要执行 tauri build、cargo build
- 不要 git commit
- 零新增依赖

## 自检

```bash
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use v26.15.0
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager
NODE_ENV=development npx tsc --noEmit
```
要求 0 error。

## 完成后回

CHANGED: <文件列表>
A background-rest.ts: <多少行>
B main.ts 启动点: <在哪一行调用>
C CSS 选择器: <列进 :is() 的实际选择器清单，必须是从源码读出来的，不是猜的>
   - maam-spin 用在：
   - maam-progress 用在：
   - icon-spin 用在：
   - maam-update-pulse 用在：
   - group-sync-spin 用在：
TSC: 0 error
