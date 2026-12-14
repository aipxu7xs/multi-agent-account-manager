# UI-AUDIT — main.ts / 样式三层 只读审计

> 只读审计，未改任何文件。数据由 TypeScript AST（精确边界）+ 正则统计得出。
> 采样时间 2026-12-14。基线：`tsc --noEmit` = 0。

---

## 0. 先纠正 CONTEXT.md 的过时数字

CONTEXT.md 记的行数与实测不符，后续拆分按实测走：

| 文件 | CONTEXT 记 | 实测 | 差 |
|---|---:|---:|---:|
| src/main.ts | 23593 | **24670** | +1077 |
| src/styles.css | 10591 | **12239** | +1648 |
| src/ui-refactor.css | 390 | **424** | +34 |
| src-tauri/src/session_manager.rs | 38838 | **40524** | +1686 |

main.ts 函数总数 **315**；`render*` 声明 **65**（含总装 `render()` 本身，组件渲染 64 个）。

---

## 1. `render*` 清单（名称 / 行区间 / 行数 / 职责）

按源码顺序。行区间为 AST 精确起止。

| # | 函数 | 行区间 | 行数 | 职责 |
|---:|---|---:|---:|---|
| 1 | renderPdfPagesFromBytes | 574–641 | 68 | PDF 字节流 → 分页预览 DOM |
| 2 | renderPdfPagesFromBase64 | 643–650 | 8 | base64 PDF → 转调 #1 |
| 3 | renderPdfPagesFromUrl | 652–666 | 15 | URL PDF 预览 |
| 4 | renderComposerAttachTray | 1078–1124 | 47 | 输入框附件托盘（图片卡/文件卡/删除钮） |
| 5 | renderMessageMediaHtml | 1126–1272 | 147 | 消息内媒体（图片/文件/PDF）分发渲染 |
| 6 | renderUnreadBadgeHtml | 1381–1384 | 4 | 未读徽标（可带附加 class） |
| 7 | renderCueLoginModePicker | 2592–2665 | 74 | Cue 登录模式选择器（含折叠态） |
| 8 | renderDesktopNoticeToast | 3059–3071 | 13 | 顶部通知 toast |
| 9 | renderPresencePip | 3179–3196 | 18 | 在线状态圆点 |
| 10 | renderSidebarQuotaStrip | 3354–3371 | 18 | 侧栏额度条 |
| 11 | renderGroupAvatarGrid | 3483–3519 | 37 | 群头像九宫格（空态/单元） |
| 12 | renderAppLogoSvg | 3537–3539 | 3 | App logo SVG |
| 13 | renderDesktopWindowBrand | 3741–3748 | 8 | 窗口品牌头 |
| 14 | renderDesktopStatusbar | 3750–3770 | 21 | 桌面状态栏（chip/估算/按钮） |
| 15 | renderDesktopLeftRail | 3772–3847 | 76 | 桌面左导航 rail |
| 16 | renderDesktopPaneToggleGroup | 3849–3862 | 14 | 面板切换按钮组 |
| 17 | renderDesktopQuickMenu | 3864–3908 | 45 | 桌面「+」快捷菜单 |
| 18 | renderChatPlatformFilterBar | 4007–4029 | 23 | 平台过滤胶囊条 |
| 19 | renderDesktopChatsTab | 4031–4307 | 277 | 桌面会话列表 |
| 20 | renderDesktopContactsTab | 4309–4600 | 292 | 桌面联系人（分组折叠） |
| 21 | renderDesktopPoolsTab | 4602–4699 | 98 | 桌面进程池 |
| 22 | renderDesktopNotesTab | 4701–4759 | 59 | 桌面笔记列表 |
| 23 | renderDshPluginLogHtml | 4917–4938 | 22 | DSH 插件日志 |
| 24 | renderPluginMarketView | 5057–5131 | 75 | 插件市场 |
| 25 | renderDshPluginViewSwitch | 5155–5160 | 6 | 插件视图切换页签 |
| 26 | renderDesktopPluginsTab | 5162–5238 | 77 | 桌面插件列表 |
| 27 | renderSplitMenu | 5444–5466 | 23 | 分屏菜单 |
| 28 | renderDshWebCard | 5491–5532 | 42 | DSH Web 卡 |
| 29 | renderDshBridgeCard | 5534–5593 | 60 | DSH 桥卡（命令/配置块） |
| 30 | renderDesktopPluginsStage | 5595–5653 | 59 | 插件舞台 |
| 31 | renderDesktopMiddleColumn | 5655–5699 | 45 | 中列（搜索栏 + 列表滚动 + 分栏把手） |
| 32 | renderDesktopDetailDrawer | 5701–5919 | 219 | 详情抽屉 |
| 33 | renderWindowsCaptionControls | 5921–5930 | 10 | Windows 标题栏按钮 |
| 34 | renderDesktopStageArea | 5932–6038 | 107 | 桌面舞台区（模式切换） |
| 35 | renderUserAvatarHtml | 6135–6137 | 3 | 当前用户头像 |
| 36 | renderExternalAgentLocationBadges | 6217–6243 | 27 | 外部代理位置徽标 |
| 37 | renderMemberAvatarNode | 6373–6392 | 20 | 成员头像节点 |
| 38 | renderProviderLogo | 6398–6408 | 11 | 服务商 logo |
| 39 | renderCategoryIcon | 6410–6426 | 17 | 分类图标 |
| 40 | renderQuotaDetailPanel | 6729–6776 | 48 | 额度详情面板 |
| 41 | renderAccountMemoryTag | 7074–7079 | 6 | 账号记忆标签 |
| 42 | renderUpdateModal | 7460–7570 | 111 | 更新弹窗 |
| 43 | **renderModal** | **7596–10565** | **2970** | **全部弹窗/设置页（单体债）** |
| 44 | renderAccountRowHtml | 10567–10753 | 187 | 账号行 |
| 45 | renderConflictsHtml | 10755–10773 | 19 | 冲突提示块 |
| 46 | renderMobileQuickMenu | 10775–10792 | 18 | 移动快捷菜单 |
| 47 | renderMobileMessagesTab | 10794–11083 | 290 | 移动消息页 |
| 48 | renderMobileContactsTab | 11085–11297 | 213 | 移动联系人页 |
| 49 | renderMobileMeTab | 11299–11444 | 146 | 移动「我」页 |
| 50 | renderDownloadToast | 11446–11463 | 18 | 下载 toast |
| 51 | renderDesktopControlFloatingBar | 11473–11484 | 12 | 桌面控制浮条 |
| 52 | renderAiNoteActionsHtml | 11611–11690 | 80 | AI 笔记操作行 |
| 53 | renderDirectChatShell | 11695–12014 | 320 | 直聊外壳（空态/时间分隔） |
| 54 | renderExternalDirectStageCard | 12016–12065 | 50 | 外部直聊舞台卡 |
| 55 | renderNativeDirectStageCard | 12067–12506 | 440 | 原生直聊舞台卡（Cue/token） |
| 56 | renderRightStage | 12508–12687 | 180 | 右舞台（占位/进度） |
| 57 | renderPlainTextWithMentions | 12994–13015 | 22 | 纯文本 @ 渲染 |
| 58 | renderInlineMarkdown | 13017–13067 | 51 | 行内 Markdown（code/link） |
| 59 | renderMarkdownBlocks | 13069–13171 | 103 | Markdown 块（标题/表格/hr） |
| 60 | renderMessageTextWithMentions | 13173–13202 | 30 | 消息文本 + 代码块外壳 |
| 61 | renderGroupMessagesHtml | 13348–13612 | 265 | 群消息列表 |
| 62 | renderGroupRightStage | 13614–14118 | 505 | 群右舞台（信息/成员/操作） |
| 63 | **render()** | **14135–14330** | **196** | **总装：移动 shell vs 桌面 shell 两根分支** |
| 64 | renderImChannelsSettingsCard | 23599–23838 | 240 | IM 渠道设置卡 |
| 65 | renderCommandPaletteList | 24366–24401 | 36 | 命令面板列表 |

### 真正的大件不是 render，是 bind

| 函数 | 行区间 | 行数 | 说明 |
|---|---:|---:|---|
| **bindEvents** | **14757–22945** | **8189** | 全部事件绑定，单体债第一 |
| renderModal | 7596–10565 | 2970 | 第二 |
| bootstrap | 22984–23525 | 542 | 启动装配 |
| renderGroupRightStage | 13614–14118 | 505 | 第三大 render |
| renderNativeDirectStageCard | 12067–12506 | 440 | |
| bindGroupMessageRegionEvents | 14334–14755 | 422 | 群消息区事件 |
| renderDirectChatShell | 11695–12014 | 320 | |
| bindImChannelEvents | 23887–24143 | 257 | |

> S1 拆分的真实靶心是 `bindEvents`（8189）+ `renderModal`（2970），合计 11159 行，占全文件 45%。

---

## 2. 样式三层：实际只有两层生效，第三层是孤儿

### 2.1 加载链（实测）

```
main.ts:21  import "./styles.css"      ← 基础层，12239 行
main.ts:22  import "./antumi.css"      ← 覆盖层（ANTUMI PORT LAYER v4），2293 行，第 2 顺位覆盖前者
```

`src/ui-refactor.css`（424 行）**全仓库无任何 import**：vite.config.ts 无 css 入口，src 内除上面两行再无 css import。**当前零生效**。

来源可查：`git log -- src/ui-refactor.css` → commit `5de8e24 UI 重构: 新增 Clear Glass 覆盖层主题 (AgentCompare A 版 · 大胆 Bold)`，此后随 v0.9.7 提交保留，但 import 已被移除/从未接回。

### 2.2 三层体量

| 层 | 文件 | 行数 | 选择器 | `!important` | `@media` | 生效 |
|---|---|---:|---:|---:|---:|---|
| 1 基础 | styles.css | 12239 | 1813 | 4 | 8 | 是 |
| 2 覆盖 | antumi.css | 2293 | 352 | 18 | 3 | 是 |
| 3 孤儿 | ui-refactor.css | 424 | 82 | 98 | 0 | **否** |

### 2.3 冲突点

**(a) styles ∩ antumi（7 个，均为受控覆盖锚点，正常）**

`:root`、`:root[data-theme="dark"]`、`:root[data-theme="dark"] .desktop-shell.wx-desktop`、`.desktop-shell.wx-desktop`、`.custom-site-presets`（另有 @keyframes `from`/`to`）。antumi 靠重定义 `--wx-*` 整套变量做主题，属设计预期。

**(b) styles ∩ ui-refactor（44 个，全部是同一批类的重复覆盖——但因未 import，全是死代码）**

`.wx-rail`、`.wx-rail-btn`、`.wx-rail-btn.active`、`.wx-rail-brand`、`.wx-stage`、`.wx-stage-header`、`.wx-stage-title`、`.wx-stage-quota-pill`、`.wx-stage-route-pill`、`.wx-detail-drawer`、`.wx-drawer-header`、`.wx-drawer-card`、`.wx-chat-row`(+hover/.active)、`.wx-chat-filter-pill`(+.active)、`.wx-search-box/-icon/-input`(+::placeholder)、`.wx-plus-btn`(+hover)、`.wx-quota-bar`、`.wx-composer-toolbar`、`.wx-hdr-btn`(+hover)、`.wx-hdr-presence.online`、`.wx-brand-tag`、`.wx-badge-dot`、`.wx-chat-avatar`、`.wx-rail-util-btn`(+hover)、`.btn.primary`(+hover)、`.workflow-mode-btn`(+.active)、`.workflow-mode-group.compact` 等，加 `:root`、`body`。

**(c) 同文件内重复声明**

- styles.css：41 个选择器被重复声明（多出 46 段）。可信样例：`.wx-drawer-corner-btn` ×3（8801 / 8818 / 8831）；`.copy-cookie-icon`、`::before`、`::after` 各 ×2（1370/1374、1380/1389、1380/1395）。
- antumi.css：11 个选择器重复，如 `.desktop-shell.wx-desktop` ×2（53/120）、`.wx-stage-quota-pill.healthy/.warning/.danger` 各 ×2、`.wx-plugin-mini-btn.primary` ×2。
- *注：`:is(:hover,:focus-within)` 内逗号会被拆成伪重复，已剔除，上述为去噪结果。*

**(d) 未定义变量——真实视觉 bug**

styles.css 里 `var(--x)` 用到 16 个从未在任一层定义的变量；其中 **8 个无任何兜底值**，解析为非法 → 该声明整条失效（背景变透明/边框消失）：

| 变量 | 无兜底次数 | 影响属性 |
|---|---:|---|
| `--border-subtle` | 5 | border（4050/4180/4195/4482/4491 等） |
| `--bg-panel` | 3 | background（2632/4206/6372） |
| `--bg-surface` | 2 | background（4196/4231） |
| `--text-primary` | 2 | color（7573 等） |
| `--text-secondary` | 3 | color（2955/3013/3034） |
| `--accent-soft` | 1 | background（2647） |
| `--hover-bg` | 1 | background（4528） |
| `--surface-alt` | 1 | background（4492） |

这批集中在 4050–4528、6073–7573 区间，是一套**半途而废的语义变量改名**（`--bg-*` / `--text-*` / `--surface-*`）留下的空壳——改成了新名字却没定义，而旧名是 `--wx-*`。`--bg-card`、`--bg-rail`、`--text-secondary` 部分有兜底、部分没有，属同一批。

**(e) 同一变量多处不同值**

- `--wx-stage-header-pl`：只在 `antumi.css:97` 定义为 `18px`；但 styles.css 四处兜底互不相同——8751 与 9072 用 `16px`，10363 与 10373 用 `14px`。变量缺失时四处会错位。
- `--primary-soft`：styles.css:17 `rgba(0,100,224,.11)` / styles.css:2719 `rgba(59,130,246,.22)` / antumi.css:92 `var(--accent-bg)` / ui-refactor.css:129 `var(--ant-accent-bg)` —— 四份定义，值不统一。

---

## 3. `isMobilePlatform` 73 处分叉

定义：`main.ts:6048`。全 73 处均在 main.ts，其余文件 0。

### 3.1 按所属函数分布（AST 归类）

| 归属 | 次数 | 行号 |
|---|---:|---|
| 匿名回调（多在 bindEvents 内） | 39 | 2710,4429,7819,14669,14838,14859,15436,15465,15475,15588,16107,16215,16274,16946,19164,19914,19996,21398,21403,21427,21827,22116,22145,22886,22904,22934,23089,23115,23130,23137,23162,23172,23261,23447,23493,23519,23540,24296,24624 |
| renderModal | 8 | 7797,8133,8680,8721,9130,9568,9678,10459 |
| renderGroupRightStage | 3 | 13755,14091,14109 |
| renderNativeDirectStageCard | 2 | 12077,12162 |
| openBrainModal | 2 | 12734,12774 |
| render（总装） | 2 | 14210,14311 |
| bootstrap | 2 | 23396,23460 |
| activateCommandPaletteAccount | 2 | 24203,24215 |
| renderCueLoginModePicker | 1 | 2594 |
| renderDesktopMiddleColumn | 1 | 5687 |
| renderDesktopDetailDrawer | 1 | 5889 |
| bindEvents | 1 | 20041 |
| 其他单点 | 其余 9 处 | 2674,2707,3387,6175,6193,6211,11489,11715 等 |

**渲染模板层约 22 处，事件/逻辑层约 51 处**——这不是纯样式分支，是行为分支，CSS 手段收不掉。

### 3.2 主要分支类型（收敛时的目标分类）

1. **布局骨架**：桌面三栏（`.desktop-shell.wx-desktop`：rail+middle+stage）↔ 移动单栏（`.mobile-shell.mobile-im-shell.wx-mobile` + `.mobile-bottom-nav`）。总装处 14210/14311 是唯一分叉点。
2. **导航**：桌面 rail 高亮 ↔ 移动底部 tab；群列表浮层 `mobileGroupListOpen`（15465/15475/15588/23162）。
3. **输入区**：附件按钮 title 文案、placeholder 文案、@ 点名行为（14091/14109）。
4. **直聊**：`canSwitchWebView`、`isDesktopBar`（12077/12162）、下载目录 `downloadDirectory`（22145）。
5. **弹窗/设置**：settings 弹窗与 plugins 页签的开关（23540/24296）、命令面板（10459）。
6. **Brain 选择**：`MOBILE_BRAIN_AGENT_ID` ↔ `BUILTIN_BRAIN_AGENT_ID`（21398）。
7. **桌面专属**：悬浮额度气泡（3387）、代理行（5889）、同步按钮（5687）。
8. **通知/事件重绑**：一批 `if (ok && isMobilePlatform(...))` 的回流分支（14669/14859/16107/21403/21827/22886/24215…）。

---

## 4. 硬编码值统计（按文件）

| 文件 | hex 色值 | rgb/rgba | font-size(px 字面) | font-size(var) | padding(px) | margin(px) | radius(px) | 全文件 px 总数 | `!important` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| styles.css | **667** | 337 | **360** | 0 | 340 | 99 | 329 | 2665 | 4 |
| antumi.css | 24 | 26 | 91 | 0 | 81 | 28 | 14 | 510 | 18 |
| ui-refactor.css | 36 | 13 | 18 | 0 | 12 | 1 | 3 | 79 | **98** |
| main.ts（内联） | 14 | 2 | — | — | — | — | — | 11 | — |

要点：**字号 100% 是字面量（0 个 var）**，styles.css 360 处；色值 667 个 hex 无 token 化。

### styles.css 高频色值 Top15

| 次数 | 色值 | 备注 |
|---:|---|---|
| 70 | `#ffffff` | 白，最高频 |
| 27 | `#07c160` | 微信绿（品牌） |
| 22 | `#dc2626` | 红 |
| 22 | `#ef4444` | 红（第二套） |
| 18 | `#f59e0b` | 琥珀 |
| 16 | `#2563eb` | 蓝 |
| 13 | `#d97706` | 琥珀深 |
| 11 | `#fecaca` | 红浅 |
| 11 | `#fa5151` | 红（微信红） |
| 11 | `#b91c1c` | 红深 |
| 11 | `#fca5a5` | 红浅 |
| 10 | `#b45309` | 琥珀深 |
| 10 | `#f8fafc` | 近白 |
| 10 | `#93c5fd` | 蓝浅 |
| 9 | `#111111` | 近黑 |

红色有 5 个近似值（#dc2626/#ef4444/#b91c1c/#fa5151/#fecaca/#fca5a5），是最该合并的一簇。

### 死类（CSS 定义但 TS 从未引用）

共 **75 个**，其中整段 `mock-*`（17 个：mock-av、mock-av-lg、mock-badge、mock-bubble、mock-composer、mock-input-box、mock-meta、mock-msg、mock-row-desc、mock-row-name、mock-row-time、mock-send、mock-stage-primary、mock-thread…）疑似早期原型残留。其余：`alert-critical/-extra/-low`、`cloud-cfg-box`、`column-header`、`cu-settings-box`、`direct-attach-*`(5)、`direct-user-*`(5)、`ext-agents-card`、`ext-header-btn`、`group-attach-kind-pill`、`group-msg-foot/-time`、`group-row-preview`、`group-workflow-btn`、`has-update`、`healthy`、`im-chat-time`、`list-toolbar`、`md-h1~h6`(6)、`mobile-tab-logo`、`mobile-tabs`、`msg-mention`、`native-direct-stage`、`notice-bar/-close`、`pool-pill`、`provider-title/-wrap`、`proxy-pool-trigger`、`rail-*`(8)、`service-rail`、`update-trigger-btn`、`wx-card`、`wx-drawer-member-item/-members`、`wx-mini-quota`、`wx-pane-toggle-floating`、`wx-rail-count-pill/-divider`、`wx-warn-pip`、`wx-wb-cmdk`、`xiaodou-sms-code-row`。

---

## 5. 优先级表

### A. 纯 CSS（不动 TS）

| 序 | 项 | 依据 | 优先级 | 风险 |
|---:|---|---|---|---|
| C1 | 处置孤儿层 `ui-refactor.css`：删除，或正式 import 并接管 | 424 行 / 98 `!important` / 0 生效 / 44 选择器与 styles.css 撞 | **P0** | 删=零风险；import=会立即改变观感，须先截图比对 |
| C2 | 补齐 8 个无兜底未定义变量，收口 16 个未定义变量 | 已知真实视觉 bug（背景/边框/文字色失效） | **P0** | 低：定义为 `--wx-*` 或加兜底即可 |
| C3 | 色值 token 化：667 hex → `--wx-*`，优先红簇与 `#ffffff` | 5 个近似红、白 70 次 | **P1** | 低：只换引用不改值 |
| C4 | 字号阶梯 token 化：360 处 font-size 字面量 | 0 个 var，全靠字面 | **P1** | 中：需先定 6~8 档阶梯再批量替换，分批自测 |
| C5 | 删 75 个死类（含 mock-* 17 个） | TS 全仓零引用 | **P2** | 低：删前 grep 二次确认 |
| C6 | 合并同文件重复声明（`.wx-drawer-corner-btn`×3 等） | 41 个选择器重声明 | **P2** | 低：需核对最后一处生效值 |
| C7 | 统一 `--wx-stage-header-pl` 兜底（14/16→跟 antumi 18） | 四处兜底不一致 | **P2** | 低：会动顶栏留白，需窗口实测 |

### B. 必须动 main.ts

| 序 | 项 | 依据 | 优先级 | 风险 |
|---:|---|---|---|---|
| T1 | 拆 `bindEvents`（8189 行）为按域事件模块 | 占全文件 33% | **P0** | 高：触及全部交互，需每域拆完即回归 |
| T2 | 拆 `renderModal`（2970 行）为 per-modal renderer | 单函数近 3000 行 | **P1** | 中高：modal 状态机集中，须保 scroll/focus 保持逻辑 |
| T3 | 抽 stage 三兄弟（renderGroupRightStage 505 / renderNativeDirectStageCard 440 / renderDirectChatShell 320）为 `stage/` 模块 | 同一舞台职责分散三函数 | **P1** | 中：需先定义统一 stage props |
| T4 | 收敛 73 处 `isMobilePlatform` → 单一 layout descriptor / capabilities 对象 | 22 渲染 + 51 事件分叉 | **P1** | 高：行为分支，改动面广，须逐类迁移+实测 |
| T5 | 拆中件：renderDesktopContactsTab 292 / renderMobileMessagesTab 290 / renderDesktopChatsTab 277 / renderGroupMessagesHtml 265 | 4 个 250+ 行 | **P2** | 中 |

> 建议顺序：C1→C2（先止血，零风险）→ T1/T2（拆债）→ C3/C4（token 化，靠拆分后的小文件更好做）→ C5/C6/C7 → T3/T4/T5。
> T4 依赖 T1/T2 完成后再做，否则在 8189 行的 bindEvents 里迁分叉会二次返工。

---

## 6. 执行器须知（来自实测）

- 改样式只动 styles.css / antumi.css；`ui-refactor.css` 在处置前对它任何修改都无效果。
- `--wx-*` 是活变量；`--bg-*` / `--text-*` / `--surface-*` / `--accent-soft` / `--hover-bg` 是**未定义空壳**，新增样式别再用这批名字，除非同批补定义。
- 大文件仍守「Select-String 定位 → read 窗口」，禁止整文件重写。
