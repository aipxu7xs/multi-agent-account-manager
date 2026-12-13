# 修复存储膨胀：聊天媒体落盘，JSON 只存引用

## 问题

`~/Library/Application Support/com.ldjx.accountmanager/accounts.json` 已经涨到 **351 MB**，
其中 `cueDirectChats` 独占 351 MB，而只有 3 条会话记录。

原因是消息里 `media[].url` 存的是**内联 base64 data URI**（实测单条消息 42 MB、6 张图各约 7 MB），
随账号存储一起写进 JSON，无限累积。

后果：

- 主进程内存 454 MB（解析 351 MB JSON 常驻）
- **每次状态变化都要 `save_store_atomic` 写 351 MB 到磁盘** —— 这是用户感知「不流畅」的隐藏原因
- 文件持续增长（一个月从 90 MB → 351 MB）

## 已经有的机制（不要另造）

- `app_data_dir/media_cache/` 目录已存在
- `GroupMediaAttachment.local_path` 字段已存在，存的是 media_cache 里的**文件名**
- `load_cached_media(cache_file)` 命令能按文件名读回 base64 给前端
- `validate_media_cache_filename` 负责文件名校验

## 要做的事

### 1. 持久化时把内联媒体导到磁盘（Rust）

在 `save_store_atomic` 之前（或写入时），遍历 `cue_direct_chats[].messages[].media[]` 以及
`archived_topics[].messages[].media[]`：

对每个 `media` 项：
- 若 `url` 以 `data:` 开头且长度 > **64 KB**：
  - 解出字节
  - 计算内容哈希（sha256 前 16 字节即可），扩展名按 mime（png/jpeg/webp/gif/其他用 bin）
  - 写入 `media_cache/<hash>.<ext>`（**内容相同则复用，不重复写**）
  - 设 `local_path = <hash>.<ext>`，`size_bytes = 字节数`
  - **把 `url` 置空**
- 若 `url` 已经是普通 http(s) 链接：**保持原样**，不动

写文件失败时保留原 `url`（宁可文件大，也不丢数据），并记一条日志。

### 2. 一次性迁移旧数据（Rust）

启动加载 `accounts.json` 后，如果检测到存在「`url` 是 data: 且超过阈值」的媒体项，
就地做同样转换，然后**立即保存一次**，让文件瘦下来。

迁移要幂等：已经是 `local_path` 引用的不再处理。

迁移过程要有日志：迁移了多少条、释放了多少字节。

### 3. 前端懒加载（能显示回来）

当前 `0.9.18` 起，快照里 > 256 KB 的 `url` 会被清空，所以大图**本来就不显示**。
这次要让它显示回来：

- 渲染消息媒体时，如果 `url` 为空但 `local_path` 有值：
  - 先用占位（文件名 + 尺寸）
  - 调用 `invoke("load_cached_media", { cacheFile: local_path })` 拿回 base64
  - 拿到后把该 `<img>` 的 `src` 设为 `data:<mime>;base64,...`
- **要缓存已加载的结果**（同一个 local_path 不要重复 invoke）
- 滚动到可视区域再加载（`IntersectionObserver`），不要一次性读所有图片

### 4. 快照逻辑调整

`trim_media_for_snapshot` 现在的行为是「>256KB 就清空 url」。改造后：
- 若已有 `local_path`：清空 `url` 但**保留 `local_path`**（前端据此懒加载）
- 若没有 `local_path` 且 url 是超大 data URI：仍清空（避免回退到 351 MB 的老问题）

## 边界

- 允许改：`src-tauri/src/session_manager.rs`、`src-tauri/src/storage.rs`、
  `src/main.ts`、`src/antumi.css`（如需）、`src/locales/en.ts`
- **不要改** `load_cached_media` 的签名与鉴权逻辑
- **不要**引入新依赖（哈希用已有的 sha2 或 std 实现，先查 Cargo.toml）
- 不要 git commit / push / build

## 验收（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
source ~/.nvm/nvm.sh && nvm use v26.15.0
cd src-tauri && cargo check --target x86_64-apple-darwin --release
cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib
NODE_ENV=development npx tsc --noEmit
```

基线：`cargo test` **157 passed**，tsc **0 错误**。

必须补的单测：

1. 小 data URI（< 64 KB）不被迁移，保持原样
2. 大 data URI 被迁移后 `url` 为空、`local_path` 有值、文件存在于 media_cache
3. 相同内容迁移两次只产生一个文件（幂等）
4. 迁移后消息条数、文本内容、媒体数量不变
5. http(s) 链接不被改动

## 报告格式

```
## 改了哪些文件
## 迁移策略（阈值、命名、幂等、失败兜底）
## 前端懒加载实现
## 验证结果（cargo check / cargo test N passed / tsc）
## 未完成 / 风险
```
