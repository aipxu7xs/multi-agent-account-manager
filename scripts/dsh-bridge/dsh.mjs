import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ALLOWED_PLUGIN_ACTIONS = new Set(['add', 'remove', 'allow-version']);
const DEFAULT_TURN_TIMEOUT_MS = 600_000;
const MAX_LOG_CHARS = 32_000;

// 正在运行的 dsh/dsh plugin 子进程。bridge 收到 SIGTERM 时要一并收掉，
// 否则父进程退出后这些子进程会变成孤儿继续跑。
const activeChildren = new Set();

export function killActiveChildren(signal = 'SIGTERM') {
  for (const child of activeChildren) {
    try {
      child.kill(signal);
    } catch {
      // 已经退出的忽略
    }
  }
}

function envNonEmpty(name) {
  const val = process.env[name];
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function homeDir() {
  return envNonEmpty('HOME') ?? os.homedir();
}

export function getDshHome() {
  return envNonEmpty('DSH_HOME') ?? path.join(homeDir(), '.dsh');
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDir(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function getDshRootCandidates() {
  const candidates = [];
  const envDir = envNonEmpty('DSH_APP_DIR');
  if (envDir) candidates.push(envDir);
  candidates.push('/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh');
  candidates.push(path.join(homeDir(), 'Applications', 'DeepSeek Harness.app/Contents/Resources/app/dsh'));
  return candidates;
}

function findDshRootAndEntry() {
  for (const root of getDshRootCandidates()) {
    const entry = path.join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js');
    if (isFile(entry)) {
      return { dshRoot: root, dshEntry: entry };
    }
  }
  return { dshRoot: null, dshEntry: null };
}

function readDshVersion(dshEntry) {
  if (!dshEntry) return null;
  const pkgPath = path.resolve(path.dirname(dshEntry), '..', 'package.json');
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw);
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

function findElectronExecutable(dshRoot) {
  const fromEnv = envNonEmpty('DSH_DESKTOP_NODE_EXECUTABLE');
  if (fromEnv && isFile(fromEnv)) return fromEnv;
  if (!dshRoot) return null;
  const macOsBin = path.resolve(dshRoot, '..', '..', '..', 'MacOS', 'DeepSeek Harness');
  return isFile(macOsBin) ? macOsBin : null;
}

function parseSemverTuple(name) {
  const m = name.match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemverDesc(a, b) {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  for (let i = 0; i < 3; i += 1) {
    if (ta[i] !== tb[i]) return tb[i] - ta[i];
  }
  return b.localeCompare(a);
}

function getNvmNodeCandidates() {
  const homes = new Set([homeDir(), os.homedir()]);
  // If HOME was redirected (e.g., sandboxed account dir), also inspect /Users/<user>/.nvm.
  try {
    const user = os.userInfo().username;
    if (user) {
      homes.add(path.join('/Users', user));
    }
  } catch {
    // ignore
  }
  const results = [];
  for (const h of homes) {
    const nvmDir = path.join(h, '.nvm', 'versions', 'node');
    if (!isDir(nvmDir)) continue;
    try {
      const entries = fs.readdirSync(nvmDir).sort(compareSemverDesc);
      for (const entry of entries) {
        const candidate = path.join(nvmDir, entry, 'bin', 'node');
        if (isFile(candidate)) results.push(candidate);
      }
    } catch {
      // ignore
    }
  }
  return results;
}

function canExecuteNode(nodeBin, extraEnv = {}) {
  try {
    execFileSync(nodeBin, ['-v'], {
      env: { ...process.env, ...extraEnv },
      stdio: 'pipe',
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

function findNodeBin(dshRoot) {
  const electronBin = findElectronExecutable(dshRoot);
  const runtimeEnv = electronBin ? { DSH_DESKTOP_NODE_EXECUTABLE: electronBin } : {};

  const envNode = envNonEmpty('DSH_NODE');
  if (envNode && isFile(envNode) && canExecuteNode(envNode, runtimeEnv)) {
    return { nodeBin: envNode, extraEnv: runtimeEnv };
  }

  if (dshRoot) {
    const bundledNode = path.resolve(dshRoot, '..', '..', 'runtime', 'bin', 'node');
    if (isFile(bundledNode) && canExecuteNode(bundledNode, runtimeEnv)) {
      return { nodeBin: bundledNode, extraEnv: runtimeEnv };
    }
  }

  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const candidate = path.join(dir, 'node');
    if (isFile(candidate) && canExecuteNode(candidate)) {
      return { nodeBin: candidate, extraEnv: {} };
    }
  }

  for (const candidate of getNvmNodeCandidates()) {
    if (canExecuteNode(candidate)) {
      return { nodeBin: candidate, extraEnv: {} };
    }
  }

  for (const fallback of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    if (isFile(fallback) && canExecuteNode(fallback)) {
      return { nodeBin: fallback, extraEnv: {} };
    }
  }

  return { nodeBin: null, extraEnv: {} };
}

function findPnpmEntry(dshRoot) {
  const envPnpm = envNonEmpty('DSH_PNPM_ENTRY');
  if (envPnpm && isFile(envPnpm)) return envPnpm;

  const roots = dshRoot ? [dshRoot, ...getDshRootCandidates()] : getDshRootCandidates();
  for (const root of roots) {
    const candidate = path.resolve(
      root,
      '..',
      '..',
      'runtime',
      'primary-runtime',
      'dependencies',
      'pnpm',
      'bin',
      'pnpm.mjs',
    );
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Create or update the `pnpm` wrapper script at `$DSH_HOME/plugin-bin/pnpm`
 * because `dsh plugin` invokes `pnpm` from `PATH`.
 */
export function ensurePnpmShim(nodeBin, pnpmEntry) {
  const shimDir = path.join(getDshHome(), 'plugin-bin');
  fs.mkdirSync(shimDir, { recursive: true });
  const shimPath = path.join(shimDir, 'pnpm');
  const script = `#!/bin/sh\nexec "${nodeBin}" "${pnpmEntry}" "$@"\n`;

  let needsWrite = true;
  try {
    if (fs.readFileSync(shimPath, 'utf8') === script) {
      needsWrite = false;
    }
  } catch {
    needsWrite = true;
  }

  if (needsWrite) {
    fs.writeFileSync(shimPath, script, 'utf8');
  }
  fs.chmodSync(shimPath, 0o755);
  return shimDir;
}

/**
 * Resolve local DSH installation paths, node/pnpm binaries, and runtime problems.
 */
export function resolveRuntime() {
  const { dshRoot, dshEntry } = findDshRootAndEntry();
  const { nodeBin, extraEnv } = findNodeBin(dshRoot);
  const pnpmEntry = findPnpmEntry(dshRoot);
  const version = readDshVersion(dshEntry);
  const dshHome = getDshHome();

  const problems = [];
  if (!dshEntry) {
    problems.push('DeepSeek Harness installation not found (set DSH_APP_DIR)');
  }
  if (!nodeBin) {
    problems.push('node executable not found (set DSH_NODE)');
  }
  if (!pnpmEntry) {
    problems.push('bundled pnpm.mjs not found (set DSH_PNPM_ENTRY)');
  }

  return {
    ok: problems.length === 0,
    dshHome,
    dshRoot,
    dshEntry,
    nodeBin,
    pnpmEntry,
    extraEnv,
    version,
    problems,
  };
}

function buildChildEnv(runtime, shimDir) {
  const pathParts = [];
  if (shimDir) pathParts.push(shimDir);
  if (runtime.nodeBin) pathParts.push(path.dirname(runtime.nodeBin));
  if (process.env.PATH) pathParts.push(process.env.PATH);
  else pathParts.push('/usr/local/bin:/usr/bin:/bin');

  return {
    ...process.env,
    ...runtime.extraEnv,
    DSH_HOME: runtime.dshHome,
    PATH: pathParts.join(path.delimiter),
  };
}

function truncateTail(text, maxChars = MAX_LOG_CHARS) {
  if (!text || text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

function runChildProcess(cmd, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      }, timeoutMs)
      : null;

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      activeChildren.delete(child);
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout,
        stderr: stderr ? `${stderr}\n${err.message}` : err.message,
        timedOut,
      });
    });

    child.on('close', (code) => {
      activeChildren.delete(child);
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

function validateProfileName(profile) {
  if (typeof profile !== 'string' || !profile.trim()) return 'web';
  const trimmed = profile.trim();
  if (!/^[A-Za-z0-9._-]+$/.test(trimmed)) {
    throw new Error(`Invalid profile name: ${trimmed}`);
  }
  return trimmed;
}

/**
 * List installed plugin dependencies for a profile from `$DSH_HOME/profiles/<profile>/package.json`.
 */
export function listPlugins(profileInput = 'web') {
  const profile = validateProfileName(profileInput);
  const runtime = resolveRuntime();
  const pkgPath = path.join(runtime.dshHome, 'profiles', profile, 'package.json');

  const deps = [];
  const seen = new Set();
  if (isFile(pkgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const depMap = parsed?.dependencies;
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
    } catch {
      // ignore malformed package.json
    }
  }
  deps.sort((a, b) => a.name.localeCompare(b.name));

  return {
    profile,
    deps,
    runtime: {
      version: runtime.version,
      problems: runtime.problems,
    },
  };
}

/**
 * Execute `dsh plugin --profile <profile> <action> <packages...>`.
 */
export async function managePlugins({ profile: profileInput = 'web', action, packages }) {
  let profile;
  try {
    profile = validateProfileName(profileInput);
  } catch (err) {
    return { ok: false, log: err.message };
  }

  if (!ALLOWED_PLUGIN_ACTIONS.has(action)) {
    return { ok: false, log: `Unsupported plugin action: ${String(action)}` };
  }
  if (!Array.isArray(packages) || packages.length === 0) {
    return { ok: false, log: 'packages must be a non-empty array' };
  }

  const cleanPackages = [];
  for (const pkg of packages) {
    if (typeof pkg !== 'string') {
      return { ok: false, log: 'package entry must be a string' };
    }
    const trimmed = pkg.trim();
    if (!trimmed || trimmed.includes('\n') || trimmed.includes('\0') || trimmed.startsWith('-')) {
      return { ok: false, log: `Invalid package specifier: ${pkg}` };
    }
    cleanPackages.push(trimmed);
  }

  const runtime = resolveRuntime();
  if (!runtime.ok) {
    return { ok: false, log: runtime.problems.join('; ') };
  }

  let shimDir;
  try {
    shimDir = ensurePnpmShim(runtime.nodeBin, runtime.pnpmEntry);
  } catch (err) {
    return { ok: false, log: `Failed to prepare pnpm shim: ${err.message}` };
  }

  const args = [runtime.dshEntry, 'plugin', '--profile', profile, action, ...cleanPackages];
  const res = await runChildProcess(runtime.nodeBin, args, {
    env: buildChildEnv(runtime, shimDir),
    timeoutMs: 300_000,
  });

  const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n');
  const log = truncateTail(combined || `dsh plugin exited with code ${res.exitCode}`);
  return {
    ok: res.exitCode === 0 && !res.timedOut,
    log,
  };
}

function profileSupportsHeadless(dshHome, profile) {
  if (profile === 'headless') return true;
  const pkgPath = path.join(dshHome, 'profiles', profile, 'package.json');
  if (!isFile(pkgPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const bundles = parsed?.dsh?.profile?.bundles;
    if (Array.isArray(bundles) && bundles.includes('@deepseek-ai/dsh-headless')) {
      return true;
    }
    const deps = parsed?.dependencies;
    if (deps && typeof deps === 'object' && '@deepseek-ai/dsh-headless' in deps) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function readDesktopDefaultModel(dshHome) {
  const patchPath = path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
  if (!isFile(patchPath)) {
    return { provider: 'deepseek-account', model: 'deepseek-flash' };
  }
  try {
    const raw = fs.readFileSync(patchPath, 'utf8');
    const blockMatch = raw.match(/- id:\s*agent-default-model[\s\S]*?(?=\n-\s+id:|\n-\s+insert:|$)/);
    if (blockMatch) {
      const providerMatch = blockMatch[0].match(/^\s*provider:\s*([^\s#]+)/m);
      const modelMatch = blockMatch[0].match(/^\s*model:\s*([^\s#]+)/m);
      if (providerMatch && modelMatch) {
        return {
          provider: providerMatch[1].replace(/^['"]|['"]$/g, ''),
          model: modelMatch[1].replace(/^['"]|['"]$/g, ''),
        };
      }
    }
  } catch {
    // ignore
  }
  return { provider: 'deepseek-account', model: 'deepseek-flash' };
}

/**
 * Providers that can actually answer inside the bare `headless` profile.
 *
 * Connector providers (e.g. `workbuddy`) only exist as plugins in the desktop
 * profile, so reusing the desktop default verbatim inside `headless` yields
 * `NO_ADAPTER`. Only local account providers are safe to inherit; anything else
 * falls back to the on-disk DeepSeek account credential.
 */
const HEADLESS_SAFE_PROVIDERS = new Set(['deepseek-account', 'deepseek-official']);

export function resolveHeadlessModel(dshHome) {
  const envProvider = (process.env.DSH_BRIDGE_PROVIDER || '').trim();
  const envModel = (process.env.DSH_BRIDGE_MODEL || '').trim();
  if (envProvider) {
    return { provider: envProvider, model: envModel || 'deepseek-flash' };
  }
  const desktop = readDesktopDefaultModel(dshHome);
  if (HEADLESS_SAFE_PROVIDERS.has(desktop.provider)) return desktop;
  return { provider: 'deepseek-account', model: 'deepseek-flash' };
}

function writeTempCredentialPatch(dshHome) {
  const { provider, model } = resolveHeadlessModel(dshHome);
  const patchFile = path.join(os.tmpdir(), `dsh-bridge-patch-${crypto.randomUUID()}.yml`);
  const content = [
    '- id: credentials',
    '  disabled: false',
    '- id: authorization',
    '  disabled: false',
    '- id: deepseek-account',
    '  disabled: false',
    '- id: agent-default-model',
    '  config:',
    `    provider: ${provider}`,
    `    model: ${model}`,
    '',
  ].join('\n');
  fs.writeFileSync(patchFile, content, 'utf8');
  return patchFile;
}

/**
 * Execute a one-shot headless turn via `dsh --profile <headless-profile> "<prompt>"`.
 *
 * The bundled `headless` profile disables the credential / authorization /
 * account-platform entries and defaults to an API-key route, so a bare run
 * fails with `MISSING_CREDENTIAL`, `ACCOUNT_SIGN_IN_REQUIRED`, or — when the
 * inherited default provider is a connector that only exists in the desktop
 * profile — `NO_ADAPTER`. On any of those, retry once with a temporary
 * `--patch` that re-enables the local credential store and pins a provider the
 * headless profile can actually serve.
 */
export async function runTurn({ profile: profileInput = 'web', prompt, timeoutMs = DEFAULT_TURN_TIMEOUT_MS }) {
  let profile;
  try {
    profile = validateProfileName(profileInput);
  } catch (err) {
    return { ok: false, text: '', log: err.message };
  }

  if (typeof prompt !== 'string' || !prompt.trim()) {
    return { ok: false, text: '', log: 'prompt must be a non-empty string' };
  }

  const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : DEFAULT_TURN_TIMEOUT_MS;

  const runtime = resolveRuntime();
  if (!runtime.ok) {
    return { ok: false, text: '', log: runtime.problems.join('; ') };
  }

  const targetProfile = profileSupportsHeadless(runtime.dshHome, profile) ? profile : 'headless';
  const env = buildChildEnv(runtime, null);

  let res = await runChildProcess(
    runtime.nodeBin,
    [runtime.dshEntry, '--profile', targetProfile, prompt],
    { env, timeoutMs: effectiveTimeout },
  );

  // Bundled headless disables stored credentials by default; fall back to local account store if needed.
  const NEEDS_CREDENTIAL_PATCH = [
    'MISSING_CREDENTIAL',
    'ACCOUNT_SIGN_IN_REQUIRED',
    'NO_ADAPTER',
  ];
  if (
    res.exitCode !== 0 &&
    !res.timedOut &&
    !envNonEmpty('DEEPSEEK_API_KEY') &&
    NEEDS_CREDENTIAL_PATCH.some((marker) => res.stderr.includes(marker))
  ) {
    const patchFile = writeTempCredentialPatch(runtime.dshHome);
    try {
      res = await runChildProcess(
        runtime.nodeBin,
        [runtime.dshEntry, '--profile', targetProfile, '--patch', patchFile, prompt],
        { env, timeoutMs: effectiveTimeout },
      );
    } finally {
      try {
        fs.unlinkSync(patchFile);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  if (res.timedOut) {
    return { ok: false, text: '', log: `dsh headless timed out after ${effectiveTimeout}ms` };
  }

  const stdout = res.stdout.trim();
  const stderr = res.stderr.trim();
  if (res.exitCode === 0) {
    return { ok: true, text: stdout || stderr };
  }

  const combined = [stdout, stderr].filter(Boolean).join('\n');
  return {
    ok: false,
    text: '',
    log: truncateTail(combined || `dsh headless exited with code ${res.exitCode}`),
  };
}
