# 自检循环发现记录

## 测量方法（踩过的坑）

- **`ps -o time` 是累计 CPU 时间**，测「一次操作的耗时」必须用「操作窗口的差值 − 同时长空闲基线」，
  否则会把启动预热、内存轮询、额度同步算进去（我因此两次报错数字）。
- **App 启动后要静置 ≥60 秒**再测，否则后台活动淹没信号。
- **`caffeinate` 必须和截图在同一次 shell 调用里**，后台 `&` 的进程会随 shell 退出被杀；
  显示器一睡，`screencapture` 会返回**旧帧**（连续两次截图 sha256 相同就是证据）。

## 基线（0.9.23/0.9.24）

- `render()` 耗时：7~11 ms，DOM 157~300 节点，一次点击只触发 1 次 render
- 完整一次视图切换：20~28 ms
- 主界面 WebContent 内存：444 MB → 354 MB（修复内联附件后），56 分钟无增长
- 运行日志 panic / ERROR：0

## 待修（已确认，原因未定位）

### 1. Cmd/Ctrl+K 打不开命令面板

- 命令面板代码确认在产物里（`cmd-palette-input` / `cmd-palette-card` 命中）
- 全局 `keydown` 监听已在模块顶层注册（capture 阶段）
- 键盘事件确实能进入页面（在搜索框输入 `abc` 成功）
- 多次尝试（焦点在页面 / 焦点在输入框 / 先按 Esc）均无反应
- 未排除：`openCommandPalette()` 里 `modal.kind !== "none"` 的前置拦截是否被卡住；
  或 `System Events keystroke ... using command down` 的 metaKey 没能送达 WKWebView
- 下一步：给 `openCommandPalette` 加一条可见的调试输出（或临时去掉 modal 判断），二分定位

### 2. 命令面板的 Esc / Enter 语义未验证

依赖 #1 先修好。

## 已修

- 插件名被省略号截断且无 title（多个同前缀无法区分）→ 补 `title`（0.9.24）
- 标题栏 ⌘K 芯片压住表头操作按钮 → 芯片移除，提示挪进面板底部（0.9.20）
- 快照携带 90 MB 聊天记录 + 42 MB 内联图片 → 剥离超大内联附件（0.9.18）
