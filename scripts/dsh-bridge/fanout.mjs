#!/usr/bin/env node
/**
 * fanout.mjs — 把一个任务清单拆给多个独立 DSH agent 并行执行，再机械合并成一份报告。
 *
 * 设计目标：让「拆分工作」和「拼接合并」都不依赖主 agent 的上下文。
 * 每个任务是独立进程、独立上下文；合并只是把各自的结构化报告按顺序拼起来，
 * 不做任何需要理解的改写，所以低配模型也能跑这一段。
 *
 * 用法：
 *   node scripts/dsh-bridge/fanout.mjs --tasks design/fanout-tasks.json
 *   node scripts/dsh-bridge/fanout.mjs --tasks design/fanout-tasks.json --concurrency 2 --dry-run
 *
 * 任务清单格式（JSON 数组）：
 *   [
 *     { "id": "t2", "brief": "design/task-t2-theater.md", "constraints": ["...", "..."] },
 *     { "id": "t4", "prompt": "直接写完整的 prompt", "timeoutMs": 600000 }
 *   ]
 *
 * 有 `brief` 时会自动套用统一的外壳提示词（读 brief → 改指定文件 → 自己验证 → 固定格式报告），
 * 有 `prompt` 时原样使用。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runTurn, resolveRuntime } from './dsh.mjs';

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_TIMEOUT_MS = 900000;
const DEFAULT_OUT_DIR = '.dsh-fanout';

const REPORT_HEADER = [
  '你是一个独立的执行单元，只负责这一件事，不要扩展范围。',
  '',
  '必须遵守：',
  '1. 不要 git commit，不要 git push，不要跑 tauri build（构建极慢且会锁住 target 目录）。',
  '2. 前端禁止直接 fetch 本地 HTTP（CSP 只放行 ipc:），必须走 Tauri invoke。',
  '3. 复用已有工具函数，不要重复定义同名函数。',
  '4. 新增 Tauri 命令必须同时登记三处：src-tauri/build.rs 的 APP_COMMANDS、',
  '   src-tauri/capabilities/manager.json 的 allow-<kebab-case>、src-tauri/src/lib.rs 的 generate_handler!。',
  '5. 改完必须自己把验证命令真实跑一遍，不许只声称通过。',
  '',
  '验证命令（bash 是干净环境，需要先装好 PATH）：',
  '  export PATH="$HOME/.cargo/bin:$PATH"',
  '  source ~/.nvm/nvm.sh && nvm use v26.15.0',
  '  (cd src-tauri && cargo check --target x86_64-apple-darwin --release)',
  '  NODE_ENV=development npx tsc --noEmit',
  '',
  '报告格式（严格照抄标题，不要加别的章节）：',
  '## 改了哪些文件',
  '（每行：路径 — 改了什么）',
  '## 实现要点',
  '（3~6 行，说明关键决策）',
  '## 验证结果',
  'cargo check: <通过/失败 + 关键输出>',
  'tsc: <通过/失败 + 错误数>',
  '## 未完成 / 风险',
  '（没有就写「无」）',
  '',
];

function usage() {
  return [
    'fanout.mjs — 并行派发任务给独立 DSH agent',
    '',
    '  --tasks <file>         任务清单 JSON（必填）',
    '  --out <dir>            输出目录，默认 .dsh-fanout',
    '  --concurrency <n>      并发数，默认 2',
    '  --profile <name>       DSH profile 透传，默认 web',
    '  --timeout <ms>         单个任务默认超时，默认 900000',
    '  --only <id,id>         只跑指定 id',
    '  --dry-run              只打印计划，不真的发包',
    '  -h, --help             显示本帮助',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    tasks: null,
    out: DEFAULT_OUT_DIR,
    concurrency: DEFAULT_CONCURRENCY,
    profile: process.env.DSH_BRIDGE_PROFILE || 'web',
    timeout: DEFAULT_TIMEOUT_MS,
    only: null,
    dryRun: false,
    help: false,
  };
  const take = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} 缺少取值`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--tasks') opts.tasks = take(i++, '--tasks');
    else if (a.startsWith('--tasks=')) opts.tasks = a.slice('--tasks='.length);
    else if (a === '--out') opts.out = take(i++, '--out');
    else if (a.startsWith('--out=')) opts.out = a.slice('--out='.length);
    else if (a === '--concurrency') opts.concurrency = Number(take(i++, '--concurrency'));
    else if (a.startsWith('--concurrency=')) opts.concurrency = Number(a.slice('--concurrency='.length));
    else if (a === '--profile') opts.profile = take(i++, '--profile');
    else if (a.startsWith('--profile=')) opts.profile = a.slice('--profile='.length);
    else if (a === '--timeout') opts.timeout = Number(take(i++, '--timeout'));
    else if (a.startsWith('--timeout=')) opts.timeout = Number(a.slice('--timeout='.length));
    else if (a === '--only') opts.only = take(i++, '--only').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith('--only=')) opts.only = a.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!Number.isFinite(opts.concurrency) || opts.concurrency < 1) opts.concurrency = DEFAULT_CONCURRENCY;
  if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) opts.timeout = DEFAULT_TIMEOUT_MS;
  return opts;
}

function readTasks(file) {
  const raw = fs.readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`任务清单不是合法 JSON：${err.message}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('任务清单必须是非空数组');
  return parsed.map((t, idx) => {
    if (!t || typeof t !== 'object') throw new Error(`第 ${idx + 1} 项不是对象`);
    const id = String(t.id || `task-${idx + 1}`).trim();
    if (!id) throw new Error(`第 ${idx + 1} 项缺少 id`);
    if (!t.brief && !t.prompt) throw new Error(`任务 ${id} 必须提供 brief 或 prompt`);
    return {
      id,
      brief: t.brief ? path.resolve(t.brief) : null,
      prompt: typeof t.prompt === 'string' ? t.prompt : null,
      constraints: Array.isArray(t.constraints) ? t.constraints.map(String) : [],
      files: Array.isArray(t.files) ? t.files.map(String) : [],
      timeoutMs: Number.isFinite(Number(t.timeoutMs)) && Number(t.timeoutMs) > 0
        ? Number(t.timeoutMs)
        : null,
    };
  });
}

function composePrompt(task) {
  if (task.prompt) return task.prompt;
  const lines = [...REPORT_HEADER];
  lines.push(`需求文档：${task.brief}`, '先完整读一遍这份文档，再动手。', '');
  if (task.files.length > 0) {
    lines.push('只允许改这些文件：', ...task.files.map((f) => `  - ${f}`), '');
  }
  if (task.constraints.length > 0) {
    lines.push('额外约束：', ...task.constraints.map((c, i) => `${i + 1}. ${c}`), '');
  }
  lines.push(`任务 id 是 ${task.id}，报告里不需要重复它。`);
  return lines.join('\n');
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const idx = next;
      next += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function buildReport({ runId, profile, entries }) {
  const lines = [
    `# fanout 汇总 ${runId}`,
    '',
    `- profile：\`${profile}\``,
    `- 任务数：${entries.length}`,
    `- 成功：${entries.filter((e) => e.ok).length}`,
    `- 失败：${entries.filter((e) => !e.ok).length}`,
    `- 生成时间：${new Date().toISOString()}`,
    '',
    '> 本文件由 fanout.mjs 机械拼接，未做理解性改写。',
    '',
  ];
  for (const e of entries) {
    lines.push('---', '', `## ${e.id}　${e.ok ? '✅ 完成' : '❌ 失败'}`, '');
    if (e.brief) lines.push(`需求文档：\`${e.brief}\``, '');
    if (e.files.length > 0) lines.push(`声明文件：${e.files.map((f) => `\`${f}\``).join('、')}`, '');
    lines.push(`耗时：${e.durationMs} ms`, '');
    if (e.ok) {
      lines.push(e.text.trim() || '（agent 返回了空正文）', '');
    } else {
      lines.push('```', (e.log || '（无日志）').trim(), '```', '');
    }
  }
  return lines.join('\n');
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`参数错误：${err.message}\n`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(usage());
    return;
  }
  if (!opts.tasks) {
    console.error(`缺少 --tasks\n\n${usage()}`);
    process.exitCode = 2;
    return;
  }

  let tasks;
  try {
    tasks = readTasks(opts.tasks);
  } catch (err) {
    console.error(`读取任务清单失败：${err.message}`);
    process.exitCode = 2;
    return;
  }
  if (opts.only) {
    const wanted = new Set(opts.only);
    tasks = tasks.filter((t) => wanted.has(t.id));
    if (tasks.length === 0) {
      console.error(`--only 没有匹配到任何任务：${opts.only.join(',')}`);
      process.exitCode = 2;
      return;
    }
  }

  const runtime = resolveRuntime();
  if (!runtime.ok) {
    console.error(`DSH 运行时不可用：${runtime.problems.join('; ')}`);
    process.exitCode = 1;
    return;
  }

  console.log(`fanout: ${tasks.length} 个任务，并发 ${opts.concurrency}，profile ${opts.profile}`);
  for (const t of tasks) {
    console.log(`  - ${t.id}${t.brief ? ` ← ${t.brief}` : '（内联 prompt）'}`);
  }

  if (opts.dryRun) {
    console.log('\n--- dry run，以下是每个任务实际会发出的 prompt ---');
    for (const t of tasks) {
      console.log(`\n===== ${t.id} =====\n${composePrompt(t)}`);
    }
    return;
  }

  const runId = `${stamp()}-${crypto.randomUUID().slice(0, 8)}`;
  const outDir = path.resolve(opts.out, runId);
  fs.mkdirSync(outDir, { recursive: true });

  const started = Date.now();
  const entries = await pool(tasks, opts.concurrency, async (task) => {
    const prompt = composePrompt(task);
    const timeoutMs = task.timeoutMs || opts.timeout;
    const t0 = Date.now();
    let res;
    try {
      res = await runTurn({ profile: opts.profile, prompt, timeoutMs });
    } catch (err) {
      res = { ok: false, text: '', log: err && err.message ? err.message : String(err) };
    }
    const durationMs = Date.now() - t0;
    const entry = {
      id: task.id,
      ok: Boolean(res && res.ok),
      text: (res && res.text) || '',
      log: (res && res.log) || '',
      brief: task.brief,
      files: task.files,
      durationMs,
    };
    fs.writeFileSync(path.join(outDir, `${task.id}.json`), JSON.stringify(entry, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(outDir, `${task.id}.md`),
      entry.ok ? entry.text : `# ${task.id} 失败\n\n\`\`\`\n${entry.log}\n\`\`\`\n`,
      'utf8',
    );
    console.log(`  ${entry.ok ? '✅' : '❌'} ${task.id}　${durationMs} ms`);
    if (!entry.ok) console.log(`     ${entry.log.split('\n').slice(-1)[0]}`);
    return entry;
  });

  const report = buildReport({ runId, profile: opts.profile, entries });
  const reportPath = path.join(outDir, 'report.md');
  fs.writeFileSync(reportPath, report, 'utf8');

  console.log(`\n总耗时 ${Date.now() - started} ms`);
  console.log(`输出目录 ${outDir}`);
  console.log(`汇总报告 ${reportPath}`);
  if (entries.some((e) => !e.ok)) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`fanout 失败：${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
