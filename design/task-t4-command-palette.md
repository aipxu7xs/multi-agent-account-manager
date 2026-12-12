# T4 命令面板（Ctrl/Cmd+K）

## 参考

MuseDesk 顶部有 `Clawwww · muse.ai · Ctrl K`。

## 要做的

### 1. 触发

- `Cmd+K`（macOS）/ `Ctrl+K`（其他）打开
- `Esc` 关闭

### 2. 面板内容

一个居中的浮层（类似 Spotlight）：

```
┌─────────────────────────────────┐
│ 🔍 输入命令或搜索账号...          │
├─────────────────────────────────┤
│ 账号                             │
│   BigFatFish      Muse · 常用     │
│   Clawww          Muse           │
│ 操作                             │
│   新建群聊                        │
│   插件市场                        │
│   打开 DSH Web UI                 │
│   切换主题                        │
└─────────────────────────────────┘
```

### 3. 数据来源

- 账号：`state.accounts` + `state.externalAgents`
- 操作：硬编码一份动作表，每项一个 `run()` 函数

```ts
const COMMANDS: CommandItem[] = [
  { id: "new-group", title: t("新建群聊"), run: () => openCreateGroupModal() },
  { id: "market", title: t("插件市场"), run: () => { desktopTab = "plugins"; pluginMarketView = "market"; } },
  { id: "dsh-web", title: t("打开 DSH Web UI"), run: () => openDshWeb() },
  { id: "theme", title: t("切换主题"), run: () => cycleTheme() },
];
```

### 4. 交互

- 输入过滤（模糊匹配标题）
- ↑↓ 选择，Enter 执行
- 前 8 条结果

## 验收

- [ ] Cmd+K 打开/关闭
- [ ] 输入能过滤
- [ ] 选中账号能切换过去
- [ ] 选中操作能执行
- [ ] 不干扰已有快捷键（`Cmd+1/2/3` 切页等）

## 可改文件

`src/main.ts`、`src/antumi.css`
