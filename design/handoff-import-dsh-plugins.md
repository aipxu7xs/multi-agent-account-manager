# 任务：从 DSH 插件导入 agent（通讯录新来源）

## 背景

DSH（DeepSeek Harness）的插件生态里有一类「反代插件」：把各家 AI 服务包装成
OpenAI 兼容 provider 注册进 DSH。用户本机已装 5 个：

| 插件 | 版本 | 走什么协议 |
|---|---|---|
| `dsh-connect-doubao-plus` | 1.0.2 | 豆包网页 API |
| `dsh-connect-teleagent` | 1.2.6 | 电信星辰云网关（HMAC 签名） |
| `dsh-connect-workbuddy` | 5.38.14 | 本机 WorkBuddy |
| `dsh-gemini-web` | 0.2.2-beta.1 | Chrome CDP |
| `dsh-agy-link` | 0.6.155 | agy CLI |

叠号要做的：**读这些插件，把它们变成叠号通讯录里的 agent**。

## 关键：不要重写协议

这些插件的协议逻辑极其复杂（HMAC 签名、CDP、cookie 管理）。
**我们只读它们的元数据，不碰协议实现。**

实际可用的入口分两种：
- 有 CLI bin 的（doubao-plus、workbuddy、agy-link）→ 用 `local_cli` 类型
- 没有 bin 的（teleagent、gemini-web）→ 标记为「需 DSH 运行」或跳过

## 数据位置

DSH 插件清单在两个 profile 的 package.json：
```
~/.dsh/profiles/desktop/package.json   ← 主用，22 个 dependencies
~/.dsh/profiles/web/package.json       ← 我们建的，4 项
```

插件的实际安装位置：
```
~/.dsh/profiles/desktop/node_modules/<包名>/package.json
```

每个插件 package.json 里有：
- `name` / `version` / `description`
- `bin`（有的话是可执行入口）
- `dsh.bundle` / `dsh.client`（cordis 插件标记）

## 要做的

### A. Rust 侧：新增命令 `list_dsh_connect_plugins`

文件：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri/src/dsh_plugins.rs`

在已有 `dsh_plugins_status` 旁边加一个新命令（复用现有的 `dsh_home()`、`profile_summary()` 那套）：

```rust
#[derive(Serialize, Clone)]
pub struct DshConnectPlugin {
  pub name: String,           // package.json 的 name
  pub version: String,
  pub description: String,    // 截断到 200 字符
  pub bin_entries: Vec<String>,  // bin 的 keys，空数组表示无 CLI 入口
  pub profile: String,        // "desktop" / "web"
}

#[tauri::command]
pub fn list_dsh_connect_plugins() -> Vec<DshConnectPlugin>
```

实现要点：
1. 扫 `~/.dsh/profiles/{desktop,web}/node_modules/` 下所有目录
2. 只挑包名匹配这些模式的：`dsh-connect-*`、`dsh-*-link`、`dsh-gemini-web`、`dshmarket`
   （用 `name.starts_with("dsh-connect-")` / `name.ends_with("-link")` 判断）
3. 读每个的 `package.json`，提取 name / version / description / bin
4. 同一个包在两个 profile 都有 → 只保留 desktop 那条（版本更新）
5. 按 name 排序
6. **任何读失败都跳过，不 panic**

### B. 注册

三处都要加（漏一处运行时报 ACL 错）：
1. `src-tauri/build.rs` 的 `APP_COMMANDS` 数组加 `"list_dsh_connect_plugins"`
2. `src-tauri/capabilities/manager.json` 的 `permissions` 加 `"allow-list-dsh-connect-plugins"`
3. `src-tauri/src/lib.rs` 的 `generate_handler!` 加 `dsh_plugins::list_dsh_connect_plugins`

### C. 前端：通讯录加「从 DSH 插件导入」

文件：`/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src/main.ts`

1. `src/types.ts` 加类型：
```ts
export interface DshConnectPlugin {
  name: string;
  version: string;
  description: string;
  bin_entries: string[];
  profile: string;
}
```

2. 在「添加外部 agent」弹窗（`modal.kind === "external-agents"`）里，
   在现有「探测本机」按钮旁边加一个「从 DSH 导入」按钮。

3. 点击后 `invoke("list_dsh_connect_plugins")`，渲染成列表：
   - 每行：包名 + 版本 + 一行描述
   - 有 `bin_entries` 的：可点击，点了自动填 command = 第一个 bin 名
   - 无 `bin_entries` 的：灰掉，旁边小字「需在 DSH 内使用」
   - 失败 catch → 显示「读取失败」灰字，不崩

4. 样式沿用 `antumi.css` 现有令牌（--fill / --border / --r-sm）

## 硬性约束

- 只能改：
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri/src/dsh_plugins.rs`
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri/src/lib.rs`
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri/build.rs`
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri/capabilities/manager.json`
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src/main.ts`
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src/types.ts`
  - `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src/antumi.css`
- 不要动 `src-tauri/src/dsh_web.rs`、`singbox_sidecar.rs`、`platform.rs`、`group_transport.rs`
- 不要动 `scripts/**`、`design/**`
- 不要执行 tauri build、cargo build --release
- 不要 git commit
- 不新增 Cargo 依赖

## 自检（必须真跑）

```bash
export PATH="$HOME/.cargo/bin:$PATH"
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use v26.15.0
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/src-tauri
cargo check --target x86_64-apple-darwin --release

cd ..
NODE_ENV=development npx tsc --noEmit
```

要求：两个都 0 error。

**额外验证**：写完后用 `psql` 不行，请这样手动验证 Rust 逻辑正确性 ——
把匹配规则写成一段纯函数（比如 `fn is_connect_plugin(name: &str) -> bool`），
加一条 `#[cfg(test)]` 单测覆盖：
- `dsh-connect-doubao-plus` → true
- `dsh-agy-link` → true
- `dsh-gemini-web` → true
- `dsh-market` → false（不含 connect-，不以 -link 结尾）
- `dsh-free-search` → false

`cargo test --target x86_64-apple-darwin --release --lib dsh_plugins` 要求全过。

## 完成后回

CHANGED: <文件列表>
A Rust 命令: <函数名 + 返回类型 + 过滤规则>
B 注册三处: <确认三处都加了吗>
C 前端: <按钮加在哪 + 三种状态怎么处理>
单测: <加了几条，结果>
cargo check: <结果>
tsc: <结果>
预计能列出几个插件: <实际跑一下 grep 统计，不要猜>
