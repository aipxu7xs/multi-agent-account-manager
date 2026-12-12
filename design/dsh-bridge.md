# dsh-bridge 使用手册

## 一句话定位

`dsh-bridge` 是一台本地桥接服务：把本机已安装的 DeepSeek Harness（DSH）的**插件管理**和 **headless 单轮对话**能力，通过 HTTP REST 或 MCP（JSON-RPC 2.0 over stdio）暴露给别的软件；零外部依赖，只用 Node.js 内置模块。

面向的读者：想让自己别的软件借用 DSH 能力的人。前置条件：本机装了 DeepSeek Harness.app，且能找到 Node.js。

源文件只有三个，都在 `scripts/dsh-bridge/`：

| 文件 | 作用 |
|---|---|
| `bridge.mjs` | 主入口，解析 `--mode` / `--port` / `--host` / `--profile`，起 HTTP 或 MCP 服务 |
| `dsh.mjs` | 探测本机 DSH 运行时、生成 pnpm shim、调用 `dsh plugin` 与 `dsh` headless |
| `mcp.mjs` | 手写 JSON-RPC 2.0 over stdio，无外部 SDK |

---

## 启动

先把仓库路径替换成你自己的实际路径。下文统一用 `/PATH/TO/multi-agent-account-manager` 占位。

### HTTP 模式

```sh
cd /PATH/TO/multi-agent-account-manager
node scripts/dsh-bridge/bridge.mjs --mode http --port 7717
```

`--mode http` 是默认值，可以省略。启动后 stderr 打印：

```
[dsh-bridge:http] listening on http://127.0.0.1:7717 (defaultProfile=web)
```

验证：

```sh
curl -s http://127.0.0.1:7717/health
```

### MCP 模式

```sh
cd /PATH/TO/multi-agent-account-manager
node scripts/dsh-bridge/bridge.mjs --mode mcp
```

MCP 模式由客户端拉起，不需要手动保持终端；stdout 只输出协议帧，日志全部走 stderr。

### 参数

来自 `node scripts/dsh-bridge/bridge.mjs --help` 的真实输出：

```
Usage: bridge.mjs [options]

Options:
  --mode <http|mcp>    Bridge transport mode (default: http)
  --port <number>      HTTP listen port (default: 7717)
  --host <host>        HTTP bind host (default: 127.0.0.1)
  --profile <name>     Default DSH profile (default: web)
  -h, --help           Show help
```

| 参数 | 默认值 | 对应环境变量 | 备注 |
|---|---|---|---|
| `--mode` | `http` | — | 只接受 `http` / `mcp`，其它值直接退出 |
| `--port` | `7717` | `DSH_BRIDGE_PORT` | 整数 0–65535 |
| `--host` | `127.0.0.1` | `DSH_BRIDGE_HOST` | 默认只绑定本机 |
| `--profile` | `web` | `DSH_BRIDGE_PROFILE` | 默认 DSH profile |

两种写法都支持：`--port 7717` 和 `--port=7717`。

### 运行时探测顺序（`dsh.mjs`）

| 目标 | 顺序 |
|---|---|
| `DSH_HOME` | `$DSH_HOME` → `~/.dsh` |
| DSH 根目录 | `$DSH_APP_DIR` → `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh` → `$HOME/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh` |
| `dsh` 入口 | `<root>/node_modules/@deepseek-ai/dsh/lib/bin.js` |
| `node` | `$DSH_NODE` → `<root>/../../runtime/bin/node` → `$PATH` 中的 `node` → nvm → `/opt/homebrew/bin/node` / `/usr/local/bin/node` / `/usr/bin/node` |
| `pnpm` 入口 | `$DSH_PNPM_ENTRY` → `<root>/../../runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs` |

如果选到的 `node` 是应用内置 `runtime/bin/node` 包装脚本，`dsh.mjs` 会自动探测并向子进程注入 `DSH_DESKTOP_NODE_EXECUTABLE`。

---

## HTTP REST 全文

公共规则：

- 所有端点都支持 query 参数 `?profile=<name>`，优先级为 **query > 请求体 > 启动时的 `--profile`**。
- 返回头固定带 `Access-Control-Allow-Origin: *`；`OPTIONS` 直接返回 204。
- **业务失败也返回 HTTP 200**，靠 JSON 里的 `ok` 区分；JSON 解析失败返回 400，未知路径返回 404。

### 1. `GET /health`

无请求体。

响应（实测，端口 7817）：

```json
{"ok":true,"profile":"web","dshVersion":"0.2.1-rc.4","uptime":1.2}
```

字段来自 `resolveRuntime()`：`dshVersion` 读 `@deepseek-ai/dsh/package.json` 的 `version`，找不到时为 `null`；`uptime` 是进程运行秒数，保留一位小数。当探测有问题时，响应会**额外**带一个 `problems` 数组：

```json
{"ok":false,"profile":"web","dshVersion":null,"uptime":0.4,"problems":["DeepSeek Harness installation not found (set DSH_APP_DIR)","node executable not found (set DSH_NODE)","bundled pnpm.mjs not found (set DSH_PNPM_ENTRY)"]}
```

### 2. `GET /plugins`

无请求体。直接读 `$DSH_HOME/profiles/<profile>/package.json` 的 `dependencies`，按包名排序，**不执行 dsh 命令**。

请求：

```sh
curl -s 'http://127.0.0.1:7717/plugins?profile=web'
```

响应：

```json
{"profile":"web","deps":[{"name":"dsh-agent-compare","spec":"^3.6.1"},{"name":"dsh-free-search","spec":"^1.0.6"}],"runtime":{"version":"0.2.1-rc.4","problems":[]}}
```

profile 目录不存在时，`deps` 是空数组，不会报错。读取异常时返回 HTTP 200 的 `{"ok":false,"log":"<错误信息>"}`。

### 3. `POST /plugins`

请求体：

```json
{"profile":"web","action":"add","packages":["dsh-free-search"]}
```

| 字段 | 类型 | 约束 |
|---|---|---|
| `profile` | string | 可省略；只允许 `^[A-Za-z0-9._-]+$`，空值回落 `web` |
| `action` | string | `add` / `remove` / `allow-version`（见下方注意事项） |
| `packages` | string[] | 非空；元素不得为空、不得含换行或 NUL、不得以 `-` 开头 |

注意：`allow-version` 虽然在白名单里，但 `dsh plugin allow-version` 需要 `--dsh-version <exact>` 和 `--accept-risk` 两个以 `-` 开头的参数，而桥接会拒绝这类元素，所以**通过本桥接服务无法完成版本放行**（实测见第 4 节）。要放行请在叠号 GUI 内走 Rust `dsh_plugin_run`，或直接跑 CLI。

实际执行的命令是：

```
<node> <dshEntry> plugin --profile <profile> <action> <packages...>
```

超时 300 秒，输出合并 stdout+stderr 后只保留末尾 32000 字符。

成功响应（HTTP 200，实测）：

```json
{"ok":true,"log":"Progress: resolved 1, reused 0, downloaded 0, added 0\nPackages: +1\n+\ndependencies:\n+ dsh-free-search 1.0.7\n\nDone in 1.5s using pnpm v11.28.5"}
```

`log` 是 dsh 的原始输出，不要按格式解析；判断成败只看 `ok`。

失败响应（HTTP 200）：

```json
{"ok":false,"log":"Unsupported plugin action: nope"}
```

其它真实错误文本：

```
{"ok":false,"log":"Invalid profile name: ../evil"}
{"ok":false,"log":"packages must be a non-empty array"}
{"ok":false,"log":"DeepSeek Harness installation not found (set DSH_APP_DIR); node executable not found (set DSH_NODE); bundled pnpm.mjs not found (set DSH_PNPM_ENTRY)"}
```

JSON 解析失败（HTTP 400）：

```
{"ok":false,"log":"bad json"}
```

### 4. `POST /turn`

请求体：

```json
{"profile":"web","prompt":"只回答两个字：可用","timeoutMs":600000}
```

| 字段 | 类型 | 约束 |
|---|---|---|
| `profile` | string | 可省略；同上 |
| `prompt` | string | 必填非空 |
| `timeoutMs` | number | 可省略，默认 `600000`（10 分钟） |

响应：

```json
{"ok":true,"text":"可用"}
```

失败响应（HTTP 200）：

```json
{"ok":false,"text":"","log":"[llm-deepseek-account] model listing from https://api.deepseek.com/models loaded 2 model(s), skipped 0 row(s)\ndsh: ACCOUNT_QUOTA: Insufficient Balance (request_id: 99117d54-a682-4c4a-99c5-d62682d79ab8)"}
```

行为细节：

- 如果指定 profile 没有声明 `@deepseek-ai/dsh-headless`（`bundles` 或 `dependencies` 里都没有），实际用的是 `headless` profile。
- 未设置 `DEEPSEEK_API_KEY` 且 stderr 含 `MISSING_CREDENTIAL` 时，会自动生成一个临时 `--patch` 启用本机 `deepseek-account` 凭据重试一次，用完即删。
- 超时返回 `{"ok":false,"text":"","log":"dsh headless timed out after 600000ms"}`。

---

## MCP 全文

传输格式是**换行分隔的 JSON-RPC 2.0 帧**（newline-delimited，不是 `Content-Length`）。stdout 只有协议帧，日志在 stderr。`protocolVersion` 为 `2024-11-05`，`serverInfo` 为 `{"name":"dsh-bridge","version":"0.1.0"}`。

支持的方法：`initialize`、`ping`、`notifications/initialized`（通知，无响应）、`tools/list`、`tools/call`。未知方法返回 `-32601 Method not found`，非法 JSON 返回 `-32700 Parse error`，非法请求返回 `-32600 Invalid Request`。

### 三个工具的参数 schema

`tools/list` 返回的原始 schema：

```json
[
  {
    "name": "dsh_plugins_list",
    "description": "List installed DSH plugins and runtime status for a profile.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "profile": {
          "type": "string",
          "description": "DSH profile name (defaults to configured bridge profile, e.g. web)."
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "dsh_plugin_manage",
    "description": "Install or remove DSH plugins in a profile via dsh plugin.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "profile": {
          "type": "string",
          "description": "DSH profile name (defaults to configured bridge profile, e.g. web)."
        },
        "action": {
          "type": "string",
          "enum": ["add", "remove"],
          "description": "Plugin action to execute."
        },
        "packages": {
          "type": "array",
          "items": { "type": "string" },
          "minItems": 1,
          "description": "Package names or versioned specs."
        }
      },
      "required": ["action", "packages"],
      "additionalProperties": false
    }
  },
  {
    "name": "dsh_turn",
    "description": "Run a one-shot headless turn through DSH and return its text response.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "profile": {
          "type": "string",
          "description": "DSH profile name (defaults to configured bridge profile, e.g. web)."
        },
        "prompt": {
          "type": "string",
          "description": "Prompt text to send to dsh headless."
        }
      },
      "required": ["prompt"],
      "additionalProperties": false
    }
  }
]
```

注意：`dsh_plugin_manage` 的 `action` **只有 `add` / `remove`**，没有 `allow-version`；需要 `allow-version` 请走 HTTP `POST /plugins` 或直接跑 CLI。MCP 也不暴露 `timeoutMs`。

### 返回结构

所有 `tools/call` 都返回同一形状：

```json
{"content":[{"type":"text","text":"..."}],"isError":false}
```

| 工具 | `text` 内容 | `isError` |
|---|---|---|
| `dsh_plugins_list` | `JSON.stringify(result, null, 2)`，格式化后的清单 | 正常 `false`；异常时为错误信息 |
| `dsh_plugin_manage` | `res.log`，为空时 `ok` / `failed` | `!res.ok` |
| `dsh_turn` | 成功时是回复文本 | 成功 `false`；失败时 `res.log` 或 `dsh_turn failed`，`true` |

未知工具返回 `{"content":[{"type":"text","text":"Unknown tool: xxx"}],"isError":true}`。

### 一条完整的 stdio 交互示例

可直接复制运行（把仓库路径换成实际路径）：

```sh
cd /PATH/TO/multi-agent-account-manager
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"dsh_plugins_list","arguments":{"profile":"web"}}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"dsh_plugin_manage","arguments":{"action":"nope","packages":["x"]}}}' \
  '{"jsonrpc":"2.0","id":4,"method":"bogus/method"}' \
  | node scripts/dsh-bridge/bridge.mjs --mode mcp
```

实测输出（顺序可能不同，`tools/call` 是异步的，客户端必须按 `id` 匹配而不是按到达顺序）：

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"dsh-bridge","version":"0.1.0"}}}
{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"Method not found"}}
{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\n  \"profile\": \"web\",\n  \"deps\": [\n    {\n      \"name\": \"dsh-agent-compare\",\n      \"spec\": \"^3.6.1\"\n    },\n    {\n      \"name\": \"dsh-free-search\",\n      \"spec\": \"^1.0.6\"\n    }\n  ],\n  \"runtime\": {\n    \"version\": \"0.2.1-rc.4\",\n    \"problems\": []\n  }\n}"}],"isError":false}}
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"Unsupported plugin action: nope"}],"isError":true}}
```

stdin 关闭且没有在途请求时进程自行退出，不需要额外停服。

---

## 客户端接入配置

把 `/PATH/TO/multi-agent-account-manager` 换成本仓库的实际路径。客户端启动进程的 `PATH` 里要能找到 `node`；找不到就写绝对路径。

### Cursor（`.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "dsh-bridge": {
      "command": "node",
      "args": [
        "/PATH/TO/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs",
        "--mode",
        "mcp",
        "--profile",
        "web"
      ]
    }
  }
}
```

### Claude Desktop（`claude_desktop_config.json`）

```json
{
  "mcpServers": {
    "dsh-bridge": {
      "command": "node",
      "args": [
        "/PATH/TO/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs",
        "--mode",
        "mcp"
      ]
    }
  }
}
```

### Cline（`cline_mcp_settings.json`）

```json
{
  "mcpServers": {
    "dsh-bridge": {
      "command": "node",
      "args": [
        "/PATH/TO/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs",
        "--mode",
        "mcp",
        "--profile",
        "web"
      ]
    }
  }
}
```

命令行客户端（Claude Code / Codex CLI）也可这样加：

```sh
claude mcp add dsh-bridge -- node /PATH/TO/multi-agent-account-manager/scripts/dsh-bridge/bridge.mjs --mode mcp
```

---

## 已知边界

1. **CSP 限制**：叠号自己的 WKWebView 不能直连这个 HTTP 服务。`src-tauri/tauri.conf.json` 的 CSP 是 `connect-src ipc: http://ipc.localhost`，前端 `fetch("http://127.0.0.1:7717/...")` 会被拦。叠号内部必须走 Rust `invoke`；本桥是给**别的软件**用的，不是给叠号前端用的。
2. **profile 作用域**：`profile` 是 `$DSH_HOME/profiles/<name>` 目录名，只允许字母、数字、点、下划线、连字符；`../evil` 这类值会被拒绝。默认 `web`；`desktop` 是 DSH 桌面主程序在用的 profile，不要在上面装/卸插件。叠号前端的 profile 切换只存在模块级变量里，重启即回 `web`，没有持久化。
3. **pnpm shim 的作用**：`dsh plugin` 从 `PATH` 里找 `pnpm`。桥接服务会在 `$DSH_HOME/plugin-bin/pnpm` 写入一个 `chmod 755` 的脚本，内容是 `exec "<node>" "<pnpmEntry>" "$@"`，并把该目录前置到子进程 `PATH`。不要手工删改这个文件；它变了会自动重写。
4. **引擎版本网关会拒绝不兼容插件**：这不是桥接服务的 bug，是 dsh 的正常行为。真实报错（见 `design/handoff-teleagent-frontend.md` §7.3）：

   ```
   dsh: installation rejected: Plugin dsh-better-sidebar@0.33.0 is incompatible with dsh 0.2.1-rc.4:
   requirements {"engines.dsh":">=0.2.2-rc.3 <0.3.0"}.
   ...
   dsh: to accept the risk, run: dsh plugin --profile web allow-version dsh-better-sidebar@0.33.0
        --dsh-version 0.2.1-rc.4 --accept-risk
   ```

   **本桥接服务完成不了放行**：`dsh.mjs` 的 `managePlugins()` 拒绝任何以 `-` 开头的 `packages` 元素，实测：

   ```
   {"ok":false,"log":"Invalid package specifier: --dsh-version"}
   ```

   只传包名则 dsh 侧报 usage：

   ```
   dsh: Error: usage: dsh plugin allow-version <package@version> --dsh-version <exact> --accept-risk
   ```

   放行要在叠号 GUI 内用 Rust `dsh_plugin_run`（它接受 `args` 数组、白名单含 `allow-version`），或直接跑 CLI。前端「允许并重试」按钮走的就是前者。
5. **默认只监听本机且无鉴权**：`--host 127.0.0.1`，没有 token 校验。改成 `0.0.0.0` 等于把本机 DSH 的装插件和对话能力开放给局域网，不建议。
6. **MCP 能力小于 HTTP**：没有 `allow-version`，没有 `timeoutMs`，只有三个工具，也没有 resources / prompts。（HTTP 的 `allow-version` 实际也用不了，见上一条。）

---

## 故障排查

| 现象 | 真实报错文本 | 处理 |
|---|---|---|
| 端口被占用 | `Error: listen EADDRINUSE: address already in use 127.0.0.1:7818`（后面跟着 `at Server.setupListenHandle (node:net:1941:16)` 等堆栈） | 换 `--port`，或先停掉占用端口的进程 |
| 找不到 node | `/health` 里 `"problems":["node executable not found (set DSH_NODE)"]`；插件动作返回 `{"ok":false,"log":"node executable not found (set DSH_NODE)"}` | 设 `DSH_NODE=/绝对路径/node`，或把 node 加进启动进程的 PATH |
| 找不到 DSH 安装 | `DeepSeek Harness installation not found (set DSH_APP_DIR)` | 设 `DSH_APP_DIR` 指向 `<app>/Contents/Resources/app/dsh` |
| pnpm 不可用 | `bundled pnpm.mjs not found (set DSH_PNPM_ENTRY)`；写 shim 失败时是 `Failed to prepare pnpm shim: <错误>` | 设 `DSH_PNPM_ENTRY` 指向 `runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs`；确认 `$DSH_HOME/plugin-bin` 可写 |
| 插件版本不兼容 | 见上一节的 `installation rejected ... requirements {"engines.dsh":...}` | 换兼容版本；或在叠号 GUI 内用「允许并重试」，或跑 CLI 的 `allow-version ... --dsh-version <exact> --accept-risk`（本桥接传不了 `-` 开头的参数） |
| 包名拼错 / 未发布 | `ERR_PNPM_FETCH_404` 或 `404 Not found` | 核对包名；社区插件未必发到 npm |
| 网络不可达 | `ENOTFOUND` / `ETIMEDOUT` / `ECONNREFUSED` | 确认 pnpm 能出网；本机走代理时检查代理设置 |
| 请求体不是 JSON | HTTP 400，`{"ok":false,"log":"bad json"}` | 加 `-H 'Content-Type: application/json'`，检查括号 |
| 参数不合法 | `Unsupported plugin action: nope` / `Invalid profile name: ../evil` / `packages must be a non-empty array` | 按上文字段约束修正 |
| 启动参数写错 | `[dsh-bridge] Unknown argument: xxx` / `[dsh-bridge] Unsupported --mode: xxx (expected http or mcp)` / `[dsh-bridge] Invalid --port: xxx` | 对照 `--help` 修正 |

需要看详细日志时，HTTP 模式的健康检查行和异常堆栈都在 stderr，不在响应体里。
