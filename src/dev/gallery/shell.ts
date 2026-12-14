/**
 * UI 靶场外壳：只做「换视角」，不碰 App 的任何代码。
 * 主题 / 缩放 / 宽度全部作用在 iframe 内部的真实文档上，
 * 所以看到的永远是线上那条 CSS 级联。
 */

type Theme = "light" | "dark";
type Platform = "windows" | "ios";
type Stage = "web" | "native" | "group" | "loading";

interface ViewState {
  theme: Theme;
  platform: Platform;
  stage: Stage;
  width: number;
  zoom: number;
}

const iframe = document.querySelector<HTMLIFrameElement>("#stage");
const frame = document.querySelector<HTMLElement>("#frame");
const viewport = document.querySelector<HTMLElement>("#viewport");
const metaSize = document.querySelector<HTMLElement>("#meta-size");

if (!iframe || !frame || !viewport || !metaSize) {
  throw new Error("gallery shell: 缺少必要节点");
}

const stage: HTMLIFrameElement = iframe;
const frameEl: HTMLElement = frame;
const viewportEl: HTMLElement = viewport;
const metaEl: HTMLElement = metaSize;

const state: ViewState = {
  theme: "light",
  platform: "windows",
  stage: "web",
  width: 1440,
  zoom: 1,
};

// 允许用 query 直接指定视角，截图脚本和分享链接都靠这个：
//   /gallery.html?theme=dark&stage=group&width=1120&zoom=1.1&platform=ios
(function hydrateFromQuery() {
  const q = new URLSearchParams(window.location.search);
  if (q.get("theme") === "dark") state.theme = "dark";
  if (q.get("platform") === "ios") state.platform = "ios";
  const stage = q.get("stage");
  if (stage === "native" || stage === "group" || stage === "loading" || stage === "web") {
    state.stage = stage;
  }
  const width = Number(q.get("width"));
  if (Number.isFinite(width) && width >= 320) state.width = width;
  const zoom = Number(q.get("zoom"));
  if (Number.isFinite(zoom) && zoom > 0) state.zoom = zoom;
  // iframe 初始 src 写死在 HTML 里，这里按 query 纠正一次
  patchIframeSrc();
})();

function patchIframeSrc(): void {
  if (!iframe) return;
  const want = appUrl();
  if (iframe.getAttribute("src") === want) return;
  iframe.setAttribute("src", want);
}

function appUrl(): string {
  const url = new URL("/index.html", window.location.origin);
  url.searchParams.set("gallery", "1");
  url.searchParams.set("stage", state.stage);
  if (state.platform !== "windows") {
    url.searchParams.set("platform", state.platform);
  }
  return url.pathname + url.search;
}

function syncPressed(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-role="stage"] button').forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.stage === state.stage));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-role="theme"] button').forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.theme === state.theme));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-role="platform"] button').forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.platform === state.platform));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-role="width"] button').forEach((btn) => {
    btn.setAttribute("aria-pressed", String(Number(btn.dataset.width) === state.width));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-role="zoom"] button').forEach((btn) => {
    btn.setAttribute("aria-pressed", String(Number(btn.dataset.zoom) === state.zoom));
  });
}

function applyToApp(): void {
  frameEl.style.width = `${Math.min(state.width, viewportEl.clientWidth - 28)}px`;

  const doc = stage.contentDocument;
  if (!doc) return;

  // 主题：直接改 :root[data-theme]，走的就是线上那条变量级联
  doc.documentElement.dataset.theme = state.theme;
  try {
    window.localStorage.setItem("maam_theme_mode", state.theme);
  } catch {
    // 忽略隐私模式下的写入失败
  }

  // 缩放：Tauri 里是 WebView 缩放，浏览器里用 body zoom 逼近同一观感
  doc.body.style.zoom = String(state.zoom);

  metaEl.textContent = `${state.width} × ${frameEl.clientHeight} · ${state.zoom * 100}%`;
}

function reloadApp(): void {
  stage.src = appUrl();
}

document.querySelectorAll<HTMLButtonElement>("[data-stage]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const next = btn.dataset.stage;
    state.stage =
      next === "native" || next === "group" || next === "loading" ? next : "web";
    syncPressed();
    reloadApp();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.theme = btn.dataset.theme === "dark" ? "dark" : "light";
    syncPressed();
    applyToApp();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-platform]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.platform = btn.dataset.platform === "ios" ? "ios" : "windows";
    syncPressed();
    reloadApp();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-width]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.width = Number(btn.dataset.width) || 1440;
    syncPressed();
    applyToApp();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-zoom]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.zoom = Number(btn.dataset.zoom) || 1;
    syncPressed();
    applyToApp();
  });
});

stage.addEventListener("load", () => {
  // iframe 重新载入后，主题与缩放要在文档就绪后重新压一次
  window.setTimeout(applyToApp, 60);
});

window.addEventListener("resize", () => {
  applyToApp();
});

syncPressed();
applyToApp();

