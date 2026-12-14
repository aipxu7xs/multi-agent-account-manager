/**
 * UI 靶场截图器（零依赖，走 Edge/Chrome 自带的 --screenshot）
 *
 *   node scripts/gallery/shot.mjs --url "http://localhost:1421/index.html?gallery=1&stage=web&theme=light" \
 *     --out .gallery-shots/desktop-web-light.png --width 1440 --height 900
 *
 * 为什么不用 CDP：
 *  - 在 CDP 里导航会触发渲染进程交换，旧 session 的 Runtime/Page 命令被静默丢弃，
 *    表现为 evaluate / captureScreenshot 永久挂住（踩过）。
 *  - 自带 --screenshot + --virtual-time-budget 已经把"等到画好"这件事做完了。
 *
 * 唯一必须自己做的是 **杀干净进程树**：只 kill 启动器会留下几十个没收的
 * Chromium 子进程，跑几次就把机器拖到新实例都起不来（也踩过）。
 *
 * 参数：--url --out --width --height --budget（虚拟时间毫秒）--scale
 */

import { spawn, execFileSync } from "node:child_process";
import { existsSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const url = arg("url", "http://localhost:1421/index.html?gallery=1");
const out = path.resolve(arg("out", ".gallery-shots/shot.png"));
const width = Number(arg("width", "1440"));
const height = Number(arg("height", "900"));
const budget = Number(arg("budget", "6000"));
const scale = Number(arg("scale", "1"));

const candidates = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];
const browser = candidates.find((p) => existsSync(p));
if (!browser) {
  console.error("找不到 Edge / Chrome");
  process.exit(1);
}

if (existsSync(out)) unlinkSync(out);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(pid) {
  if (!pid) return;
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    // 已经退出
  }
}

/**
 * 一次截图尝试。
 * Windows 上刚杀掉的 Chromium 会短暂占着 plugin_browser_pipe_Default_，
 * 紧接着的下一发经常直接起不来 —— 所以这里带退避重试，而不是报错了事。
 */
async function attempt(tag) {
  const profile = path.join(process.env.TEMP || ".", `gallery-prof-${Date.now()}-${tag}`);
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-extensions",
    `--virtual-time-budget=${budget}`,
    `--window-size=${width},${height}`,
    `--user-data-dir=${profile}`,
    `--screenshot=${out}`,
    url,
  ];
  if (scale !== 1) args.unshift(`--force-device-scale-factor=${scale}`);

  const child = spawn(browser, args, { stdio: ["ignore", "ignore", "ignore"] });
  const deadline = Date.now() + 30_000;
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const timeout = new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, deadline - Date.now()))
  );
  await Promise.race([exited, timeout]);
  killTree(child.pid);

  for (let i = 0; i < 25 && !existsSync(out); i += 1) {
    await sleep(120);
  }
  return existsSync(out);
}

let done = false;
for (let i = 1; i <= 3 && !done; i += 1) {
  done = await attempt(i);
  if (!done) await sleep(1200 * i);
}

if (!done) {
  console.error(JSON.stringify({ out, ok: false, reason: "连续 3 次没有产出截图" }));
  process.exit(4);
}

console.log(JSON.stringify({ out, ok: true, bytes: statSync(out).size, url }));
process.exit(0);
