# T3 账号级内存显示

## 参考

MuseDesk 账号卡片显示实测内存：`BigFatFish 155 MB` / `Clawwww 217 MB`，
底部汇总「休眠后台账号 372 MB」。

我们目前只有固定估算，不是实测。

## 要做的

### 1. Rust 侧：取每个 webview 的 RSS

macOS 上 WKWebView 的内容进程是独立的 `com.apple.WebKit.WebContent` 进程，
**需要把进程映射回账号**。

可行方案（按可靠性排序）：

**方案 A：WKWebView 的 PID**
Tauri 的 `webview` 没有直接暴露内容进程 PID。但可以用 `objc2` 调 `WKWebView` 的私有 API —— 风险高。

**方案 B：按内存增量归因**
记录每个 webview 创建前的系统内存，创建后再测，差值近似归属。
不精确，但可解释。

**方案 C：进程树 + 启发式**
`ps` 列出所有 `WebContent` 进程，按启动时间排序，和 warm_pool 里 webview 的创建顺序对应。
**最简单，误差可控**。

建议先做 C，UI 上标注「估算」。

### 2. 命令

```rust
#[tauri::command]
pub fn webview_memory_usage() -> Vec<WebviewMemory>  // { label, rss_bytes }

#[derive(Serialize)]
pub struct WebviewMemory {
  pub label: String,      // webview label，前端映射到账号
  pub rss_bytes: u64,
}
```

实现：调 `ps -Ao pid,rss,comm | grep WebContent`，按创建顺序配对。

### 3. 前端

账号列表每行右侧显示 `217 MB`（`--text-faint`，11px）。
底部显示「其他后台 X MB」。

每 30 秒刷新一次（`setInterval`），页面不可见时暂停。

## 验收

- [ ] 每个活跃账号显示内存数字
- [ ] 数字随账号使用变化（切换后观察）
- [ ] 不影响性能（刷新间隔 ≥ 30s）
- [ ] 明确标注是估算值

## 可改文件

`src-tauri/src/session_manager.rs`（新命令）、`src/main.ts`、`src/antumi.css`
