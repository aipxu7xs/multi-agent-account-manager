#!/usr/bin/env node
// dsh-bridge 端到端测试：零依赖，只用 node: 内置模块。
// 运行：node scripts/dsh-bridge/test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE = path.join(HERE, 'bridge.mjs');
const NODE = process.execPath;

// 被 SIGTERM 测试用的假 dsh：写 pid 后长睡，模拟真实的 dsh 子进程。
const HANGING_DSH_SCRIPT = `const fs = require('node:fs');
const pidFile = process.env.FAKE_CHILD_PID_FILE;
if (pidFile) fs.writeFileSync(pidFile, String(process.pid));
setInterval(() => {}, 1000);
`;

let fixture;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeJson(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

async function buildFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-bridge-test-'));
  const dshHome = path.join(root, 'dsh-home');
  const appDir = path.join(root, 'app');
  const dshPkgDir = path.join(appDir, 'node_modules/@deepseek-ai/dsh');

  await fs.mkdir(path.join(dshPkgDir, 'lib'), { recursive: true });
  await writeJson(path.join(dshPkgDir, 'package.json'), {
    name: '@deepseek-ai/dsh',
    version: '0.2.1-rc.4',
  });
  await fs.writeFile(path.join(dshPkgDir, 'lib/bin.js'), HANGING_DSH_SCRIPT, 'utf8');

  await writeJson(path.join(dshHome, 'profiles/web/package.json'), {
    name: 'dsh-profile-web',
    dependencies: {
      'dsh-agent-compare': '^3.6.1',
      'dsh-free-search': '^1.0.6',
    },
  });
  await writeJson(path.join(dshHome, 'profiles/desktop/package.json'), {
    name: 'dsh-profile-desktop',
    dependencies: {
      'dsh-desktop-shell': '^1.2.3',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', 'dsh-desktop-shell'],
      },
    },
  });

  const pnpmEntry = path.join(root, 'pnpm.mjs');
  await fs.writeFile(pnpmEntry, '// test stub\n', 'utf8');

  return { root, dshHome, appDir, pnpmEntry };
}

function makeEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.DSH_DESKTOP_NODE_EXECUTABLE;
  env.DSH_NODE = NODE;
  if (!('DSH_HOME' in extra)) env.DSH_HOME = fixture.dshHome;
  if (!('DSH_APP_DIR' in extra)) env.DSH_APP_DIR = fixture.appDir;
  if (!('DSH_PNPM_ENTRY' in extra)) env.DSH_PNPM_ENTRY = fixture.pnpmEntry;
  return env;
}

function waitExit(child, timeoutMs = 8000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`进程 ${child.pid} 在 ${timeoutMs}ms 内没有退出`));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  try {
    await waitExit(child, 4000);
  } catch {
    child.kill('SIGKILL');
    await waitExit(child, 2000).catch(() => {});
  }
}

async function startHttpBridge(envExtra = {}) {
  const child = spawn(NODE, [BRIDGE, '--mode', 'http', '--port', '0'], {
    env: makeEnv(envExtra),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let settled = false;
  child.stderr.setEncoding('utf8');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`bridge 启动超时\n${stderr}`));
    }, 10_000);

    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`bridge 提前退出 code=${code}\n${stderr}`));
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      const match = stderr.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      const port = Number(match[1]);
      resolve({
        child,
        port,
        base: `http://127.0.0.1:${port}`,
        stderr: () => stderr,
        stop: () => stopChild(child),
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

function startMcpBridge(envExtra = {}) {
  const child = spawn(NODE, [BRIDGE, '--mode', 'mcp'], {
    env: makeEnv(envExtra),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const lines = [];
  const waiters = [];
  let stdoutBuffer = '';
  let stderr = '';

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let index = stdoutBuffer.indexOf('\n');
    while (index >= 0) {
      const line = stdoutBuffer.slice(0, index).trim();
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      if (line) {
        lines.push(line);
        for (const waiter of [...waiters]) {
          if (waiter.predicate(line)) {
            clearTimeout(waiter.timer);
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(line);
          }
        }
      }
      index = stdoutBuffer.indexOf('\n');
    }
  });

  const client = {
    child,
    lines,
    stderr: () => stderr,
    send(payload) {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    },
    waitLine(predicate = () => true, timeoutMs = 10_000) {
      const existing = lines.find((line) => predicate(line));
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(new Error(`等待 MCP 输出超时，stderr=${stderr}`));
        }, timeoutMs);
        const waiter = { predicate, resolve, timer };
        waiters.push(waiter);
      });
    },
    async stop() {
      child.stdin.end();
      try {
        await waitExit(child, 4000);
      } catch {
        await stopChild(child);
      }
    },
  };
  return client;
}

function parseLine(line) {
  return JSON.parse(line);
}

function failFastOnStderrLogs(client) {
  for (const line of client.lines) {
    assert.doesNotMatch(line, /^\[/, `stdout 出现日志行: ${line}`);
  }
}

before(async () => {
  fixture = await buildFixture();
});

after(async () => {
  if (fixture) {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

// ---------------- HTTP 层 ----------------

test('GET /health 返回 200 且含 ok/profile/dshVersion/uptime', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const { status, body } = await httpJson(`${bridge.base}/health`);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.profile, 'web');
  assert.equal(body.dshVersion, '0.2.1-rc.4');
  assert.equal(typeof body.uptime, 'number');
  assert.ok(body.uptime >= 0);
});

test('GET /plugins 返回 deps 数组且每项 name/spec 为字符串', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const { status, body } = await httpJson(`${bridge.base}/plugins?profile=web`);
  assert.equal(status, 200);
  assert.equal(body.profile, 'web');
  assert.ok(Array.isArray(body.deps));
  assert.ok(body.deps.length >= 2);
  for (const dep of body.deps) {
    assert.equal(typeof dep.name, 'string');
    assert.equal(typeof dep.spec, 'string');
    assert.ok(dep.source === 'dependencies' || dep.source === 'bundles');
    assert.ok(dep.name.length > 0);
  }
  assert.ok(body.runtime && Array.isArray(body.runtime.problems));
});

test('GET /plugins?profile=desktop 返回 desktop 清单', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const web = await httpJson(`${bridge.base}/plugins?profile=web`);
  const desktop = await httpJson(`${bridge.base}/plugins?profile=desktop`);

  assert.equal(desktop.status, 200);
  assert.equal(desktop.body.profile, 'desktop');
  const names = desktop.body.deps.map((dep) => dep.name);
  assert.deepEqual(names, ['@deepseek-ai/dsh-base', 'dsh-desktop-shell']);
  assert.deepEqual(desktop.body.deps, [
    { name: '@deepseek-ai/dsh-base', spec: '', source: 'bundles' },
    { name: 'dsh-desktop-shell', spec: '^1.2.3', source: 'dependencies' },
  ]);
  assert.ok(!names.includes('dsh-free-search'));
  assert.notDeepEqual(
    desktop.body.deps.map((dep) => dep.name),
    web.body.deps.map((dep) => dep.name),
  );
});

test('POST /plugins 非法 JSON 返回 400 bad json', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const { status, body } = await httpJson(`${bridge.base}/plugins`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(status, 400);
  assert.deepEqual(body, { ok: false, log: 'bad json' });
});

test('POST /plugins 缺 action 返回 200 且 ok=false（不 500）', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const { status, body } = await httpJson(`${bridge.base}/plugins`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profile: 'web' }),
  });
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.equal(typeof body.log, 'string');
  assert.match(body.log, /Unsupported plugin action/);
});

test('未知路径返回 404', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const { status, body } = await httpJson(`${bridge.base}/nope`);
  assert.equal(status, 404);
  assert.equal(body.ok, false);
});

test('超过 1MB 的请求体被拒绝且服务不崩', { timeout: 30_000 }, async (t) => {
  const bridge = await startHttpBridge();
  t.after(() => bridge.stop());

  const huge = 'x'.repeat(1024 * 1024 + 4096);
  const { status, body } = await httpJson(`${bridge.base}/plugins`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'add', packages: [huge] }),
  });

  assert.equal(status, 413, '超大 body 应返回 413 而不是直接断连接');
  assert.equal(body.ok, false);
  assert.match(String(body.log), /payload too large/i);

  const health = await httpJson(`${bridge.base}/health`);
  assert.equal(health.status, 200, '超大 body 之后服务必须仍可用');
});

test('端口被占用时给出可读错误而不是异常栈', { timeout: 30_000 }, async () => {
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', resolve);
  });
  const port = blocker.address().port;

  const child = spawn(NODE, [BRIDGE, '--mode', 'http', '--port', String(port)], {
    env: makeEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const { code } = await waitExit(child, 10_000).finally(() => {
    blocker.close();
  });

  assert.notEqual(code, 0, '端口冲突必须以非 0 退出');
  assert.match(stderr, /EADDRINUSE|already in use/i, `stderr 缺少可读信息:\n${stderr}`);
  assert.doesNotMatch(stderr, /Unhandled 'error' event|throw er;/, `stderr 出现异常栈:\n${stderr}`);
});

// ---------------- MCP 层 ----------------

test('一次喂 initialize + tools/list + 未知方法，逐行都是合法 JSON', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  client.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  client.send({ jsonrpc: '2.0', id: 3, method: 'no/such/method' });

  await client.waitLine((line) => parseLine(line).id === 3);
  assert.equal(client.lines.length, 3);

  const parsed = client.lines.map(parseLine);
  assert.deepEqual(parsed.map((msg) => msg.id), [1, 2, 3]);
  for (const msg of parsed) {
    assert.equal(msg.jsonrpc, '2.0');
  }
  failFastOnStderrLogs(client);
});

test('initialize 返回 protocolVersion 与 serverInfo', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({ jsonrpc: '2.0', id: 11, method: 'initialize', params: {} });
  const msg = parseLine(await client.waitLine((line) => parseLine(line).id === 11));

  assert.equal(typeof msg.result.protocolVersion, 'string');
  assert.ok(msg.result.protocolVersion.length > 0);
  assert.equal(msg.result.serverInfo.name, 'dsh-bridge');
  assert.equal(msg.result.serverInfo.version, '0.1.0');
  assert.ok(msg.result.capabilities.tools);
});

test('tools/list 返回三个工具且名字齐全', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({ jsonrpc: '2.0', id: 21, method: 'tools/list' });
  const msg = parseLine(await client.waitLine((line) => parseLine(line).id === 21));

  const names = msg.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['dsh_plugin_manage', 'dsh_plugins_list', 'dsh_turn']);
  for (const tool of msg.result.tools) {
    assert.equal(typeof tool.description, 'string');
    assert.equal(tool.inputSchema.type, 'object');
  }
});

test('未知方法返回 -32601', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({ jsonrpc: '2.0', id: 31, method: 'definitely/unknown' });
  const msg = parseLine(await client.waitLine((line) => parseLine(line).id === 31));

  assert.equal(msg.error.code, -32601);
  assert.equal(msg.error.message, 'Method not found');
});

test('notifications/initialized 不产生任何输出行', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await delay(400);
  assert.equal(client.lines.length, 0, `通知不应有响应，实际收到: ${client.lines.join('\n')}`);

  client.send({ jsonrpc: '2.0', id: 41, method: 'initialize', params: {} });
  await client.waitLine((line) => parseLine(line).id === 41);
  assert.equal(client.lines.length, 1);
});

test('连续两次 tools/call 的 id 与结果对应正确', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({
    jsonrpc: '2.0',
    id: 101,
    method: 'tools/call',
    params: { name: 'dsh_plugins_list', arguments: { profile: 'web' } },
  });
  client.send({
    jsonrpc: '2.0',
    id: 102,
    method: 'tools/call',
    params: { name: 'dsh_plugins_list', arguments: { profile: 'desktop' } },
  });

  const first = parseLine(await client.waitLine((line) => parseLine(line).id === 101));
  const second = parseLine(await client.waitLine((line) => parseLine(line).id === 102));

  assert.equal(first.result.isError, false);
  assert.equal(second.result.isError, false);
  const webText = first.result.content[0].text;
  const desktopText = second.result.content[0].text;
  assert.match(webText, /"profile": "web"/);
  assert.match(desktopText, /"profile": "desktop"/);
  assert.match(webText, /dsh-free-search/);
  assert.match(desktopText, /dsh-desktop-shell/);
  assert.equal(client.lines.length, 2);
});

// ---------------- 进程回收 ----------------

test('SIGTERM 干净退出、释放端口且不留子进程', { timeout: 40_000 }, async (t) => {
  const pidFile = path.join(fixture.root, 'fake-dsh.pid');
  const bridge = await startHttpBridge({ FAKE_CHILD_PID_FILE: pidFile });
  t.after(() => bridge.stop());

  // 触发一次真实子进程 spawn：假 dsh 会写 pid 后长睡。
  fetch(`${bridge.base}/plugins`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profile: 'web', action: 'add', packages: ['fake-pkg'] }),
  }).catch(() => {});

  let childPid = 0;
  for (let i = 0; i < 60 && !childPid; i += 1) {
    await delay(100);
    try {
      childPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
    } catch {
      childPid = 0;
    }
  }
  assert.ok(childPid > 0, '假 dsh 子进程没有启动');
  // 万一断言失败，也别把测试用的长睡子进程留在机器上。
  t.after(() => {
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {
      // 已经退出
    }
  });

  const exited = waitExit(bridge.child, 10_000);
  bridge.child.kill('SIGTERM');
  const { code, signal } = await exited;
  // POSIX：bridge 捕获 SIGTERM，走 shutdown() 后 `process.exit(0)`，code === 0。
  // Windows：没有 POSIX 信号，ChildProcess.kill('SIGTERM') 走 TerminateProcess，
  //   进程不会跑 shutdown()，exit 事件是 (code=null, signal='SIGTERM')。
  //   该平台下"优雅退出"不适用，改由后面两条真实性质兜底：子进程被回收 + 端口被释放
  //   （Windows 下 TerminateProcess 会连带内核回收句柄，端口立即释放）。
  if (process.platform === 'win32') {
    assert.ok(
      code === 0 || signal === 'SIGTERM',
      `Windows 下应被终止（code=0 或 signal=SIGTERM），实际 code=${String(code)} signal=${String(signal)}`,
    );
  } else {
    assert.equal(code, 0, 'SIGTERM 应优雅退出（exit code 0）');
  }

  let childGone = false;
  for (let i = 0; i < 50; i += 1) {
    try {
      process.kill(childPid, 0);
    } catch {
      childGone = true;
      break;
    }
    await delay(100);
  }
  assert.equal(childGone, true, `子进程 ${childPid} 仍存活，SIGTERM 未回收`);

  // 端口必须已经释放：可以重新 bind。
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(bridge.port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
});

test('MCP 模式 stderr 不污染 stdout', { timeout: 30_000 }, async (t) => {
  const client = startMcpBridge();
  t.after(() => client.stop());

  client.send({ jsonrpc: '2.0', id: 201, method: 'initialize', params: {} });
  await client.waitLine((line) => parseLine(line).id === 201);
  await delay(150);

  assert.ok(client.lines.length >= 1);
  for (const line of client.lines) {
    const msg = parseLine(line); // 任何非 JSON 行都会抛错
    assert.equal(msg.jsonrpc, '2.0');
  }
  assert.doesNotMatch(client.lines.join('\n'), /dsh-bridge:mcp/);
  assert.match(client.stderr(), /\[dsh-bridge:mcp\]/, '日志应走 stderr');
});

// ---- resolveHeadlessModel：headless 派发时的 provider 选择 ----
// 这是一个真实踩过的坑：desktop 默认 provider 是只有 desktop 才装的 connector（workbuddy），
// 直接继承到 headless 会得到 NO_ADAPTER。这里把规则钉死。

const { resolveHeadlessModel } = await import('./dsh.mjs');

function fakeDshHome(t, desktopPatchYaml) {
  const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dsh-home-'));
  t.after(() => fsSync.rmSync(root, { recursive: true, force: true }));
  if (desktopPatchYaml !== null) {
    const dir = path.join(root, 'profiles', 'desktop');
    fsSync.mkdirSync(dir, { recursive: true });
    fsSync.writeFileSync(path.join(dir, 'cordis.patch.yml'), desktopPatchYaml, 'utf8');
  }
  return root;
}

function withEnv(t, vars) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test('resolveHeadlessModel: connector provider 不被继承，回落 deepseek-account', (t) => {
  withEnv(t, { DSH_BRIDGE_PROVIDER: undefined, DSH_BRIDGE_MODEL: undefined });
  const home = fakeDshHome(
    t,
    '- id: agent-default-model\n  config:\n    provider: workbuddy\n    model: hy4flash-free\n',
  );
  assert.deepEqual(resolveHeadlessModel(home), {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  });
});

test('resolveHeadlessModel: desktop 默认是本地账号 provider 时沿用', (t) => {
  withEnv(t, { DSH_BRIDGE_PROVIDER: undefined, DSH_BRIDGE_MODEL: undefined });
  const home = fakeDshHome(
    t,
    '- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: deepseek-pro\n',
  );
  assert.deepEqual(resolveHeadlessModel(home), {
    provider: 'deepseek-account',
    model: 'deepseek-pro',
  });
});

test('resolveHeadlessModel: 没有 desktop patch 时用兜底值', (t) => {
  withEnv(t, { DSH_BRIDGE_PROVIDER: undefined, DSH_BRIDGE_MODEL: undefined });
  const home = fakeDshHome(t, null);
  assert.deepEqual(resolveHeadlessModel(home), {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  });
});

test('resolveHeadlessModel: 环境变量优先于一切', (t) => {
  withEnv(t, { DSH_BRIDGE_PROVIDER: 'deepseek-official', DSH_BRIDGE_MODEL: 'deepseek-chat' });
  const home = fakeDshHome(
    t,
    '- id: agent-default-model\n  config:\n    provider: workbuddy\n    model: hy4flash-free\n',
  );
  assert.deepEqual(resolveHeadlessModel(home), {
    provider: 'deepseek-official',
    model: 'deepseek-chat',
  });
});
