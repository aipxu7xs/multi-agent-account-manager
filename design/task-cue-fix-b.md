# Cue 修复 B：清掉改名残留的 relay + 让协议注册可自愈

## 背景（已确认，不要重新推导）

软件从「叠号」改名为「user」之后，`cuedev://` 协议留下了两个注册者：

```
lsregister -dump:
  claim id: Cue Auth Callback → bundle: user  (0xf9c)   rank Default
  claim id: Cue Auth Callback → bundle: 叠号  (0xa24)   rank Default
```

磁盘上两个 relay app 并存：

```
~/Library/Application Support/com.ldjx.accountmanager/cue-relay/user.app
~/Library/Application Support/com.ldjx.accountmanager/cue-relay/叠号.app   ← 改名前的残留
```

已核实：两者 AppleScript 逐字相同、`CFBundleIdentifier` 相同，都从 `cue-relay/`
读同一个 `cue-callback-port`，所以**当前不会造成回调投递失败**。
但这是定时炸弹：任何一次脚本逻辑变更、端口逻辑变更，只要 LaunchServices 选中了旧的那个，
就会出现「回调静默丢失」，而且极难查。

另一个问题：`platform.rs` 的 `ensure_cue_callback_scheme_registered` 开头

```rust
if relay_app.exists() && plist_path.exists()
   && read(marker_path) == Some(RELAY_MARKER) { return Ok(()); }
```

marker 命中就直接返回，**永远不再执行 `lsregister -R -f`**。
所以 app 换路径 / 改名 / LaunchServices 数据库重建之后，注册状态永远修不回来。
改名 `叠号 → user` 正好踩中这一点。

## 本次要做的两件事

### 1. 清理改名残留

- 在 `platform.rs` 现有的 legacy relay 列表里（`3005` 行附近，目前只有
  `DiehaoRelay.app`、`CueLoginRelay.app`）补上 `"叠号.app"`
- 清理顺序要求：**先 `lsregister -u <路径>` 注销，再删目录**，
  不能直接 `remove_dir_all`（那样 LaunchServices 里会留下指向不存在路径的注册项）
- 清理失败不能影响主流程（`let _ = ...`，不要 `?` 传播）

### 2. 让注册可自愈

marker 短路要改成「marker 命中也要校验注册是否真的有效」：

- 方案：把当前 `RELAY_MARKER` 升一个版本号（比如 `v4` → `v5`），
  让已有安装在下一次启动时强制重建一次并重新 `lsregister -R -f`
- 同时在 marker 命中的分支里，增加一次**轻量校验**：确认
  - relay 的 `Info.plist` 里 `CFBundleURLTypes` 仍声明 `cuedev`
  - `lsregister` 里能查到该路径
  校验不过就重建 + 重新注册

如果「查询 lsregister 是否已注册」实现成本高（要解析 `-dump` 全文，很慢），
**允许退化成简单策略**：marker 版本号升级触发一次强制重建，
之后每次启动的无条件 `lsregister -R -f` 只对一个小 app 做，成本可接受。
选哪个方案请在报告里说明理由。

## 边界

- 只允许改 `src-tauri/src/platform.rs`
- **不要改 `session_manager.rs`**（另一个任务正在改它，会冲突）
- **不要改 `src/main.ts` / `src/antumi.css`**（第三个任务在改）
- 不要新增 Tauri 命令
- 不要 git commit / push / build
- 不要动 `open_isolated_browser`（与本任务无关）

## 验证（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
source ~/.nvm/nvm.sh && nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
```

基线：`cargo test` 当前 **128 passed**。不许变少。

如果 `platform.rs` 里有可测的纯函数（路径拼接、legacy 列表匹配、marker 版本比较），
请补单元测试。

## 报告格式（严格照抄）

```
## 改了哪些文件
（每行：路径 — 改了什么）
## 方案选择
（注册自愈用了哪个方案 + 为什么）
## 验证结果
cargo check: <通过/失败 + 关键输出>
cargo test: <通过/失败 + N passed>
## 未完成 / 风险
（没有就写「无」）
```
