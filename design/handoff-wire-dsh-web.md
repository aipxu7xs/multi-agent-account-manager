# 任务：把 dsh_web 三个命令接进插件页 UI

## 问题

src-tauri/src/dsh_web.rs 里已经实现了三个命令：
  dsh_web_start(port?: u16) -> DshWebSession { url, token, port, pid }
  dsh_web_stop() -> ()
  dsh_web_status() -> DshWebStatus { running, url, port, pid, uptime_secs }

三个都在 lib.rs 注册了，build.rs 命令表加了，capabilities/manager.json 权限也加了。

但是 src/ 里**零调用**：

  $ grep -rn "dsh_web_start\|dsh_web_stop\|dsh_web_status" src/
  （空）

也就是说后端能力做好了，用户看不到、点不到。这是本次要修的。

## 背景：dsh web 是什么

`dsh --profile web --port N --no-open` 是 DeepSeek Harness 的 HTTP 服务，
启动后会打印 `dsh web: http://127.0.0.1:N/?token=XXX`。
无 token 访问返回 401，带 token 返回 303。

dsh_web_start 就是帮你起这个进程、抓到 url+token，交给前端。

用途：把 DSH 的完整 Web UI（含插件市场）作为一个独立入口给用户，
叠号只负责管理它的生命周期。

## 要做的

### A. src/types.ts

DshWebSession、DshWebStatus 两个类型加进去（照抄 Rust 侧字段，snake_case 保持原样）：

```ts
export interface DshWebSession {
  url: string;
  token: string;
  port: number;
  pid: number;
}

export interface DshWebStatus {
  running: boolean;
  url: string | null;
  port: number | null;
  pid: number | null;
  uptime_secs: number | null;
}
```

### B. src/main.ts —— 在插件页加一张「DSH Web UI」卡片

放在现有的「Bridge（给别的软件用）」卡片**上面**。

卡片内容按状态分两种：

**未运行**：
- 一行说明：`启动 DSH 的完整 Web 界面（含插件市场）`
- 一个「启动」按钮 → invoke("dsh_web_start", { port: null })
- 启动中：按钮禁用，文案变「启动中…」

**运行中**：
- 状态行：`运行中 · 端口 <port> · 已运行 <uptime>`
- 一行可复制的完整 URL：`http://127.0.0.1:<port>/?token=<token>`
  （token 用 <input readonly> 包一下，带复制按钮）
- 两个按钮：「在浏览器打开」（调用现有的 open_external_url 命令）、「停止」

**停止中**：按钮禁用

### C. 状态同步

- 页面加载到插件页时，invoke("dsh_web_status") 拿一次状态
- 启动/停止后用返回值更新，不要轮询
- 失败的 catch 显示一行灰字错误，不要 alert

### D. 交互契约

所有按钮用 data-* 属性 + 事件委托，不要 inline onclick。
建议：
  data-dshweb-action="start|stop|open|copy"
  data-dshweb-copy="url"

### E. 样式

沿用 antumi.css 现有令牌（--fill / --border / --r-base / --accent 等），
参照现有的 .wx-plugin-card / .wx-plugin-kv / .wx-plugin-mini-btn 写法，不要新造视觉语言。

## 硬性约束

- 只能改 src/main.ts、src/types.ts、src/antumi.css
- 不要动 src-tauri/**（后端已完成）、scripts/**、design/**
- 不要执行 tauri build、cargo build
- 不要 git commit
- 零新增依赖

## 自检

  export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use v26.15.0
  cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager
  NODE_ENV=development npx tsc --noEmit

要求 0 error。

## 完成后回

CHANGED: src/main.ts src/types.ts src/antumi.css
A 类型: <一句话>
B 卡片: <一句话，说明未运行/运行中两种状态都做了>
C 状态同步: <一句话>
D 交互: <一句话>
TSC: 0 error
