# 上游 v0.7.0 合并计划（含预演实测数据）

> 预演日期：2026-12-12。预演方式：`git worktree add --detach /tmp/mtest HEAD` →
> 在临时 worktree 里 `git merge --no-commit --no-ff upstream/main` → 统计 → `--abort` → 删除 worktree。
> **真实工作区全程未被修改。** 预演时工作区在 `9def61d`（v0.9.9）。

## 一、差距

```
upstream/main = cd2d411  chore(release): v0.7.0 — built-in brain, local & remote computer use,
                         MCP bridge, group chat & proxy pool upgrades
git rev-list --left-right --count upstream/main...HEAD  →  1  5
```

我们领先 5 个 commit，落后 1 个。上游那一版就是官网宣传的全部内容：

| 文件 | 行数 | 内容 |
|---|---|---|
| `src-tauri/src/desktop_tools.rs` | +2109 | 电脑操控（新增文件） |
| `src-tauri/src/mcp_bridge.rs` | +930 | 双向 MCP 桥（新增文件） |
| `src-tauri/src/session_manager.rs` | +4487 | 主体 |
| `src/main.ts` | +3568 | 前端主体 |
| `src-tauri/src/group_transport.rs` | +781 | 群聊传输 |
| `src-tauri/src/protocol_dot.rs` | +434 | Dot 协议 |
| `src-tauri/src/storage.rs` | +356 | 存储 |
| `src-tauri/src/singbox_sidecar.rs` | +212 | 代理 |
| `src-tauri/src/protocol_muse.rs` | +186 | Muse 协议 |
| `src-tauri/src/self_hosted_sync.rs` | +130 | 自建同步 |
| `src/locales/en.ts` | +120 | 英文本地化 |
| `src/types.ts` | +100 | 类型 |
| 其余（含 12 个新 permission toml、sync-server） | — | — |

合计 **45 files changed, 15184 insertions(+), 1606 deletions(-)**

## 二、预演结果：22 个冲突块 / 8 个文件

| 文件 | 冲突块 | 说明 |
|---|---|---|
| `src/main.ts` | 10 | 唯一需要认真过的 |
| `src-tauri/src/singbox_sidecar.rs` | 6 | 两边的探测/关键词逻辑都改过 |
| `package.json` | 1 | 依赖 + scripts |
| `src-tauri/capabilities/manager.json` | 1 | 权限列表（两边都是追加，保留并集即可） |
| `src-tauri/src/lib.rs` | 1 | `generate_handler!` 命令注册（保留并集） |
| `src-tauri/src/platform.rs` | 1 | **改名区域**，见下节 |
| `src-tauri/tauri.conf.json` | 1 | **版本号 + productName** |
| `src/styles.css` | 1 | 我们几乎没动这个文件 |

**自动合并干净、0 冲突的重要文件**（这是好消息）：

```
src-tauri/src/session_manager.rs     ← 上游在里面加了 4487 行，仍然干净
src-tauri/src/group_transport.rs
src-tauri/src/protocol_dot.rs
src-tauri/src/protocol_muse.rs
src-tauri/src/storage.rs
src-tauri/src/self_hosted_sync.rs
src-tauri/src/browser_bridge.rs
src-tauri/src/protocol_client.rs
src-tauri/Cargo.toml / Cargo.lock / build.rs
src/locales/en.ts / src/types.ts
sync-server/ 与 sync-server-cf/
```

## 三、合并时必须守住的改名

这个仓库已经把产品从「叠号」改名为「user」（`37cf68e`，62 处）。上游代码里仍然是「叠号」，
所以合并会在这几处把我们改回去，**必须逐个人工确认**：

1. **`src-tauri/src/platform.rs`** —— Cue relay 的 legacy 列表与 `CFBundleName` / `CFBundleDisplayName`。
   我们这边是 `"user"`，上游是 `"叠号"`。冲突块正好在这里。
2. **`src-tauri/tauri.conf.json`** —— `productName` 必须是 `user`，`identifier` 必须是
   `com.ldjx.accountmanager`（`user` 这个 identifier 会和别的东西撞，别改）。
3. 合并后再全仓搜一次 `叠号`，确认只剩下 `design/` 里的历史文档和 legacy 清理列表（后者是**故意保留**的）。

验证命令：

```bash
grep -rn "叠号" --exclude-dir=node_modules --exclude-dir=target --exclude-dir=.git \
  --include=*.rs --include=*.ts --include=*.json . | grep -v "^./design/"
```

预期只剩 `platform.rs` 里刻意保留的 legacy 清理项（`"叠号.app"`）。

## 四、合并顺序建议

**不要现在合。** 当前工作区还有未提交的改动（T3 / T4 / 桥 / Cue 修复），
`src/main.ts` 上有 T4 的命令面板代码，这时合会把 10 个冲突块和 T4 的新代码搅在一起。

推荐顺序：

1. 收尾并验证当前这批（T3 内存显示、T4 命令面板、Cue 修复 A/B）
2. 提交，出一个版本（版本号按惯例递增，同时改 `CFBundleShortVersionString` /
   `CFBundleVersion` / `CFBundleDisplayName` / 包文件名）
3. **单独一个分支**做上游合并，不直接合到 main
4. 合完跑全量验证（见下）
5. 确认无回归再合回 main

## 五、合并后的验证清单

```bash
export PATH="$HOME/.cargo/bin:$PATH"
source ~/.nvm/nvm.sh && nvm use v26.15.0

# 1) 编译与单测
(cd src-tauri && cargo check --target x86_64-apple-darwin --release)
(cd src-tauri && cargo test --target x86_64-apple-darwin --release --lib)   # 基线：128 passed
NODE_ENV=development npx tsc --noEmit                                       # 基线：0 错误
node scripts/dsh-bridge/test.mjs                                            # 基线：20 passed

# 2) 改名没有被回退
grep -rn "叠号" --include=*.rs --include=*.ts --include=*.json . | grep -v "^./design/"

# 3) 新命令全部三处登记（上游新增了 12 个 permission）
#    build.rs APP_COMMANDS / capabilities/manager.json / lib.rs generate_handler!
for c in desktop_ui_tree stop_desktop_control upsert_mcp_server test_mcp_server \
         get_local_mcp_status update_local_mcp_server update_computer_use_settings; do
  printf "%-32s build.rs=%s cap=%s handler=%s\n" "$c" \
    "$(grep -c "\"$c\"" src-tauri/build.rs)" \
    "$(grep -c "allow-$(echo $c | tr '_' '-')" src-tauri/capabilities/manager.json)" \
    "$(grep -c "$c" src-tauri/src/lib.rs)"
done
```

## 六、风险点

- **`main.ts` 的 10 个冲突块**：T4 刚加了命令面板（捕获阶段 Cmd/Ctrl+K 监听、
  `document.body` 挂载 DOM、`selectDesktopTab` 抽函数），上游也大改了 `main.ts`（+3568）。
  这两处如果都动了事件绑定或渲染入口，冲突会变成语义冲突而不是文本冲突，
  必须照着两边意图重写，不能简单 `--ours` / `--theirs`。
- **电脑操控是新增的攻击面**：`desktop_tools.rs` 会执行 shell、写文件。
  上游有「分级审批 + Cmd/Ctrl+Shift+Esc 急停」配套，合并后**必须一并验证**急停有效，
  不能只编过就算完。
- **`singbox_sidecar.rs` 6 个冲突块**：我们为了 `run_singbox_test_batch`（12 并发、
  双探针 gstatic/cloudflare、5s 超时、bypass 失败重试、`meta`/`verge`/`flclash` 关键词、
  `198.18.` Fake-IP）改过它，上游也改了它（`+212`）。这块是代理池的核心，
  冲突处理完必须重跑 `parse_clash_yaml_supports_all_major_protocols` 等既有测试。
- **版本号已经分叉**：官网标 v0.7.0，我们应用内 0.9.9。合并后要么把我们的号继续往上加
  （1.0.0 之类），要么在文档里说清楚两套语义。别让用户拿到包之后分不清装的是哪一套。

## 七、副产品：从上游能顺便拿到的

`sync-server-cf/tests/sync-hub.test.mjs`（+73）、`sync-server/tests/integration_test.rs`（+86）
是两个新的集成测试文件，自动合并不冲突 —— 白捡的测试覆盖。
