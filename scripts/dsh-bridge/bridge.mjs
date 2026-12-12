#!/usr/bin/env node
import http from 'node:http';
import { killActiveChildren, listPlugins, managePlugins, resolveRuntime, runTurn } from './dsh.mjs';
import { startMcpServer } from './mcp.mjs';

const MAX_BODY_BYTES = 1024 * 1024;

function parseArgs(argv) {
  const opts = {
    mode: 'http',
    port: Number(process.env.DSH_BRIDGE_PORT || 7717),
    host: process.env.DSH_BRIDGE_HOST || '127.0.0.1',
    profile: process.env.DSH_BRIDGE_PROFILE || 'web',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length);
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      opts.port = Number(arg.slice('--port='.length));
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      opts.host = arg.slice('--host='.length);
    } else if (arg === '--profile' && argv[i + 1]) {
      opts.profile = argv[++i];
    } else if (arg.startsWith('--profile=')) {
      opts.profile = arg.slice('--profile='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.mode !== 'http' && opts.mode !== 'mcp') {
    throw new Error(`Unsupported --mode: ${opts.mode} (expected http or mcp)`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`Invalid --port: ${opts.port}`);
  }
  return opts;
}

function printHelp() {
  process.stderr.write(
    [
      'Usage: bridge.mjs [options]',
      '',
      'Options:',
      '  --mode <http|mcp>    Bridge transport mode (default: http)',
      '  --port <number>      HTTP listen port (default: 7717)',
      '  --host <host>        HTTP bind host (default: 127.0.0.1)',
      '  --profile <name>     Default DSH profile (default: web)',
      '  -h, --help           Show help',
      '',
    ].join('\n'),
  );
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

// 请求体不合格时的统一响应：超大 body 用 413，其余按契约返回 400 bad json。
function sendBodyError(res, err) {
  if (err && err.code === 'PAYLOAD_TOO_LARGE') {
    sendJson(res, 413, { ok: false, log: 'payload too large' });
    return;
  }
  sendJson(res, 400, { ok: false, log: 'bad json' });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (code, message) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(Object.assign(new Error(message), { code }));
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      // 超限后不再缓存，但也不 destroy：连接留着才能把 413 写回去。
      if (total > MAX_BODY_BYTES) {
        fail('PAYLOAD_TOO_LARGE', 'payload too large');
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        settled = true;
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          fail('BAD_JSON', 'bad json');
          return;
        }
        settled = true;
        resolve(parsed);
      } catch {
        fail('BAD_JSON', 'bad json');
      }
    });

    req.on('error', () => fail('BAD_JSON', 'bad json'));
  });
}

function resolveEffectiveProfile(queryProfile, bodyProfile, defaultProfile) {
  if (typeof queryProfile === 'string' && queryProfile.trim()) {
    return queryProfile.trim();
  }
  if (typeof bodyProfile === 'string' && bodyProfile.trim()) {
    return bodyProfile.trim();
  }
  return defaultProfile;
}

function startHttpServer({ host, port, profile: defaultProfile }) {
  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const queryProfile = url.searchParams.get('profile');

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        const runtime = resolveRuntime();
        const profile = resolveEffectiveProfile(queryProfile, null, defaultProfile);
        sendJson(res, 200, {
          ok: runtime.ok,
          profile,
          dshVersion: runtime.version,
          uptime: Number(process.uptime().toFixed(1)),
          ...(runtime.problems.length > 0 ? { problems: runtime.problems } : {}),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/plugins') {
        const profile = resolveEffectiveProfile(queryProfile, null, defaultProfile);
        try {
          const data = listPlugins(profile);
          sendJson(res, 200, data);
        } catch (err) {
          sendJson(res, 200, { ok: false, log: err.message });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/plugins') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendBodyError(res, err);
          return;
        }
        const profile = resolveEffectiveProfile(queryProfile, body.profile, defaultProfile);
        const result = await managePlugins({
          profile,
          action: body.action,
          packages: body.packages,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/turn') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendBodyError(res, err);
          return;
        }
        const profile = resolveEffectiveProfile(queryProfile, body.profile, defaultProfile);
        const result = await runTurn({
          profile,
          prompt: body.prompt,
          timeoutMs: body.timeoutMs,
        });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { ok: false, log: 'not found' });
    } catch (err) {
      process.stderr.write(`[dsh-bridge:http] Error: ${err?.stack || err}\n`);
      sendJson(res, 200, { ok: false, log: err?.message || 'internal error' });
    }
  });

  // listen 的错误是异步事件，不接住就会以 Unhandled 'error' 事件的异常栈退出。
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      process.stderr.write(`[dsh-bridge:http] Port ${port} is already in use on ${host}\n`);
    } else {
      process.stderr.write(`[dsh-bridge:http] Failed to start HTTP server: ${err?.message || err}\n`);
    }
    process.exit(1);
  });

  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    process.stderr.write(
      `[dsh-bridge:http] listening on http://${host}:${actualPort} (defaultProfile=${defaultProfile})\n`,
    );
  });

  const shutdown = () => {
    // 先收掉正在跑的 dsh 子进程，避免父进程退出后留下孤儿。
    killActiveChildren('SIGTERM');
    setTimeout(() => killActiveChildren('SIGKILL'), 800).unref();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.mode === 'mcp') {
    startMcpServer({ defaultProfile: opts.profile });
  } else {
    startHttpServer(opts);
  }
} catch (err) {
  process.stderr.write(`[dsh-bridge] ${err.message}\n`);
  process.exit(1);
}
