# 任务：补完代理池剩余三处（P0）

## 背景

上一轮已移植：TUN 网卡识别（meta/verge/flclash）、macOS 198.18 Fake-IP、
should_fallback 超时分支。**已验收，120 单测全绿。**

本任务补剩下三处。上游代码在：
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/ldjx-upstream

我们要改的：
/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager

## 三处缺口（行号已核实）

### 1. DoH DNS 切换

文件：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri/src/singbox_sidecar.rs`

当前（第 1193 行附近）：
```rust
("direct_dns", "223.5.5.5")
```

上游改成：
```rust
("direct_dns", "https://223.5.5.5/dns-query")
```

**要求**：照上游改，但**保留一个常量**方便回退：
```rust
// 移植自上游 ldjx7 v0.7.0 (cd2d411)
const DIRECT_DNS_SERVER: &str = "https://223.5.5.5/dns-query";
```
并在注释里写明：若某些网络 DoH 443 被拦导致解析失败，可回退到 "223.5.5.5"。

### 2. 全场景 DNS 块

同一文件，第 1493 行和第 1561 行，都是：
```rust
} else if cfg!(mobile) || enable_ipv6 || !ipv4_route {
```

上游改成：**所有场景都写 DNS 块**（不再是条件分支）。

去上游对应位置（`grep -n "build_dns_block" ldjx-upstream/src-tauri/src/singbox_sidecar.rs`）
看它实际怎么写的，照抄。改完这两处后，原本 else 分支里该做的事要保留。

**注意**：这是两处独立的 match/if 分支，都要改，不要只改一处。

### 3. 批量测速（最大的一块）

上游有 `run_singbox_test_batch`（`ldjx-upstream/src-tauri/src/singbox_sidecar.rs:2123` 起，
约 140 行），我们完全没有。

上游做的事：
- 并发信号量 12
- 每节点两个探针：`gstatic.com/generate_204` 主 + `cp.cloudflare.com/generate_204` 备
- 5 秒超时
- 通过 sing-box 的 clash API `/proxies/out_{idx}/delay?url=...&timeout=5000` 测
- 返回 `Vec<(node_id, label, Result<(delay_ms, suffix), err>)>`

它还配套一个入口（约 2255 行）：
```rust
run_singbox_test_batch(app, &bin, &active, bypass_iface.as_deref(), enable_ipv6).await?;
// 失败时用 None 重试：
run_singbox_test_batch(app, &bin, &active, None, enable_ipv6).await
```

**要求**：
1. 先读上游完整实现（2123 到函数结束，以及 2255 附近的调用点）
2. 移植到我们仓库，函数名和签名保持一致
3. 找到我们现有的单探针测速入口（`grep -n "singbox_test\|test_proxy_pool\|probe_generate_204" src-tauri/src/singbox_sidecar.rs`），
   用批量版替换
4. 调用方（可能在 `lib.rs` 的 `test_proxy_pool` 命令里）也要同步改

**如果发现上游依赖了我们没有的辅助函数**（如 `allocate_free_ports`、`build_singbox_test_config`、
`spawn_singbox_process`、`wait_port_ready`、`runtime_dir`），
先去我们仓库 grep 确认有没有：
- 有 → 直接用
- 没有 → 一并移植，或在报告里说明「依赖缺失，需先补 XXX」

## 硬性约束

- 只能改：`src-tauri/src/singbox_sidecar.rs`、`src-tauri/src/lib.rs`（若调用方要改）
- 不要动 `src/main.ts`、`src/types.ts`、`src/antumi.css`、`scripts/**`、`design/**`
- 不要执行 tauri build、cargo build --release
- 不要 git commit
- 不新增 Cargo 依赖

## 自检（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri
cargo check --target x86_64-apple-darwin --release
cargo test --target x86_64-apple-darwin --release --lib
```

要求：
- cargo check 0 error
- **全量单测 120 项必须全过**（当前基线是 120 passed，不能变少）

## 完成后回

CHANGED: <文件列表>
1 DoH: <改成什么，常量名是什么>
2 全场景 DNS: <两处都改了吗，怎么改的>
3 批量测速: <移植了多少行，签名是什么，调用方改在哪>
依赖缺失: <如果有，列出名字>
cargo check: <结果>
单测: <X passed / Y failed，必须 >= 120>
