/**
 * UI 靶场数据源（仅 gallery 模式使用，不参与正式构建）
 *
 * 目标：一份覆盖度够高的 ManagerSnapshot，让真实 render() 把所有
 * 界面状态都排出来 —— 空态、有数据、额度健康/告警/耗尽、掉线、
 * 群聊流式中/完成、冲突、公告、代理池、笔记、外部成员。
 *
 * 改这个文件不会影响 App 行为；只在 `npm run gallery` 里生效。
 */

import type {
  AccountRecord,
  CueDirectChatRecord,
  ExternalAgentRecord,
  GroupChatRecord,
  ManagerSnapshot,
  NoteRecord,
  ProviderInfo,
  ProxyPool,
} from "../../types";

const BASE = Date.UTC(2026, 11, 14, 1, 30, 0); // 2026-12-14 09:30 CST
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const providers: ProviderInfo[] = [
  {
    id: "muse",
    name: "Muse · Meta",
    shortName: "Muse",
    enabled: true,
    statusText: "已连接",
    entryUrl: "https://muse.meta.com/",
    homepageUrl: "https://muse.meta.com/",
    callbackOrigins: [],
    verifiedMethods: ["email"],
  },
  {
    id: "hark",
    name: "Hark",
    shortName: "Hark",
    enabled: true,
    statusText: "已连接",
    entryUrl: "https://hark.com/",
    homepageUrl: "https://hark.com/",
    callbackOrigins: [],
    verifiedMethods: ["email"],
  },
  {
    id: "cue",
    name: "Cue",
    shortName: "Cue",
    enabled: true,
    statusText: "已连接",
    entryUrl: "https://cue.im/",
    homepageUrl: "https://cue.im/",
    callbackOrigins: [],
    verifiedMethods: ["google"],
  },
  {
    id: "xiaodou",
    name: "小豆",
    shortName: "小豆",
    enabled: true,
    statusText: "已连接",
    entryUrl: "https://www.doubao.com/chat/",
    homepageUrl: "https://www.doubao.com/",
    callbackOrigins: [],
    verifiedMethods: ["phone", "qr"],
  },
  {
    id: "dot",
    name: "ChatGPT · Dot",
    shortName: "Dot",
    enabled: true,
    statusText: "已连接",
    entryUrl: "https://chatgpt.com/",
    homepageUrl: "https://chatgpt.com/",
    callbackOrigins: [],
    verifiedMethods: ["oauth"],
  },
];

function account(
  providerId: string,
  uuid: string,
  alias: string,
  patch: Partial<AccountRecord> = {}
): AccountRecord {
  return {
    providerId,
    uuid,
    alias,
    createdAtMs: BASE - 21 * DAY,
    autoAlias: false,
    proxyUrl: null,
    proxyViaRelay: false,
    proxyPoolId: null,
    proxyPoolNodeId: null,
    proxySessionNonce: null,
    timezone: "Asia/Shanghai",
    avatarUrl: null,
    quotaText: null,
    quotaPercent: null,
    quotaDetail: null,
    authState: "authenticated",
    cookieExpiresAtMs: BASE + 26 * DAY,
    cookieSessionOnly: false,
    ...patch,
  };
}

const accounts: AccountRecord[] = [
  account("muse", "muse-main", "Muse · 主力", {
    quotaText: "108 / 120",
    quotaPercent: 90,
    quotaDetail: {
      planLabel: "额度",
      planValue: "108 / 120",
      planSubtext: "16:00 重置",
      planUsedPercent: 90,
      extraLabel: "额外",
      extraValue: "0 / 40",
      extraSubtext: "本月",
      extraUsedPercent: 0,
    },
  }),
  account("muse", "muse-backup", "Muse · 备用", {
    lightweightChat: true,
    quotaText: "22 / 120",
    quotaPercent: 18,
    quotaDetail: {
      planLabel: "额度",
      planValue: "22 / 120",
      planSubtext: "16:00 重置",
      planUsedPercent: 18,
      extraLabel: "额外",
      extraValue: "12 / 40",
      extraSubtext: "本月",
      extraUsedPercent: 30,
    },
  }),
  account("hark", "hark-main", "Hark · 正常", {
    quotaText: "4 / 120",
    quotaPercent: 3,
    quotaDetail: {
      planLabel: "每日",
      planValue: "4 / 120",
      planSubtext: "次日 00:00 重置",
      planUsedPercent: 3,
      extraLabel: "每月",
      extraValue: "310 / 1200",
      extraSubtext: "12 天后重置",
      extraUsedPercent: 26,
    },
  }),
  account("cue", "cue-pool", "Cue · 轮换池", {
    quotaText: "限流中",
    quotaPercent: 0,
    quotaDetail: {
      planLabel: "积分",
      planValue: "0 / 200",
      planSubtext: "14:00 恢复",
      planUsedPercent: 100,
      extraLabel: "额外积分",
      extraValue: "0",
      extraSubtext: null,
      extraUsedPercent: 100,
    },
  }),
  account("cue", "cue-work", "Cue · 工作号", {
    quotaText: "168 / 200",
    quotaPercent: 84,
    proxyUrl: "socks5://127.0.0.1:7891",
    proxyPoolId: "pool-hk",
  }),
  account("xiaodou", "xd-main", "小豆 · 问答", {
    quotaText: "充足",
    quotaPercent: 62,
    lightweightChat: true,
  }),
  account("xiaodou", "xd-second", "小豆 · 备用", {
    authState: "logged_out",
    quotaText: null,
    quotaPercent: null,
    cookieExpiresAtMs: BASE - 2 * HOUR,
  }),
  account("dot", "dot-main", "Dot · 巡检", {
    quotaText: "5h 剩 42% · 周 剩 71%",
    quotaPercent: 58,
    quotaDetail: {
      planLabel: "5 小时",
      planValue: "58% 剩余",
      planSubtext: "12:40 恢复",
      planUsedPercent: 42,
      extraLabel: "Credits",
      extraValue: "118",
      extraSubtext: "本周",
      extraUsedPercent: 29,
    },
  }),
];

const groups: GroupChatRecord[] = [
  {
    id: "grp-product",
    name: "产品讨论群",
    members: [
      { providerId: "muse", uuid: "muse-main" },
      { providerId: "cue", uuid: "cue-pool" },
      { providerId: "xiaodou", uuid: "xd-main" },
    ],
    createdAtMs: BASE - 6 * DAY,
    sharedContext: "本轮讨论「叠号 0.9.39 的 UI 重构范围」。统一使用简体中文，结论优先。",
    sharedSkills: [],
    memberRoles: [
      {
        member: { providerId: "cue", uuid: "cue-pool" },
        role: "视觉评审",
        cueAgentUid: null,
      },
    ],
    workflowMode: "review",
    maxRelayHops: 2,
    commander: null,
    crossMemberContext: true,
    messages: [
      {
        id: "m1",
        role: "user",
        sender: null,
        senderName: "我",
        content: "先定一件事：这次只做「让设计系统能落地」，不做视觉翻新。你们各自说说最先该动哪。",
        createdAtMs: BASE - 3 * HOUR,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "m2",
        role: "assistant",
        sender: { providerId: "muse", uuid: "muse-main" },
        senderName: "Muse · 主力",
        content:
          "先补 8 个无兜底的 `var()`。这不是风格问题，是整条声明失效 —— 边框直接不存在，任何视觉方案都会在这批位置漏气。",
        createdAtMs: BASE - 3 * HOUR + 2 * MIN,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "m3",
        role: "assistant",
        sender: { providerId: "cue", uuid: "cue-pool" },
        senderName: "Cue · 轮换池",
        content:
          "我不同意先动 CSS。65 个 render 里同一个列表行写了五遍，先合并成一个原语，否则这次改完下次还得改五遍。",
        createdAtMs: BASE - 3 * HOUR + 4 * MIN,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "m4",
        role: "assistant",
        sender: { providerId: "xiaodou", uuid: "xd-main" },
        senderName: "小豆 · 问答",
        content: "",
        createdAtMs: BASE - 2 * HOUR,
        status: "streaming",
        targets: [],
        error: null,
      },
    ],
  },
  {
    id: "grp-aftersale",
    name: "售后值守群",
    members: [
      { providerId: "hark", uuid: "hark-main" },
      { providerId: "dot", uuid: "dot-main" },
    ],
    createdAtMs: BASE - 30 * DAY,
    sharedContext: "",
    sharedSkills: [],
    memberRoles: [],
    workflowMode: "parallel",
    maxRelayHops: 1,
    commander: null,
    crossMemberContext: false,
    messages: [
      {
        id: "a1",
        role: "user",
        sender: null,
        senderName: "我",
        content: "今晚的值守记录按老格式归档，别动模板。",
        createdAtMs: BASE - 26 * HOUR,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "a2",
        role: "assistant",
        sender: { providerId: "dot", uuid: "dot-main" },
        senderName: "Dot · 巡检",
        content: "已归档 3 条，模板未改动。",
        createdAtMs: BASE - 25 * HOUR,
        status: "done",
        targets: [],
        error: null,
      },
    ],
  },
];

const externalAgents: ExternalAgentRecord[] = [
  {
    id: "ext-gpt",
    kind: "openai_api",
    name: "GPT-4o · API",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-live-gallery-not-imported",
    model: "gpt-4o",
    command: "",
    args: [],
    workdir: null,
    createdAtMs: BASE - 40 * DAY,
    providerPreset: "openai",
    supportsVision: true,
  },
  {
    id: "ext-codex",
    kind: "local_cli",
    name: "codex-cli",
    baseUrl: "",
    apiKey: "",
    model: "",
    command: "codex",
    args: ["exec", "--json"],
    workdir: "C:\\Users\\Administrator\\code",
    createdAtMs: BASE - 12 * DAY,
  },
];

const notes: NoteRecord[] = [
  {
    id: "note-1",
    title: "UI 重构 · 决策记录",
    content:
      "1. 不换框架，React/Vue 重写等于重开。\n2. 新规则只能进 token 层，不许第 4 个 CSS 文件。\n3. 字号阶梯只给新规则用，不批量替换 360 处。",
    tags: ["设计", "重构"],
    pinned: true,
    sourceLabel: "手动",
    createdAtMs: BASE - 2 * DAY,
    updatedAtMs: BASE - 40 * MIN,
  },
  {
    id: "note-2",
    title: "0.9.39 待办",
    content: "- 补 8 个未定义变量\n- 删 ui-refactor.css\n- 列表行原语\n- 额度条改数据条",
    tags: ["待办"],
    pinned: false,
    sourceLabel: null,
    createdAtMs: BASE - 5 * DAY,
    updatedAtMs: BASE - 5 * DAY,
  },
  {
    id: "note-3",
    title: "代理池测速口径",
    content: "按目标平台入口测，不按 google.com 测 —— 后者好看但没用。",
    tags: ["网络"],
    pinned: false,
    sourceLabel: "Cue · 轮换池",
    createdAtMs: BASE - 9 * DAY,
    updatedAtMs: BASE - 9 * DAY,
  },
];

const proxyPools: ProxyPool[] = [
  {
    id: "pool-hk",
    name: "香港 · 落地",
    proxies: [],
    timezone: "Asia/Shanghai",
    subscriptionUrl: "https://example.com/sub",
    subscriptionNodes: [],
    subscriptionUpdatedAtMs: BASE - 1 * DAY,
    bypassTun: true,
    dynamicRotating: false,
  },
  {
    id: "pool-us",
    name: "美国 · 备用",
    proxies: ["socks5://127.0.0.1:7891"],
    timezone: "America/Los_Angeles",
    subscriptionUrl: null,
    subscriptionNodes: [],
    subscriptionUpdatedAtMs: null,
    bypassTun: false,
    dynamicRotating: true,
  },
];

const cueDirectChats: CueDirectChatRecord[] = [
  {
    providerId: "cue",
    accountUuid: "cue-work",
    threadUrl: null,
    activeTopicId: "topic-1",
    activeTopicTitle: "UI 重构 · 结构债",
    archivedTopics: [],
    messages: [
      {
        id: "c1",
        role: "user",
        sender: null,
        senderName: "我",
        content: "靶场已经能跑真实渲染了，下一步先拍清单还是先定 token？",
        createdAtMs: BASE - 4 * HOUR,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "c2",
        role: "assistant",
        sender: { providerId: "cue", uuid: "cue-work" },
        senderName: "Cue · 工作号",
        content:
          "先拍清单。没有基线，后面每一次改动都只能靠嘴说“看起来好多了”，这在家装里叫没放线就贴砖。",
        createdAtMs: BASE - 4 * HOUR + 40_000,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "c3",
        role: "user",
        sender: null,
        senderName: "我",
        content: "那 8 个空壳变量算哪一步？",
        createdAtMs: BASE - 3 * HOUR,
        status: "done",
        targets: [],
        error: null,
      },
      {
        id: "c4",
        role: "assistant",
        sender: { providerId: "cue", uuid: "cue-work" },
        senderName: "Cue · 工作号",
        content:
          "算第 0 步。它们让 border/background 整条失效，任何视觉方案都会在 4050–4528 这一段漏气 —— 先补兜底，再谈好看。",
        createdAtMs: BASE - 3 * HOUR + 25_000,
        status: "streaming",
        targets: [],
        error: null,
      },
    ],
  },
];

export interface FixtureOptions {
  /** web: 网页 WebView 舞台（靶场内挂载区为空） · native: 原生协议对话 · group: 群聊 · loading: 首屏加载态 */
  stage?: "web" | "native" | "group" | "loading";
}

export function buildFixture(platform: string, options: FixtureOptions = {}): ManagerSnapshot {
  const stage = options.stage ?? "web";
  const activeAccount =
    stage === "native"
      ? { providerId: "cue", uuid: "cue-work" }
      : { providerId: "muse", uuid: "muse-main" };
  return {
    platform,
    providers,
    accounts,
    selectedProviderId: activeAccount.providerId,
    activeAccount,
    switchingAccount: stage === "loading" ? { providerId: "muse", uuid: "muse-main" } : null,
    warmAccounts: [
      activeAccount,
      { providerId: "hark", uuid: "hark-main" },
      { providerId: "cue", uuid: "cue-pool" },
      { providerId: "xiaodou", uuid: "xd-main" },
    ],
    lastCommitted: activeAccount,
    pendingCleanup: [],
    conflicts: [],
    notice: null,
    modalActive: false,
    settings: {
      minimizeToTray: true,
      globalShortcut: "CommandOrControl+Shift+M",
      autoApprove: true,
      isolateSameProxyKeepAlive: false,
      maxWarmDesktopViews: 10,
      idleReclaimMins: 30,
      silentSyncIntervalMins: 15,
      enableProtocolTransport: true,
      uiZoomPercent: 100,
      downloadDirectory: "C:\\Users\\Administrator\\Downloads",
      replyNotificationEnabled: true,
      replySoundEnabled: true,
      replySoundPreset: "crystal",
      replySoundVolume: 85,
      replySoundCustomName: null,
      replySoundCustomDataUrl: null,
      notifyOnlyWhenBackground: false,
      aiNoteAccessEnabled: true,
      cueLoginMode: "isolated:default",
      imChannels: [],
      mcpServers: [],
      providerOrder: ["muse", "hark", "cue", "xiaodou", "dot"],
    },
    globalShortcutActive: true,
    globalShortcutError: null,
    groupChats: groups,
    activeGroupId: stage === "group" ? "grp-product" : null,
    externalAgents,
    cueDirectChats,
    proxyPools,
    accountErrors: [],
    cueBrowserWaitingUuid: null,
    harkBrowserWaitingUuid: null,
    dotBrowserWaitingUuid: null,
    dotOauthAuthorizeUrl: null,
    officialRelayUrl: "https://sync.ldjx7.qzz.io",
    protocolCaptureEnabled: false,
    customProviders: [],
    promptTemplates: [],
    notes,
    localDeviceId: "dev-gallery",
    localDeviceName: "UI 靶场",
    remoteHosts: [],
  };
}
