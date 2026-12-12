# 网页 AI 站点预设扩容：从 6 个做成可搜索的分类目录

## 现状

`src/main.ts:1316` 有 `CUSTOM_SITE_PRESETS`，只有 6 条：ChatGPT / Claude / Gemini / DeepSeek / Kimi / Grok。
弹窗里平铺成一排 chip（`main.ts:8519`）。

用户要把「所有有网页版的 AI」都收进来，做成集合体。6 条平铺还行，25 条就不行了 —— 必须分组 + 可搜索。

## 一、数据：换成分类目录

把 `CUSTOM_SITE_PRESETS` 改成带 `category` 的目录（`main.ts` 内部，不需要动 Rust）：

```ts
type CustomSitePreset = {
  name: string;
  shortName: string;
  entryUrl: string;      // 必须是 https
  allowedHosts: string;  // 逗号分隔的附加登录域名，可为空
  category: "global" | "cn" | "code" | "media";
};
```

**照抄下面这份清单，不要自己发挥、不要改域名**（域名已经核实过，填错会导致 OAuth 登录过不去）：

### global（国际通用）

| name | shortName | entryUrl | allowedHosts |
|---|---|---|---|
| ChatGPT | GPT | https://chatgpt.com/ | auth.openai.com, openai.com |
| Claude | Claude | https://claude.ai/ | accounts.google.com |
| Gemini | Gemini | https://gemini.google.com/ | accounts.google.com |
| Grok | Grok | https://grok.com/ | x.ai, accounts.x.ai |
| Copilot | Copilot | https://copilot.microsoft.com/ | login.microsoftonline.com, login.live.com |
| Perplexity | Perplexity | https://www.perplexity.ai/ | accounts.google.com |
| Poe | Poe | https://poe.com/ | accounts.google.com |
| Mistral | Mistral | https://chat.mistral.ai/ | |
| Meta AI | Meta | https://www.meta.ai/ | |
| You.com | You | https://you.com/ | accounts.google.com |

### cn（国内）

| name | shortName | entryUrl | allowedHosts |
|---|---|---|---|
| DeepSeek | DS | https://chat.deepseek.com/ | |
| Kimi | Kimi | https://kimi.moonshot.cn/ | kimi.com |
| 千问 Qwen | 千问 | https://qwen.ai/ | accounts.google.com |
| 智谱清言 | 清言 | https://chatglm.cn/ | |
| 文心一言 | 文心 | https://yiyan.baidu.com/ | passport.baidu.com |
| 讯飞星火 | 星火 | https://xinghuo.xfyun.cn/ | |
| 腾讯元宝 | 元宝 | https://yuanbao.tencent.com/ | |
| 海螺 AI | 海螺 | https://hailuoai.com/ | |
| 秘塔 AI 搜索 | 秘塔 | https://metaso.cn/ | |
| 跃问 | 跃问 | https://yuewen.cn/ | |

### code（编程向）

| name | shortName | entryUrl | allowedHosts |
|---|---|---|---|
| GitHub Copilot | Copilot | https://github.com/copilot | github.com |
| Cursor | Cursor | https://cursor.com/ | accounts.google.com, github.com |
| v0 | v0 | https://v0.app/ | |
| Bolt | Bolt | https://bolt.new/ | |
| Replit | Replit | https://replit.com/ | accounts.google.com, github.com |

### media（图像 / 视频）

| name | shortName | entryUrl | allowedHosts |
|---|---|---|---|
| Midjourney | MJ | https://www.midjourney.com/ | accounts.google.com |
| 即梦 | 即梦 | https://jimeng.jianying.com/ | |
| 可灵 | 可灵 | https://klingai.com/ | |

> 原来那 6 个（ChatGPT / Claude / Gemini / DeepSeek / Kimi / Grok）**名字和域名保持一模一样**，不要改名，
> 否则已有的自定义站点会出现同名不一致。

## 二、界面：分组 + 搜索

改 `main.ts:8519` 那一段渲染（自定义站点弹窗里的预设区）：

1. **一行分类切换**：全部 / 国际 / 国内 / 编程 / 图像。默认「全部」。
2. **一个搜索框**：按 `name` / `shortName` 做大小写不敏感的子串过滤，输入时实时过滤。
3. **预设按钮**：按当前分类 + 搜索词过滤后渲染，保持现有 `data-custom-site-preset` 的交互方式不变
   （点一下仍然是填充下面那四个输入框，用户还能改）。
4. 过滤后为空时显示一行提示「没有匹配的预设，可以直接在下面手动填写」。

样式加在 `src/antumi.css` 里（现在已经有 `.custom-site-presets` / `.preset-chip`，在其基础上扩展，
不要破坏现有外观；深色主题要一起看）。

**不要动下面那四个手动输入框和「+ 添加自定义站点」按钮**，它们的行为保持不变。

## 三、文案

新增的中文文案必须同步补 `src/locales/en.ts`（分类名、搜索框 placeholder、空状态提示）。
预设里的 `name` / `shortName` 是产品名，**不需要翻译**。

## 边界

- 只允许改：`src/main.ts`、`src/antumi.css`、`src/locales/en.ts`
- **不要改任何 Rust 文件**（`add_custom_provider` 已经能接受任意 name/url/hosts，不用动）
- 不要 git commit / push / build
- 不要新增 Tauri 命令
- 不要改 `isAccountGroupEligible`、群聊、代理相关的任何逻辑

## 验证（必须真跑）

```bash
export PATH="$HOME/.nvm/versions/node/v26.15.0/bin:$PATH"
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use v26.15.0
NODE_ENV=development npx tsc --noEmit
NODE_ENV=development npx vite build
```

基线：tsc **0 错误**。

另外自查（写进报告）：

- 预设总数 = 25
- 每条 `entryUrl` 都以 `https://` 开头
- 原有 6 条的 `name` / `entryUrl` 与改动前**逐字相同**（可以用 `git diff` 自己核对）
- 四个分类都有条目，且没有条目的 category 值

## 报告格式（严格照抄）

```
## 改了哪些文件
（每行：路径 — 改了什么）
## 预设清单核对
- 总数：N
- 各分类条数：global=N / cn=N / code=N / media=N
- 原有 6 条是否逐字未变：是/否（贴出 git diff 相关行）
## 界面
（3~5 行：分类切换、搜索、空状态的实现方式）
## 验证结果
tsc: <通过/失败 + 错误数>
vite build: <通过/失败 + 关键输出>
## 未完成 / 风险
（没有就写「无」）
```
