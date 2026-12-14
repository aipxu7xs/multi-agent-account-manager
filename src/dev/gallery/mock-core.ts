/**
 * gallery 专用的 `@tauri-apps/api/core` 替身。
 *
 * 通过 vite.gallery.config.ts 的 alias 顶掉真实 invoke，
 * 让 src/main.ts 在普通浏览器里跑完整渲染 —— 不复制 DOM、不改业务代码，
 * 靶场看到的就是 App 本身。
 *
 * 只实现「读状态 + 导航」这几个命令；写入类命令一律空成功，
 * 因为靶场不需要真的落盘。
 */

import type { ManagerSnapshot } from "../../types";
import { buildFixture } from "./fixture";

const params = new URLSearchParams(window.location.search);
const platform = params.get("platform") || "windows";
const stageParam = params.get("stage");
const stage =
  stageParam === "native" || stageParam === "group" || stageParam === "loading"
    ? stageParam
    : "web";

// 截图脚本用 ?theme= 传主题，必须在 bootstrap 读 localStorage 之前落好，
// 否则会先画一帧系统主题再跳变。
const themeParam = params.get("theme");
if (themeParam === "light" || themeParam === "dark") {
  window.localStorage.setItem("maam_theme_mode", themeParam);
}

const snapshot: ManagerSnapshot = buildFixture(platform, { stage });

// 靶场提示：原生 WebView 挂载区在浏览器里是空的，标一下避免误判为样式缺失。
// 只作用于 gallery 模式，正式构建不会加载本文件。
function markMountHole(): void {
  if (document.getElementById("gallery-mount-hint")) return;
  const style = document.createElement("style");
  style.id = "gallery-mount-hint";
  style.textContent = `
    .wx-webview-mount-hole::after {
      content: "原生 WebView 挂载区 · 靶场内为空";
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font: 11px/1.5 ui-sans-serif, sans-serif;
      letter-spacing: 0.02em;
      color: color-mix(in srgb, currentColor 32%, transparent);
      pointer-events: none;
    }
  `;
  document.head.appendChild(style);
}

window.requestAnimationFrame(() => {
  window.setTimeout(markMountHole, 200);
});

/**
 * 靶场报错条：渲染期抛错时直接画在画面顶部。
 * 截图即是证据 —— 不用连 DevTools 也能看出"这一版是不是画挂了"。
 */
function installErrorBadge(): void {
  const fail = (label: string, detail: string): void => {
    const bar = document.createElement("div");
    bar.id = "gallery-error-bar";
    bar.textContent = `${label}：${detail.slice(0, 240)}`;
    bar.style.cssText = [
      "position:fixed",
      "left:0",
      "right:0",
      "top:0",
      "z-index:2147483647",
      "padding:6px 10px",
      "background:#c0392b",
      "color:#fff",
      "font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace",
      "white-space:pre-wrap",
      "pointer-events:none",
    ].join(";");
    document.body.appendChild(bar);
  };

  window.addEventListener("error", (e) => {
    fail("渲染异常", e.message || String(e.error));
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason as { message?: string } | string;
    fail("未捕获 Promise", typeof reason === "string" ? reason : (reason?.message ?? "unknown"));
  });
}

installErrorBadge();

/** ?debug=1 时在左下角显示 mock 侧的真实状态，排查「渲染出来和预期不一致」用 */
if (params.get("debug") === "1") {
  window.setTimeout(() => {
    const chip = document.createElement("div");
    const acc = snapshot.activeAccount;
    chip.textContent = [
      `stage=${stage}`,
      `provider=${snapshot.selectedProviderId}`,
      `active=${acc ? `${acc.providerId}/${acc.uuid}` : "null"}`,
      `group=${snapshot.activeGroupId ?? "null"}`,
      `platform=${snapshot.platform}`,
    ].join("  ·  ");
    chip.style.cssText = [
      "position:fixed",
      "left:8px",
      "bottom:38px",
      "z-index:2147483646",
      "padding:3px 7px",
      "border-radius:5px",
      "background:#111",
      "color:#9ef",
      "font:10px/1.5 ui-monospace,Consolas,monospace",
      "pointer-events:none",
    ].join(";");
    document.body.appendChild(chip);
  }, 400);
}

function firstAccountOf(providerId: string) {
  return snapshot.accounts.find((a) => a.providerId === providerId) ?? null;
}

export async function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const reply = (value: unknown): T => value as T;

  switch (cmd) {
    case "get_manager_state":
      return reply(snapshot);

    case "set_modal_active":
      return reply(snapshot);

    case "set_ui_zoom": {
      const percent = Number(args.percent ?? args.uiZoomPercent ?? 100);
      snapshot.settings.uiZoomPercent = Number.isFinite(percent) ? percent : 100;
      return reply(snapshot);
    }

    case "select_provider": {
      const providerId = String(args.providerId ?? snapshot.selectedProviderId);
      snapshot.selectedProviderId = providerId;
      const target = firstAccountOf(providerId);
      snapshot.activeAccount = target ? { providerId: target.providerId, uuid: target.uuid } : null;
      snapshot.activeGroupId = null;
      return reply(snapshot);
    }

    case "switch_account": {
      const providerId = String(args.providerId ?? "");
      const uuid = String(args.uuid ?? "");
      snapshot.activeAccount = providerId && uuid ? { providerId, uuid } : null;
      snapshot.selectedProviderId = providerId || snapshot.selectedProviderId;
      snapshot.activeGroupId = null;
      return reply(snapshot);
    }

    case "select_group_chat": {
      const groupId = String(args.groupId ?? "");
      snapshot.activeGroupId = groupId || null;
      return reply(snapshot);
    }

    case "get_im_channel_statuses":
      return reply([]);

    case "plugin_market_categories":
      return reply([]);

    case "dsh_plugins_status":
      return reply({
        profiles: [],
        activeProfile: "default",
        runtime: null,
        message: "靶场模式",
      });

    default:
      // 其余命令（保存设置、刷新额度、审批、上传…）在靶场里统一空成功，
      // 避免 unhandled rejection 打断渲染链。
      return reply(null);
  }
}

export function convertFileSrc(path: string): string {
  return path;
}
