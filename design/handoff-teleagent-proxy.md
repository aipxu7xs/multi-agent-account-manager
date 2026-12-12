# 任务：移植上游代理池 TUN/DoH 修复

## 背景

上游 ldjx7/multi-agent-account-manager v0.7.0 修了一批代理池问题，
我们（叠号 0.9.4）还没跟上。我已经**逐项核实过差异**，下面是确认的真缺口。

上游代码在：/Users/pxu7xs/Documents/deepseek-harness/default-workspace/ldjx-upstream
我们的在：/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager

## 已确认的三个缺口（我已对比过代码）

### 1. `is_virtual_tun_iface` 的 KEYWORDS 少了 3 个

文件：`src-tauri/src/singbox_sidecar.rs`

我们的（14 个关键词）：
```
wintun, clash, mihomo, sing-box, shadowrocket, wireguard, tailscale,
zerotier, vpn, nekoray, v2ray, tap-windows, virtual, loopback
```

上游（17 个，多了 3 个）：
```
... 同上 ..., meta, verge, flclash, virtual, loopback
```

**缺的**：`meta`、`verge`、`flclash`

后果：Clash Verge Rev / FlClash 的虚拟网卡识别不到，绕过 TUN 会失败。

### 2. macOS 路由前缀识别缺失

我们的 `singbox_sidecar.rs` 里**没有** `198.18.` Fake-IP 识别，也没有 `has_prefix_info` 逻辑。

上游在 `singbox_sidecar.rs` 约 1077 行和 1132 行有：
- `destination.starts_with("198.18.")` → 识别 Clash 的 Fake-IP 段
- `has_prefix_info` → 用 `netstat -rn` 输出的 `198.18/15` 这类前缀判断半接管状态

后果：Clash Verge 用 Fake-IP 模式时，叠号的 TUN 绕过判定错误。

### 3. `platform.rs` 的 `should_fallback` 少了超时分支

文件：`src-tauri/src/platform.rs`

我们的（第 3890 行附近）：
```rust
let should_fallback = code != 407;
```

上游（第 3859 行）多了：
```rust
let should_fallback = err.is_timeout() || (err.is_connect() && cold_ms >= 300);
```

后果：generate_204 探测超时或慢连接（>=300ms）时不会回退重测，代理可能误判为不可用。

## 要做的

### A. 移植上述三处

严格照上游实现，不要自己发挥。每处改完在代码注释里标注来源：
```rust
// 移植自上游 ldjx7 v0.7.0 (cd2d411)
```

### B. DoH DNS（可选，看你判断）

我们现在 `build_dns_block` 用的是 `223.5.5.5`（明文 DNS）。
上游改成了 `https://223.5.5.5/dns-query`（DoH）。

**这一项先别改** —— 先确认 A 的三项修好后代理能正常工作，DoH 需要额外验证
（有些网络环境 DoH 反而不通）。在报告里说明你的判断即可。

### C. 补测试

如果上游这三处有对应单测（去上游 grep `#[cfg(test)]` 附近），一并移植。

## 硬性约束

- 只能改：`src-tauri/src/singbox_sidecar.rs`、`src-tauri/src/platform.rs`
- 不要动 `src/main.ts`、`src/types.ts`、`src/antumi.css`、`scripts/**`、`design/**`
- 不要执行 tauri build、cargo build --release
- 不要 git commit
- 不新增任何 Cargo 依赖

## 自检

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri
cargo check --target x86_64-apple-darwin --release
```
要求 0 error。

如果能跑单测：
```bash
cargo test --target x86_64-apple-darwin --release --lib singbox_sidecar
```
（跑不了就说明原因，不要硬编）

## 完成后回

CHANGED: src-tauri/src/singbox_sidecar.rs src-tauri/src/platform.rs
1 KEYWORDS: <加了哪 3 个，在哪一行>
2 macOS 路由前缀: <做了哪些，对应上游哪几行>
3 should_fallback: <改成什么>
B DoH: <你的判断 + 为什么先不改>
cargo check: <结果>
单测: <跑没跑，结果如何>
