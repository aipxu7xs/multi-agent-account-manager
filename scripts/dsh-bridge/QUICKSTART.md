# dsh-bridge 三分钟上手

路径用 `/PATH/TO/multi-agent-account-manager` 占位，换成实际仓库路径。

## 1. 启动

```sh
cd /PATH/TO/multi-agent-account-manager
node scripts/dsh-bridge/bridge.mjs --mode http --port 7717
```

## 2. 验证

另开一个终端：

```sh
curl -s http://127.0.0.1:7717/health
```

正常返回：

```json
{"ok":true,"profile":"web","dshVersion":"0.2.1-rc.4","uptime":1.2}
```

看已装插件：

```sh
curl -s 'http://127.0.0.1:7717/plugins?profile=web'
```

## 3. 最小 MCP 配置

放进 Cursor 的 `.cursor/mcp.json`、Claude Desktop 的 `claude_desktop_config.json` 或 Cline 的 `cline_mcp_settings.json`：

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

客户端自己拉起进程，不用先手动启动 MCP 模式。

## 4. 出问题看哪里

- **完整接口、参数、报错**：`design/dsh-bridge.md`
- **集成进度与分工**：`design/dsh-integration-status.md`
- **HTTP 日志和启动错误**：启动桥接的那个终端的 stderr
- **MCP 日志**：客户端的 MCP 输出/日志文件；stdout 只有协议帧
- **常见报错**：端口占用 `listen EADDRINUSE`；找不到运行时看 `/health` 的 `problems`；插件被拒看 `engines.dsh` 与 `allow-version`
