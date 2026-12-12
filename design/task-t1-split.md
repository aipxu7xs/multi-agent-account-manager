# T1 分屏：验证与打磨

## 现状（已完成的部分）

后端已实现，**未实测**：

- `session_manager.rs`：`InnerState.desktop_split: Option<(AccountKey, AccountKey, f64)>`
- `apply_desktop_layout_locked` 里有分屏分支：两个 webview 并排，中间 8px 空隙
- 命令 `set_desktop_split(secondary, ratio)`，已三处注册
- 前端：舞台头部有分屏按钮（`#desktop-split-toggle-btn`），弹出菜单选右屏账号
- 状态：`splitSecondaryKey` / `splitRatio` / `splitMenuOpen`

## 要做的

### 1. 实测确认分屏真的能用

```bash
# 部署后打开应用，点舞台头部的分屏按钮，选另一个账号
# 截图确认两个 webview 并排
```

**如果没生效**，检查顺序：
1. 两个账号是否都已在温池（`locked.warm_pool` 有对应 entry）
2. `apply_desktop_layout_locked` 的分屏分支是否被提前 `return` 挡住
3. 前端 `invoke("set_desktop_split", ...)` 是否成功（看 console）

### 2. 加分屏比例拖动

现在是固定 0.5。要做：
- 在 8px 空隙位置叠一个 HTML 分隔条（`position: absolute`，宽度 8px，`cursor: col-resize`）
- 拖动时把新比例写回 `splitRatio`，并 `invoke("set_desktop_split")` 实时更新
- 限制 0.25–0.75

**难点**：HTML 分隔条会被两个 webview 盖住。解决办法：
- 把空隙从 8px 加宽到 10px，分隔条画在空隙正中
- 或者用 Rust 侧判断鼠标位置（成本高，不推荐）

### 3. 分屏时隐藏单视图的干扰

- 分屏时，抽屉（drawer）应该自动关掉
- 分屏时，切换左屏账号应该保持分屏（右屏不变）

## 验收

- [ ] 两个账号并排显示，各自可独立操作
- [ ] 比例可拖，范围 25%–75%
- [ ] 退出分屏恢复正常单视图
- [ ] `cargo check` 0 error，`tsc` 0 error，`cargo test` ≥ 125 passed

## 可改文件

`src-tauri/src/session_manager.rs`、`src/main.ts`、`src/antumi.css`
