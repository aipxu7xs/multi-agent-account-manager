# 交接单 · 第二批：叠号前端（CLI agent 可测性 + 插件页可用性）

> 交付对象：teleagent（第二轮）
> 上一轮（插件页 profile 切换 / allow-version / 逐包同步 / CLI 预设）**已验收通过，不要重做**。
> 本轮是补充轮：把「走不通的路」修通，把「没反馈的地方」补上反馈。

---

## 0. 上一轮已确认的状态（别改坏）

- `tsc --noEmit` 零 error
- `dshPluginProfile` / `readOnly` / `allowVersion` / `syncAllDshPlugins` 均已存在且正确
- `EXTERNAL_AGENT_PRESETS` 已有 8 条 `local_cli`
- `probe_local_cli_agents` 前端调用已写好，含 `catch` 降级

---

## 1. 环境与红线（与上轮相同）

```bash
export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm use v26.15.0
cd /Users/pxu7xs/Documents/deepseek-harness/default-workspace/multi-agent-account-manager
NODE_ENV=development npx tsc --noEmit      # 唯一验收命令
```

**白名单**：`src/main.ts`、`src/antumi.css`、`src/types.ts`
**黑名单**：`src-tauri/**`、`scripts/**`、`design/**`、`dist/**`

- 不要 `tauri build`，不要 `git commit`，不要新增 npm 依赖

---

## 2. 本轮任务（三项）

### T5【重要】外部 agent 保存前必须能验证命令存在

**问题**：用户现在可以填一个不存在的 `command`（比如 `codex` 但没装），保存成功、列表里显示正常，
发消息时才在 Rust 侧 `spawn` 失败，报错出现在聊天里，用户不知道该改哪。

**要做的**：

1. `probe_local_cli_agents` 返回的 `LocalCliProbe[]`（`{name, path, version}`）已经拿到手了。
   保存前做一次**前端预检**（不用加新命令）：
   - 当 `formKind === "local_cli"` 时，取 `commandDraft.trim()`
   - 若 `commandDraft` 为空 → 在模态框内提示「CLI 命令不能为空」，不保存
   - 若探测列表里**没有**任何一条满足 `probe.name === commandDraft || probe.path === commandDraft`
     → 在模态框内显示**黄色警告条**（不是 error，允许继续保存）：
     `未在本机 PATH 中找到「<command>」，保存后发消息可能失败`
   - 若探测列表命中且 `probe.path` 非空 → 显示**绿色小字**：`已找到 <path>（<version>）`
2. 探测列表可能为 `null`（用户没点过「探测本机」）。此时**不要**阻塞保存，
   改为在保存按钮旁边自动触发一次探测（`invoke` + `catch` 降级），并用结果做上面的判定。
3. 警告条/成功提示复用现有 `.modal-*` 或新增两条 `antumi.css` 类，走 `--warn` / `--ok` / `--fill` 令牌。

> 注意：`probe_local_cli_agents` 后端**正在被另一个 agent 实现**，当前可能返回 6 条全 `path: null`。
> 你的逻辑必须能处理这种"全都探测不到"的情况，不要因此禁止保存。

### T6 插件页：装载失败时给「去 DSH 里看」的可操作出口

**问题**：引擎网关拒绝、网络失败、包不存在，这三种情况现在都只是日志里一串文字，
用户不知道下一步干嘛。

**要做的**：在 `makeDshPluginFailureEntry` 已解析出的信息基础上，按错误文本分类，追加一个建议动作：

| 错误文本特征 | 追加提示 |
|---|---|
| 含 `ENGINE_INCOMPATIBLE` 或 `is incompatible with dsh` | `该插件要求 dsh ≥ X，当前 <runtime.version>` + 「允许并重试」按钮（已有，保持） |
| 含 `404` 或 `Not found` 或 `ERR_PNPM_FETCH_404` | `包名可能拼错，或该插件未发布到 npm` |
| 含 `ENOTFOUND` / `ETIMEDOUT` / `ECONNREFUSED` | `网络不可达（本机若走代理，请确认 pnpm 能出网）` |
| 其它 | 不追加 |

新增字段：`DshPluginLogEntry.hint?: string`（`DshPluginLogEntry` 是 `main.ts` 里的局部接口，直接加可选字段，**不要**动 `src/types.ts` 里已冻结的 `Dsh*` 类型）。

渲染位置：日志行文字下方，灰色小字，`--text-faint`。

### T7 插件页：空清单时给出引导，而不是一片空白

**问题**：`web` profile 现在是空的（只有 2 个包），用户第一次进这一页看到「已装 2 / desktop 独有 20」，
但**不知道 desktop 那 20 个是什么、值不值得同步**。

**要做的**：

1. 在「desktop 独有」区块标题右侧，加一个可点击的「全部展开」/「收起」开关
   （默认收起，只列前 6 条 + `还有 N 个`）
2. 每个待同步项右边，除「装到 web」外，加一个**灰色小字标签**表明风险等级（不需要后端，按包名前缀判定即可）：

| 包名前缀 | 标签 | 颜色 |
|---|---|---|
| `@deepseek-ai/` | 官方 | `--text-muted` |
| `dsh-` / `@scope/dsh-` | 社区 | `--text-muted` |
| 其它（含 github: / http 开头） | 外部 | `--warn` |

3. 折叠状态存模块级变量 `let dshPendingExpanded = false;`，不写 localStorage。

---

## 3. 视觉规范（同上轮）

只用：`--bg --surface --border --fill --fill-2 --text --text-muted --text-faint --accent --accent-text --accent-bg --ok --warn --bad --r-xs --r-sm --r-base --r-lg`
禁微信绿、禁新投影（除 `0 1px 2px rgba(11,20,26,.06)`）。文案走 `t()` / `tHtml()`。

---

## 4. 已知坑（新增）

### 4.1 `probe_local_cli_agents` 现在必然"全是 None"
后端还没实现（骨架返回空 path）。**这是预期的**，你的 UI 不能表现为崩溃或永久警告。

### 4.2 模态框状态是 `modal` 对象，`render()` 会整页重绘
任何输入要保持住，必须写回 `modal.xxxDraft`（现有模式），不要只改 DOM 值。
参考 `commandDraft` / `argsDraft` / `cliProbes` 的写法（`main.ts:270-273`）。

### 4.3 保存按钮的 handler 是 `#ext-agent-save-btn`
在 `main.ts:17659` 附近，校验逻辑插在 `const args = ...` 之前。

### 4.4 `DshPluginLogEntry` 是 main.ts 内部接口
在 `main.ts:2028` 附近，加可选字段不会影响 `src/types.ts` 的 `Dsh*` 冻结契约。

---

## 5. 完成定义（DoD）

- [ ] `tsc --noEmit` 零 error
- [ ] local_cli 保存前：空命令被拦、找不到命令给黄色警告但可保存、找到给绿色路径提示
- [ ] 探测列表为 null 时自动补一次探测，失败不阻塞保存
- [ ] 插件装载失败按三类追加 hint，`allow-version` 行为保持不变
- [ ] desktop 独有列表支持展开/收起，默认收起；每项有 官方/社区/外部 标签
- [ ] 只改 `src/main.ts`、`src/antumi.css`（如必需，`src/types.ts` 仅在确实要加**非 Dsh** 类型时改）
- [ ] 没新增依赖、没跑构建、没 commit

### 交付格式

```
CHANGED: src/main.ts src/antumi.css
T5 CLI 预检: <一句话>
T6 失败 hint: <一句话>
T7 清单折叠+风险标签: <一句话>
TSC: 0 error
```

---

## 6. 不属于你的部分

| 谁 | 负责 |
|---|---|
| 豆包 | `src-tauri/src/dsh_web.rs` 四个命令（`dsh_web_start/stop/status`、`probe_local_cli_agents` 真实现） |
| agy | `scripts/dsh-bridge/**`（已完成：MCP + HTTP 桥） |
| 集成方 | 构建、签名、部署、DMG、实机验收 |
