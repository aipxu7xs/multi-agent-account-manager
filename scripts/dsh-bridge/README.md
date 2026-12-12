# dsh-bridge

零外部依赖（仅使用 Node.js 内置模块）的本地 DeepSeek Harness（DSH）桥接服务，提供 **HTTP REST API** 与 **MCP (JSON-RPC 2.0 over stdio)** 两种模式，将本机 DSH 的插件管理与 headless 单轮对话能力暴露给外部客户端使用。

## 文件说明

- `bridge.mjs` — 主入口（支持 `--mode http` 与 `--mode mcp`）
- `dsh.mjs` — 本机 DSH 运行时探测、`$DSH_HOME/plugin-bin/pnpm` shim 生成、`dsh plugin` 与 `dsh` headless 调用
- `mcp.mjs` — 手写 JSON-RPC 2.0 over stdio 的 MCP 服务实现（无外部 SDK）

## 运行时定位与环境变量覆盖

按以下顺序自动探测（均可通过环境变量覆盖）：

- `DSH_HOME`：`$DSH_HOME` → `~/.dsh`
- DSH 根目录：`$DSH_APP_DIR` → `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh` → `$HOME/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh`
- `dsh` 入口：`<root>/node_modules/@deepseek-ai/dsh/lib/bin.js`
- `node` 可执行文件：`$DSH_NODE` → `<root>/../../runtime/bin/node` → `$PATH` 中的 `node` → `~/.nvm/versions/node/*/bin/node`
- `pnpm` 入口：`$DSH_PNPM_ENTRY` → `<root>/../../runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs`

执行插件命令时会在 `$DSH_HOME/plugin-bin/pnpm` 自动生成 `chmod 755` 的 shim 脚本并将其目录前置到子进程 `PATH` 中。

> 注：如果使用的 `node` 为应用内置的 `runtime/bin/node` 包装脚本，`dsh.mjs` 会自动探测并向子进程注入 `DSH_DESKTOP_NODE_EXECUTABLE`。

## HTTP REST 模式

启动：

```sh
node scripts/dsh-bridge/bridge.mjs --mode http --port 7717
```

可选参数：

- `--mode <http|mcp>`（默认 `http`）
- `--port <number>`（默认 `7717`）
- `--host <host>`（默认 `127.0.0.1`）
- `--profile <name>`（默认 `web`）

### 接口契约

所有接口均支持通过 query 参数 `?profile=<name>` 覆盖默认或请求体中的 `profile`。

1. `GET /health`

```json
{"ok":true,"profile":"web","dshVersion":"0.2.1-rc.4","uptime":0.7}
```

2. `GET /plugins?profile=web`

```json
{"profile":"web","deps":[{"name":"dsh-agent-compare","spec":"^3.6.1"},{"name":"dsh-free-search","spec":"^1.0.6"}],"runtime":{"version":"0.2.1-rc.4","problems":[]}}
```

3. `POST /plugins`

请求体：

```json
{"profile":"web","action":"add|remove|allow-version","packages":["xxx"]}
```

响应（成功或业务失败均返回 HTTP `200`，JSON 解析失败返回 `400` `{"ok":false,"log":"bad json"}`）：

```json
{"ok":true,"log":"<dsh 原始输出>"}
```

4. `POST /turn`

请求体：

```json
{"profile":"web","prompt":"只回答两个字：可用","timeoutMs":600000}
```

响应：

```json
{"ok":true,"text":"可用"}
```

> 说明：`@deepseek-ai/dsh` 的 `headless` 能力由独立的 `headless` profile 提供，且默认禁用托管凭据存储。`dsh.mjs` 在首次运行失败且未设置 `DEEPSEEK_API_KEY` 时，会把临时 `--patch` 重试一次。触发条件现在是这三类报错：
>
> - `MISSING_CREDENTIAL`（没有 API key）
> - `ACCOUNT_SIGN_IN_REQUIRED`（凭据 / 账号平台插件被 headless bundle 关掉了）
> - `NO_ADAPTER`（默认 provider 是只有 desktop 才装的 connector，比如 `workbuddy`）
>
> 重试用的 provider 由 `resolveHeadlessModel()` 决定：优先 `DSH_BRIDGE_PROVIDER` / `DSH_BRIDGE_MODEL` 环境变量，其次继承 desktop 默认值（**但只接受** `deepseek-account` / `deepseek-official`），否则回落 `deepseek-account / deepseek-flash`。

### `/turn` 的前置条件

`headless` profile 默认没有装 `@deepseek-ai/dsh-llm-deepseek-account`，也没有把默认模型指向本机账号。一次性配好（本机已配）：

```sh
# 必须用与 dsh 运行时同版本的精确版本号，registry 上的 latest 会因引擎不兼容被拒
dsh plugin --profile headless add @deepseek-ai/dsh-llm-deepseek-account@0.2.1-rc.4
```

再把 `~/.dsh/profiles/headless/cordis.patch.yml` 设成：

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

想让 headless 用别的已安装 provider，设环境变量即可：`DSH_BRIDGE_PROVIDER` / `DSH_BRIDGE_MODEL`。

## MCP 模式（stdio）

启动：

```sh
node scripts/dsh-bridge/bridge.mjs --mode mcp
```

使用换行分隔的 JSON-RPC 2.0 协议帧（stdout 仅输出协议帧，日志全部输出到 stderr）：

- `initialize`（`protocolVersion: "2024-11-05"`）
- `notifications/initialized`（无响应）
- `tools/list`：暴露 `dsh_plugins_list`、`dsh_plugin_manage`、`dsh_turn`
- `tools/call`：返回 `{"content":[{"type":"text","text":"..."}],"isError":false|true}`
- 未知方法返回 `-32601 Method not found`

### MCP 客户端配置片段

请将 `/path/to/multi-agent-account-manager` 替换为本仓库实际路径（本机路径为 `/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager`）。

#### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "dsh-bridge": {
      "command": "node",
      "args": [
        "/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs",
        "--mode",
        "mcp"
      ]
    }
  }
}
```

#### Cursor (`.cursor/mcp.json`) / Windsurf (`mcp_config.json`)

```json
{
  "mcpServers": {
    "dsh-bridge": {
      "command": "node",
      "args": [
        "/Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs",
        "--mode",
        "mcp",
        "--profile",
        "web"
      ]
    }
  }
}
```

#### Claude Code / Codex CLI / 通用 CLI MCP 配置

```sh
claude mcp add dsh-bridge -- node /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs --mode mcp
```

## 自检记录

### 1. HTTP 模式自检（端口 7799）

启动命令：`node scripts/dsh-bridge/bridge.mjs --mode http --port 7799`（验证完成后已 `kill` 清理进程，无残留后台进程）。

- `GET http://127.0.0.1:7799/health`（HTTP 200）：

```json
{"ok":true,"profile":"web","dshVersion":"0.2.1-rc.4","uptime":0.7}
```

- `GET http://127.0.0.1:7799/plugins?profile=web`（HTTP 200）：

```json
{"profile":"web","deps":[{"name":"dsh-agent-compare","spec":"^3.6.1"},{"name":"dsh-free-search","spec":"^1.0.6"}],"runtime":{"version":"0.2.1-rc.4","problems":[]}}
```

- `POST http://127.0.0.1:7799/turn`（body `{"profile":"web","prompt":"只回答两个字：可用"}`，HTTP 200）：

```json
{"ok":false,"text":"","log":"[llm-deepseek-account] model listing from https://api.deepseek.com/models loaded 2 model(s), skipped 0 row(s)\ndsh: ACCOUNT_QUOTA: Insufficient Balance (request_id: 99117d54-a682-4c4a-99c5-d62682d79ab8)"}
```

  说明：接口返回 HTTP `200` 且 JSON 结构正确；本机当前 `deepseek-account` 账户余额不足导致 `dsh` 返回 `ACCOUNT_QUOTA: Insufficient Balance`，桥接服务正确透传了 `ok: false` 与原始 `log`。

- 异常 JSON 校验：`POST /plugins` 发送 `{bad` 返回 HTTP `400` `{"ok":false,"log":"bad json"}`；无效 `action` 返回 HTTP `200` `{"ok":false,"log":"Unsupported plugin action: nope"}`。

### 2. MCP 模式自检

执行命令：

```sh
printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n' | node scripts/dsh-bridge/bridge.mjs --mode mcp
```

stdout 输出两行合法 JSON：

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"dsh-bridge","version":"0.1.0"}}}
{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"dsh_plugins_list","description":"List installed DSH plugins and runtime status for a profile.","inputSchema":{"type":"object","properties":{"profile":{"type":"string","description":"DSH profile name (defaults to configured bridge profile, e.g. web)."}},"additionalProperties":false}},{"name":"dsh_plugin_manage","description":"Install or remove DSH plugins in a profile via dsh plugin.","inputSchema":{"type":"object","properties":{"profile":{"type":"string","description":"DSH profile name (defaults to configured bridge profile, e.g. web)."},"action":{"type":"string","enum":["add","remove"],"description":"Plugin action to execute."},"packages":{"type":"array","items":{"type":"string"},"minItems":1,"description":"Package names or versioned specs."}},"required":["action","packages"],"additionalProperties":false}},{"name":"dsh_turn","description":"Run a one-shot headless turn through DSH and return its text response.","inputSchema":{"type":"object","properties":{"profile":{"type":"string","description":"DSH profile name (defaults to configured bridge profile, e.g. web)."},"prompt":{"type":"string","description":"Prompt text to send to dsh headless."}},"required":["prompt"],"additionalProperties":false}}]}}
```

### 3. `/turn` 打通自检（2026-12-12）

修复前：`{"ok":false,"text":"","log":"dsh: NO_ADAPTER: no adapter registered for provider \"workbuddy\""}`

根因链：

1. `headless` profile 默认 provider 是 `dsh-base` 里的 `deepseek-official`，走 API key 路线 → `MISSING_CREDENTIAL`
2. 兜底读 desktop 默认模型拼 `--patch` → desktop 当时是 `workbuddy / hy4flash-free`
3. `workbuddy` 是 desktop 专属 connector，`headless` 无此 adapter → `NO_ADAPTER`

修复后（同一条请求）：

```json
{"ok":true,"text":"可用"}
```

能力探针（证明是真 agent，不是纯文本回显）：

```
prompt:   在 /tmp/dsh-cap-probe.txt 写入一行文本：bridge-capability-ok。然后运行 cat 读回。
response: {"ok":true,"text":"bridge-capability-ok"}
磁盘:     /tmp/dsh-cap-probe.txt 内容 = bridge-capability-ok
```

stderr 诊断（正常，不影响结果）：

```
[llm-deepseek-account] model listing from https://api.deepseek.com/models loaded 2 model(s), skipped 0 row(s)
```
