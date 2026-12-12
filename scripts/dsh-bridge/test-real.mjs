#!/usr/bin/env node
/**
 * 真实 DSH 环境只读集成测试（零依赖，仅使用 node:* 内置模块）。
 *
 * 安全约束：
 * - 只读集成测试：不修改任何真实 profile 目录或 package.json
 * - 不调用 POST /plugins（不安装、不卸载、不修改插件）
 * - 不调用 POST /turn（不发送模型请求，不产生费用）
 * - 所有临时进程（dsh web、bridge.mjs）均通过 try/finally + 进程组信号保证 kill
 * - 测试结束打印「已清理所有临时进程」并通过 ps 自检确认无残留
 *
 * 用法：
 *   node scripts/dsh-bridge/test-real.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getDshHome, listPlugins, resolveRuntime } from './dsh.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.join(HERE, 'bridge.mjs');
const NODE = process.execPath;
const REAL_APP_PREFIX = '/Applications/DeepSeek Harness.app/';

// 追踪测试期间启动的所有临时子进程，确保无论成功/失败/中断都能彻底回收。
const spawnedProcesses = new Map();
const usedTestPorts = new Set();

function isFile(filePath) {
  try {
    return typeof filePath === 'string' && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitExit(child, timeoutMs = 6000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`进程 ${child.pid} 在 ${timeoutMs}ms 内未退出`));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function signalProcessGroupOrPid(child, signal) {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // 进程组不存在或非独立组时回退到直接给子进程发信号
  }
  try {
    child.kill(signal);
  } catch {
    // 已退出忽略
  }
}

async function stopChildProcess(child) {
  if (!child) return;
  const pid = child.pid;
  if (child.exitCode === null && child.signalCode === null) {
    signalProcessGroupOrPid(child, 'SIGTERM');
    try {
      await waitExit(child, 5000);
    } catch {
      signalProcessGroupOrPid(child, 'SIGKILL');
      await waitExit(child, 2000).catch(() => {});
    }
  }
  // 确保同进程组内可能留下的衍生子进程也被收掉
  if (pid) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

function emergencyKillAllSync() {
  for (const [pid, entry] of spawnedProcesses.entries()) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // ignore
    }
    try {
      entry.child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

process.once('SIGINT', () => {
  emergencyKillAllSync();
  process.exit(130);
});
process.once('SIGTERM', () => {
  emergencyKillAllSync();
  process.exit(143);
});
process.once('exit', () => {
  emergencyKillAllSync();
});

async function getFreeHighPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  await new Promise((resolve) => server.close(resolve));
  assert.ok(port >= 1024, `期望获取到高端口，实际得到 ${port}`);
  usedTestPorts.add(port);
  return port;
}

async function assertPortReleased(port, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    const probe = net.createServer();
    try {
      await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(port, '127.0.0.1', resolve);
      });
      await new Promise((resolve) => probe.close(resolve));
      return;
    } catch (err) {
      lastErr = err;
      try {
        probe.close();
      } catch {
        // ignore
      }
      await delay(100);
    }
  }
  throw new Error(`端口 127.0.0.1:${port} 在 ${timeoutMs}ms 后仍未释放: ${lastErr?.message || lastErr}`);
}

function isNetworkOfflineError(textOrErr) {
  const text = String(textOrErr?.message || textOrErr || '');
  return /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ECONNRESET)\b/i.test(text)
    || /network.*offline|offline.*network|getaddrinfo/i.test(text);
}

async function readSortedDepsFromPackageJson(pkgPath) {
  const raw = await fsp.readFile(pkgPath, 'utf8');
  const parsed = JSON.parse(raw);
  const depMap = parsed?.dependencies;
  const deps = [];
  const seen = new Set();
  if (depMap && typeof depMap === 'object') {
    for (const [name, spec] of Object.entries(depMap)) {
      seen.add(name);
      deps.push({
        name,
        spec: typeof spec === 'string' ? spec : '',
        source: 'dependencies',
      });
    }
  }
  const bundles = parsed?.dsh?.profile?.bundles;
  if (Array.isArray(bundles)) {
    for (const entry of bundles) {
      if (typeof entry !== 'string') continue;
      const name = entry.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      deps.push({
        name,
        spec: '',
        source: 'bundles',
      });
    }
  }
  deps.sort((a, b) => a.name.localeCompare(b.name));
  return { parsed, deps };
}

async function startRealHttpBridge() {
  const child = spawn(NODE, [BRIDGE, '--mode', 'http', '--port', '0'], {
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  if (child.pid) {
    spawnedProcesses.set(child.pid, { label: 'bridge-http', child });
  }

  let stderr = '';
  let settled = false;
  child.stderr.setEncoding('utf8');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      await stopChildProcess(child);
      reject(new Error(`真实模式 bridge 启动超时\n${stderr}`));
    }, 15_000);

    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`真实模式 bridge 提前退出 code=${code}\n${stderr}`));
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      const match = stderr.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      const port = Number(match[1]);
      usedTestPorts.add(port);
      resolve({
        child,
        port,
        base: `http://127.0.0.1:${port}`,
        stderr: () => stderr,
        stop: () => stopChildProcess(child),
      });
    });
  });
}

async function httpJson(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000), ...options });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

before(() => {
  console.log('# [safety] 只读集成测试：不调用 POST /plugins、不调用 POST /turn、不修改真实 profile');
});

after(async () => {
  // 兜底停止所有记录在案的临时进程
  for (const { child } of spawnedProcesses.values()) {
    await stopChildProcess(child);
  }

  const stillAlivePids = [];
  for (const [pid, entry] of spawnedProcesses.entries()) {
    if (isPidAlive(pid)) {
      stillAlivePids.push(`${pid}(${entry.label})`);
    }
  }

  let psRemaining = [];
  try {
    const psOut = execFileSync('ps', ['-axo', 'pid,ppid,command'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const lines = psOut.split('\n').slice(1);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = trimmed.match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      const pid = Number(match[1]);
      const cmd = match[3];
      if (spawnedProcesses.has(pid)) {
        psRemaining.push(trimmed);
        continue;
      }
      for (const port of usedTestPorts) {
        if (
          cmd.includes(`--port ${port}`)
          && (cmd.includes('bin.js') || cmd.includes('bridge.mjs'))
        ) {
          psRemaining.push(trimmed);
        }
      }
    }
  } catch {
    // 某些受限环境下 ps 不可用时回退为 PID 存活检查
  }

  console.log(
    `# [cleanup] 已清理所有临时进程 (tracked=${spawnedProcesses.size}, alive=${stillAlivePids.length}, psMatches=${psRemaining.length})`,
  );
  assert.equal(stillAlivePids.length, 0, `存在未清理临时进程 PID: ${stillAlivePids.join(', ')}`);
  assert.equal(psRemaining.length, 0, `ps 自检发现残留测试进程:\n${psRemaining.join('\n')}`);
});

// ---------------- 1. 运行时探测 ----------------

test('1. 运行时探测：resolveRuntime() 指向真实 DeepSeek Harness.app', (t) => {
  const runtime = resolveRuntime();
  if (!runtime.ok && !fs.existsSync('/Applications/DeepSeek Harness.app')) {
    t.skip(`本机未安装 /Applications/DeepSeek Harness.app: ${runtime.problems.join('; ')}`);
    return;
  }

  assert.equal(runtime.ok, true, `resolveRuntime() 存在问题: ${runtime.problems.join('; ')}`);
  assert.equal(typeof runtime.dshEntry, 'string');
  assert.ok(
    runtime.dshEntry.startsWith(REAL_APP_PREFIX),
    `dshEntry 应指向 ${REAL_APP_PREFIX}，实际为: ${runtime.dshEntry}`,
  );
  assert.ok(isFile(runtime.dshEntry), `dshEntry 不存在: ${runtime.dshEntry}`);
  assert.ok(isFile(runtime.nodeBin), `nodeBin 不存在: ${runtime.nodeBin}`);
  assert.ok(isFile(runtime.pnpmEntry), `pnpmEntry 不存在: ${runtime.pnpmEntry}`);
  assert.equal(typeof runtime.version, 'string');
  assert.match(
    runtime.version,
    /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
    `version 格式异常: ${runtime.version}`,
  );

  t.diagnostic(
    `resolveRuntime ok: version=${runtime.version}, dshHome=${runtime.dshHome}, dshEntry=${runtime.dshEntry}`,
  );
});

// ---------------- 2. 真实插件清单 ----------------

test("2a. 真实插件清单：listPlugins('web') 与真实 package.json 一致", async (t) => {
  const dshHome = getDshHome();
  const webPkgPath = path.join(dshHome, 'profiles', 'web', 'package.json');
  if (!isFile(webPkgPath)) {
    t.skip(`缺少真实 web profile 清单，跳过: ${webPkgPath}`);
    return;
  }

  const result = listPlugins('web');
  const { deps: expectedDeps } = await readSortedDepsFromPackageJson(webPkgPath);

  assert.equal(result.profile, 'web');
  assert.ok(Array.isArray(result.deps), 'deps 应为数组');
  const names = result.deps.map((d) => d.name);
  assert.ok(
    names.includes('dsh-free-search') || names.includes('dsh-agent-compare'),
    `web deps 应包含 dsh-free-search 或 dsh-agent-compare，实际: ${names.join(', ')}`,
  );
  assert.deepEqual(
    result.deps,
    expectedDeps,
    `listPlugins('web') 与 ${webPkgPath} 的 dependencies 不一致`,
  );

  t.diagnostic(`listPlugins('web') 包名(${names.length}): ${names.join(', ')}`);
});

test("2b. 真实插件清单：listPlugins('desktop') 与真实 package.json 一致", async (t) => {
  const dshHome = getDshHome();
  const desktopPkgPath = path.join(dshHome, 'profiles', 'desktop', 'package.json');
  if (!isFile(desktopPkgPath)) {
    t.skip(`缺少真实 desktop profile 清单，跳过: ${desktopPkgPath}`);
    return;
  }

  const result = listPlugins('desktop');
  const { parsed, deps: expectedDeps } = await readSortedDepsFromPackageJson(desktopPkgPath);

  assert.equal(result.profile, 'desktop');
  assert.ok(Array.isArray(result.deps), 'deps 应为数组');
  assert.deepEqual(
    result.deps,
    expectedDeps,
    `listPlugins('desktop') 与 ${desktopPkgPath} 的 dependencies 不一致`,
  );

  const names = result.deps.map((d) => d.name);
  t.diagnostic(`listPlugins('desktop') 包名(${names.length}): ${names.join(', ')}`);

  const hasOfficialInDeps = names.some((name) => name.startsWith('@deepseek-ai'));
  if (!hasOfficialInDeps) {
    const bundles = Array.isArray(parsed?.dsh?.profile?.bundles) ? parsed.dsh.profile.bundles : [];
    const officialInBundles = bundles.filter((b) => typeof b === 'string' && b.startsWith('@deepseek-ai'));
    assert.ok(
      officialInBundles.length > 0,
      'desktop/package.json 的 dependencies 与 dsh.profile.bundles 中均未找到 @deepseek-ai 项',
    );
    t.diagnostic(
      `注意：真实 desktop/package.json 将 @deepseek-ai/*（${officialInBundles.join(', ')}）放在 dsh.profile.bundles，dependencies 仅含插件包（含 @deepseek-harness-tui/dsh-tui 等 ${names.length} 项）`,
    );
  }
});

test("2c. 真实插件清单：listPlugins('desktop') 检查 @deepseek-ai 项", async (t) => {
  const dshHome = getDshHome();
  const desktopPkgPath = path.join(dshHome, 'profiles', 'desktop', 'package.json');
  if (!isFile(desktopPkgPath)) {
    t.skip(`缺少真实 desktop profile 清单，跳过: ${desktopPkgPath}`);
    return;
  }

  const result = listPlugins('desktop');
  const officialBundleDeps = result.deps.filter(
    (d) => d.name.startsWith('@deepseek-ai/') && d.source === 'bundles',
  );

  assert.ok(
    officialBundleDeps.length > 0,
    'desktop deps 里至少应有一个 name 以 @deepseek-ai/ 开头且 source === "bundles" 的项',
  );
  t.diagnostic(`desktop deps 中 bundles @deepseek-ai/ 项: ${officialBundleDeps.map((d) => d.name).join(', ')}`);
});

// ---------------- 3. 真实 dsh web 起停 ----------------

test('3. 真实 dsh web 起停：token 鉴权与进程/端口清理', { timeout: 45_000 }, async (t) => {
  const runtime = resolveRuntime();
  if (!runtime.ok) {
    t.skip(`真实 DSH 运行时不可用: ${runtime.problems.join('; ')}`);
    return;
  }
  const webPkgPath = path.join(runtime.dshHome, 'profiles', 'web', 'package.json');
  if (!isFile(webPkgPath)) {
    t.skip(`缺少真实 web profile: ${webPkgPath}`);
    return;
  }

  const port = await getFreeHighPort();
  const child = spawn(
    runtime.nodeBin,
    [runtime.dshEntry, '--profile', 'web', '--port', String(port), '--no-open'],
    {
      env: {
        ...process.env,
        ...runtime.extraEnv,
        DSH_HOME: runtime.dshHome,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );
  if (child.pid) {
    spawnedProcesses.set(child.pid, { label: `dsh-web-${port}`, child });
  }

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  try {
    const tokenPattern = new RegExp(`dsh web:\\s*http://127\\.0\\.0\\.1:${port}/\\?token=([^\\s]+)`);
    const deadline = Date.now() + 25_000;
    let match = null;
    let earlyExit = null;

    child.once('exit', (code, signal) => {
      earlyExit = { code, signal };
    });

    while (Date.now() < deadline) {
      match = stdout.match(tokenPattern);
      if (match) break;
      if (earlyExit) break;
      await delay(100);
    }

    if (!match) {
      const combined = `${stdout}\n${stderr}`.trim();
      if (isNetworkOfflineError(combined)) {
        t.skip(`疑似无网络导致 dsh web 未能就绪: ${combined}`);
        return;
      }
      assert.fail(
        `dsh web 未输出预期启动行 (earlyExit=${JSON.stringify(earlyExit)})\nstdout:\n${stdout}\nstderr:\n${stderr}`,
      );
    }

    const token = match[1];
    assert.ok(token.length > 0, '解析出的 token 不能为空');

    // 无 token 访问应返回 401
    const unauthRes = await fetch(`http://127.0.0.1:${port}/`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(unauthRes.status, 401, `无 token 访问 / 应返回 401，实际为 ${unauthRes.status}`);

    // 带 token 访问 / 与 /health 均不应返回 401
    const rootWithToken = await fetch(
      `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`,
      {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      },
    );
    assert.notEqual(rootWithToken.status, 401, '带 token 访问 / 不应返回 401');

    const healthWithToken = await fetch(
      `http://127.0.0.1:${port}/health?token=${encodeURIComponent(token)}`,
      {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      },
    );
    assert.notEqual(healthWithToken.status, 401, '带 token 访问 /health 不应返回 401');

    t.diagnostic(
      `dsh web port=${port}: unauth=/(${unauthRes.status}), withToken=/(${rootWithToken.status}), /health(${healthWithToken.status})`,
    );
  } finally {
    await stopChildProcess(child);
  }

  assert.equal(isPidAlive(child.pid), false, `dsh web 进程 ${child.pid} 停止后仍存活`);
  await assertPortReleased(port);
});

// ---------------- 4. bridge 真实模式下的 HTTP 端点 ----------------

test('4. bridge 真实模式 HTTP 端点：GET /health 与 GET /plugins?profile=web', { timeout: 30_000 }, async (t) => {
  const runtime = resolveRuntime();
  if (!runtime.ok) {
    t.skip(`真实 DSH 运行时不可用: ${runtime.problems.join('; ')}`);
    return;
  }
  const webPkgPath = path.join(runtime.dshHome, 'profiles', 'web', 'package.json');
  if (!isFile(webPkgPath)) {
    t.skip(`缺少真实 web profile: ${webPkgPath}`);
    return;
  }

  const expectedWeb = listPlugins('web');
  const bridge = await startRealHttpBridge();

  try {
    const health = await httpJson(`${bridge.base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.body?.ok, true);
    assert.equal(health.body?.dshVersion, runtime.version);

    const plugins = await httpJson(`${bridge.base}/plugins?profile=web`);
    assert.equal(plugins.status, 200);
    assert.equal(plugins.body?.profile, 'web');
    assert.ok(Array.isArray(plugins.body?.deps));
    assert.deepEqual(plugins.body.deps, expectedWeb.deps);

    t.diagnostic(
      `bridge /health dshVersion=${health.body.dshVersion}, /plugins?profile=web count=${plugins.body.deps.length}`,
    );
  } finally {
    await bridge.stop();
  }

  assert.equal(isPidAlive(bridge.child.pid), false, `bridge 进程 ${bridge.child.pid} 停止后仍存活`);
  await assertPortReleased(bridge.port);
});

// ---------------- 5. 技能/插件探测（可选） ----------------

test('5. 技能/插件探测（可选）：GET /plugins?profile=desktop', { timeout: 30_000 }, async (t) => {
  const runtime = resolveRuntime();
  if (!runtime.ok) {
    t.skip(`真实 DSH 运行时不可用，跳过可选探测: ${runtime.problems.join('; ')}`);
    return;
  }

  const bridge = await startRealHttpBridge();
  let desktopRes;
  try {
    desktopRes = await httpJson(`${bridge.base}/plugins?profile=desktop`);
  } catch (err) {
    if (isNetworkOfflineError(err)) {
      t.skip(`无网络环境下跳过可选探测: ${err.message}`);
      return;
    }
    throw err;
  } finally {
    await bridge.stop();
  }

  if (
    desktopRes.status !== 200
    || !desktopRes.body
    || desktopRes.body.ok === false
    || !Array.isArray(desktopRes.body.deps)
    || desktopRes.body.deps.length === 0
  ) {
    t.skip(
      `未能从 desktop profile 拿到有效插件/技能列表 (status=${desktopRes.status}, count=${desktopRes.body?.deps?.length ?? 0})`,
    );
    return;
  }

  assert.ok(desktopRes.body.deps.length > 0, 'desktop profile 应包含至少 1 个插件项');
  t.diagnostic(
    `GET /plugins?profile=desktop 拿到 ${desktopRes.body.deps.length} 项（前 5 项: ${desktopRes.body.deps.slice(0, 5).map((d) => d.name).join(', ')}）`,
  );
});
