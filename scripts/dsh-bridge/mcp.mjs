import readline from 'node:readline';
import { killActiveChildren, listPlugins, managePlugins, runTurn } from './dsh.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = {
  name: 'dsh-bridge',
  version: '0.1.0',
};

const TOOLS = [
  {
    name: 'dsh_plugins_list',
    description: 'List installed DSH plugins and runtime status for a profile.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          description: 'DSH profile name (defaults to configured bridge profile, e.g. web).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_plugin_manage',
    description: 'Install or remove DSH plugins in a profile via dsh plugin.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          description: 'DSH profile name (defaults to configured bridge profile, e.g. web).',
        },
        action: {
          type: 'string',
          enum: ['add', 'remove'],
          description: 'Plugin action to execute.',
        },
        packages: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Package names or versioned specs.',
        },
      },
      required: ['action', 'packages'],
      additionalProperties: false,
    },
  },
  {
    name: 'dsh_turn',
    description: 'Run a one-shot headless turn through DSH and return its text response.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          description: 'DSH profile name (defaults to configured bridge profile, e.g. web).',
        },
        prompt: {
          type: 'string',
          description: 'Prompt text to send to dsh headless.',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
];

function logStderr(message) {
  process.stderr.write(`[dsh-bridge:mcp] ${message}\n`);
}

function sendFrame(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sendResult(id, result) {
  sendFrame({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendFrame({ jsonrpc: '2.0', id, error: { code, message } });
}

function toolResult(text, isError = false) {
  return {
    content: [{ type: 'text', text }],
    isError,
  };
}

async function handleToolCall(params, defaultProfile) {
  const name = params?.name;
  const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  const profile = typeof args.profile === 'string' && args.profile.trim()
    ? args.profile.trim()
    : defaultProfile;

  switch (name) {
    case 'dsh_plugins_list': {
      try {
        const result = listPlugins(profile);
        return toolResult(JSON.stringify(result, null, 2), false);
      } catch (err) {
        return toolResult(err.message, true);
      }
    }
    case 'dsh_plugin_manage': {
      const res = await managePlugins({
        profile,
        action: args.action,
        packages: args.packages,
      });
      return toolResult(res.log || (res.ok ? 'ok' : 'failed'), !res.ok);
    }
    case 'dsh_turn': {
      const res = await runTurn({
        profile,
        prompt: args.prompt,
      });
      if (res.ok) {
        return toolResult(res.text, false);
      }
      return toolResult(res.log || 'dsh_turn failed', true);
    }
    default:
      return toolResult(`Unknown tool: ${String(name)}`, true);
  }
}

async function handleMessage(msg, defaultProfile) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    sendError(null, -32600, 'Invalid Request');
    return;
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const { id, method, params } = msg;

  // Notifications (including notifications/initialized) must never receive a response.
  if (method === 'notifications/initialized' || !hasId) {
    return;
  }

  if (typeof method !== 'string') {
    sendError(id, -32600, 'Invalid Request');
    return;
  }

  switch (method) {
    case 'initialize':
      sendResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      break;
    case 'ping':
      sendResult(id, {});
      break;
    case 'tools/list':
      sendResult(id, { tools: TOOLS });
      break;
    case 'tools/call': {
      const result = await handleToolCall(params, defaultProfile);
      sendResult(id, result);
      break;
    }
    default:
      sendError(id, -32601, 'Method not found');
      break;
  }
}

/**
 * Start the newline-delimited JSON-RPC 2.0 MCP server over stdin/stdout.
 */
export function startMcpServer({ defaultProfile = 'web' } = {}) {
  logStderr(`MCP stdio server ready (defaultProfile=${defaultProfile})`);

  // 被信号终止时把正在跑的 dsh 子进程一起收掉，别留孤儿。
  const shutdown = () => {
    killActiveChildren('SIGTERM');
    setTimeout(() => {
      killActiveChildren('SIGKILL');
      process.exit(0);
    }, 250).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const inFlight = new Set();
  let stdinClosed = false;
  let exiting = false;

  const maybeExit = () => {
    if (exiting || !stdinClosed || inFlight.size > 0) return;
    exiting = true;
    // stdout 是管道时写入是异步的：直接 process.exit 会截断最后一帧。
    // 这里只标记退出码，让事件循环把已排队的协议帧刷干净后自然退出。
    process.exitCode = 0;
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      sendError(null, -32700, 'Parse error');
      return;
    }

    const task = handleMessage(msg, defaultProfile)
      .catch((err) => {
        logStderr(`Unhandled error: ${err?.stack || err}`);
        if (msg && typeof msg === 'object' && msg.id !== undefined) {
          sendError(msg.id, -32603, 'Internal error');
        }
      })
      .finally(() => {
        inFlight.delete(task);
        maybeExit();
      });

    inFlight.add(task);
  });

  rl.on('close', () => {
    stdinClosed = true;
    maybeExit();
  });
}
