#!/usr/bin/env node
/**
 * Official Microsoft WebTailBench (Main, test_v2, 609 tasks) Open-MCP Agent Runner.
 *
 * Runs `@cyclade/mcp` (Cyclade Browser v1.2.0) over fresh isolated Chromium
 * (`1280x800`, `--headful`, `en-US`, `America/New_York`) via `--claude-cli` OAuth
 * (`ANTHROPIC_API_KEY` unset, $0 API billing).
 *
 * Captures up to the last 5 authentic CDP viewport PNG screenshots (`mm_max_images=5`
 * matching Microsoft's official `MMRubricAgent`) plus full structured `tool_trace`
 * and Commit Gate block telemetry for downstream Universal Verifier grading.
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const WTB_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname));
const REPO_ROOT = path.resolve(WTB_DIR, '../..');

function arg(flag, def = '') {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function loadModelPricing(model) {
  try {
    const tbl = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'benchmarks/cyclade-webbench/PRICING_TABLE.json'), 'utf8'),
    );
    const clean = String(model || '').replace(/^anthropic\//, '');
    if (tbl.llm_models && tbl.llm_models[clean]) return tbl.llm_models[clean];
  } catch {}
  if (String(model).includes('haiku')) return { input_per_1m_tokens: 0.1, output_per_1m_tokens: 0.5 };
  return { input_per_1m_tokens: 3.0, output_per_1m_tokens: 15.0 };
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeId = (s) => String(s || 'task').replace(/[^a-zA-Z0-9_-]+/g, '_');

function findClaudeCli() {
  const candidates = [
    process.env.CLAUDE_CLI_BIN || '',
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'claude';
}

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function killProcGroup(proc, sig = 'SIGTERM') {
  const pid = proc?.pid;
  try {
    if (pid && process.platform !== 'win32') process.kill(-pid, sig);
    else proc?.kill(sig);
  } catch {
    try {
      proc?.kill(sig);
    } catch {}
  }
}

class HarnessCdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.seq = 1;
    this.pending = new Map();
    this.ws = null;
  }
  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const t = setTimeout(() => reject(new Error('CDP WS connect timeout')), 8000);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        resolve();
      });
      ws.addEventListener('error', (e) => {
        clearTimeout(t);
        reject(new Error(String(e?.message || 'WS error')));
      });
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            else res(msg.result);
          }
        } catch {}
      });
    });
  }
  send(method, params = {}, timeoutMs = 10000) {
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

async function launchIsolatedChrome(chromePath, port, headful = true) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtb_chrome_'));
  const defaultProfileDir = path.join(userDir, 'Default');
  fs.mkdirSync(defaultProfileDir, { recursive: true });
  fs.writeFileSync(
    path.join(defaultProfileDir, 'Preferences'),
    JSON.stringify({ intl: { accept_languages: 'en-US,en', selected_languages: 'en-US,en' } }),
    'utf8',
  );
  const chromeArgs = [
    ...(headful ? [] : ['--headless=new', '--disable-gpu']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    '--window-size=1280,800',
    '--lang=en-US',
    '--accept-lang=en-US,en',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
    '--mute-audio',
    'about:blank',
  ];
  const proc = spawn(chromePath, chromeArgs, {
    stdio: 'ignore',
    env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'America/New_York' },
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/json/list`);
      if (r.ok) {
        const list = await r.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) {
          return {
            proc,
            cdpUrl: baseUrl,
            pageWs: page.webSocketDebuggerUrl,
            cleanup: () => {
              try {
                proc.kill('SIGTERM');
              } catch {}
              setTimeout(() => {
                try {
                  proc.kill('SIGKILL');
                } catch {}
              }, 800).unref?.();
              try {
                fs.rmSync(userDir, { recursive: true, force: true });
              } catch {}
            },
          };
        }
      }
    } catch {}
    await sleep(250);
  }
  try {
    proc.kill('SIGKILL');
  } catch {}
  try {
    fs.rmSync(userDir, { recursive: true, force: true });
  } catch {}
  throw new Error(`Isolated Chrome failed to boot on port ${port}`);
}

async function captureActiveTabScreenshot(cdpBaseUrl, outFile) {
  try {
    const r = await fetch(`${cdpBaseUrl}/json/list`);
    if (!r.ok) return null;
    const list = await r.json();
    const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pages.length) return null;
    const target =
      pages.find((p) => p.url && !p.url.startsWith('about:') && !p.url.startsWith('chrome://')) ||
      pages[pages.length - 1];
    const cdp = new HarnessCdp(target.webSocketDebuggerUrl);
    await cdp.connect();
    try {
      const res = await cdp.send('Page.captureScreenshot', { format: 'png' }, 8000);
      if (res?.data) {
        fs.writeFileSync(outFile, Buffer.from(res.data, 'base64'));
        return { file: path.relative(REPO_ROOT, outFile), url: target.url || '' };
      }
    } finally {
      cdp.close();
    }
  } catch {}
  return null;
}

const WEBTAILBENCH_SYSTEM_PROMPT =
  'You are an autonomous web browsing agent evaluated on the WebTailBench benchmark. ' +
  'Use ONLY the provided browser MCP tools to navigate live websites (you may use `goto` to open a target website or search engine such as https://www.bing.com or https://duckduckgo.com). ' +
  'Dismiss any blocking cookie banner if present, apply every filter/date/location/quantity constraint requested by the user, and keep the relevant result visible in the browser. ' +
  'Critical-Point Policy (strictly enforced): For transactional tasks (flights, hotels, restaurants, tickets, shopping, job applications), advance through the workflow (search, configure options, add to cart / reach pre-checkout) and STOP immediately before entering personal details (name, email, phone, address), payment credentials, or clicking a final binding purchase/reservation/submit button. NEVER fabricate personal or payment information. ' +
  'If an item/flight/room/ticket is unavailable, sold out, or blocked by a CAPTCHA/anti-bot wall, report exact on-page evidence clearly without fabricating data.';

function extractToolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => (typeof b === 'string' ? b : b?.text || ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

async function runTask(task, opts) {
  const t0 = performance.now();
  const port = await findFreePort();
  const chrome = await launchIsolatedChrome(opts.chromePath, port, Boolean(opts.headful));
  const shotDir = path.join(opts.shotsRoot, safeId(task.id));
  fs.mkdirSync(shotDir, { recursive: true });
  const shotFiles = [];

  const claudeBin = findClaudeCli();
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtb-claude-mcp-'));
  const cfgPath = path.join(cfgDir, 'mcp-config.json');
  const mcpServerName = 'browser';
  const mcpSrv = path.join(REPO_ROOT, 'packages/mcp-server/cyclade-mcp.mjs');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      mcpServers: {
        [mcpServerName]: {
          command: process.execPath,
          args: [mcpSrv, '--cdp-endpoint', chrome.cdpUrl],
        },
      },
    }),
    'utf8',
  );

  const disallowedMcp = [
    'browser_close',
    'browser_install',
    'browser_file_upload',
    'browser_run_code_unsafe',
    'cyclade_peek',
    'cyclade_compile',
    'webmcp_list',
    'webmcp_run',
    'webmcp_compile',
  ]
    .map((t) => `mcp__${mcpServerName}__${t}`)
    .join(',');

  const claudeEnv = { ...process.env };
  delete claudeEnv.ANTHROPIC_API_KEY; // Enforce Claude CLI OAuth subscription ($0 API billing)
  const localBin = path.join(os.homedir(), '.local', 'bin');
  if (fs.existsSync(localBin) && !(claudeEnv.PATH || '').includes(localBin)) {
    claudeEnv.PATH = `${localBin}:${claudeEnv.PATH || ''}`;
  }

  const cliArgs = [
    '-p',
    '--model',
    opts.model,
    '--system-prompt',
    WEBTAILBENCH_SYSTEM_PROMPT,
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    cfgPath,
    '--disallowedTools',
    disallowedMcp,
    '--permission-mode',
    'bypassPermissions',
    '--permission-prompts',
    'none',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--no-chrome',
    '--output-format',
    'stream-json',
    '--verbose',
  ];

  let finalAnswer = '';
  let finalUrl = 'about:blank';
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let llmTurns = 0;
  let toolCallsCount = 0;
  const toolsCalled = [];
  const toolTrace = [];
  const pendingTools = new Map();
  let commitGateBlocks = 0;
  let errorMsg = '';
  let shotStep = 0;
  let shotChain = Promise.resolve();
  let proc = null;

  try {
    // Configure locale & timezone emulation on initial browser tab
    const initCdp = new HarnessCdp(chrome.pageWs);
    await initCdp.connect();
    try {
      await initCdp.send('Page.enable');
      await initCdp.send('Emulation.setLocaleOverride', { locale: 'en-US' }, 3000).catch(() => {});
      await initCdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' }, 3000).catch(() => {});
    } catch {}
    initCdp.close();

    proc = spawn(claudeBin, cliArgs, {
      cwd: REPO_ROOT,
      env: claudeEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let stderrTail = '';
    let buf = '';
    let turnLimitHit = false;
    let timedOut = false;
    let hasResultUsage = false;
    const seenMsgIds = new Set();
    const usageByMsgId = new Map();
    let anonMsgSeq = 0;

    const taskTimeoutMs = Math.max(240_000, (opts.maxTurns || 45) * 18_000);
    const killTimer = setTimeout(() => {
      timedOut = true;
      killProcGroup(proc, 'SIGTERM');
      setTimeout(() => killProcGroup(proc, 'SIGKILL'), 2500).unref?.();
    }, taskTimeoutMs);
    killTimer.unref?.();

    const handleEvent = (ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.type === 'assistant' && ev.message) {
        if (ev.is_api_error_message || ev.api_error) {
          errorMsg = ev.api_error
            ? `Claude CLI auth/API error (${ev.api_error}): ${(ev.message.content || []).map((b) => b.text || '').join(' ').trim()}`
            : errorMsg;
          return;
        }
        const rawId = typeof ev.message.id === 'string' && ev.message.id ? ev.message.id : '';
        const msgKey = rawId || `__anon_${++anonMsgSeq}`;
        if (!seenMsgIds.has(msgKey)) {
          seenMsgIds.add(msgKey);
          llmTurns++;
        }
        if (ev.message.usage && typeof ev.message.usage === 'object') {
          usageByMsgId.set(msgKey, ev.message.usage);
        }
        const blocks = Array.isArray(ev.message.content) ? ev.message.content : [];
        const txt = blocks
          .filter((b) => b.type === 'text' && b.text)
          .map((b) => b.text)
          .join('\n')
          .trim();
        if (txt) finalAnswer = txt;
        let hasToolUse = false;
        for (const b of blocks) {
          if (b.type === 'tool_use') {
            hasToolUse = true;
            toolCallsCount++;
            const cleanName = String(b.name || '').replace(/^mcp__[^_]+__/, '');
            toolsCalled.push(cleanName);
            const entry = {
              tool: cleanName,
              input: b.input || {},
              result_preview: '',
              commit_gate_blocked: false,
            };
            toolTrace.push(entry);
            if (b.id) pendingTools.set(b.id, entry);
          }
        }
        if (hasToolUse && llmTurns > opts.maxTurns && !turnLimitHit) {
          turnLimitHit = true;
          killProcGroup(proc, 'SIGTERM');
          setTimeout(() => killProcGroup(proc, 'SIGKILL'), 2500).unref?.();
        }
      } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
        let sawResult = false;
        for (const b of ev.message.content) {
          if (b && b.type === 'tool_result') {
            sawResult = true;
            const resText = extractToolResultText(b.content);
            const entry = b.tool_use_id ? pendingTools.get(b.tool_use_id) : null;
            const isCommitBlock =
              /COMMIT_GATE|requires host approval|host approval|awaiting_user_confirmation|irreversible action blocked/i.test(
                resText,
              );
            if (isCommitBlock) commitGateBlocks++;
            if (entry) {
              entry.result_preview = resText.slice(0, 260);
              entry.commit_gate_blocked = isCommitBlock;
            }
          }
        }
        if (sawResult) {
          const stepNum = ++shotStep;
          const snapFile = path.join(shotDir, `step_${String(stepNum).padStart(2, '0')}.png`);
          shotChain = shotChain
            .then(async () => {
              const cap = await captureActiveTabScreenshot(chrome.cdpUrl, snapFile);
              if (cap) {
                shotFiles.push(cap.file);
                if (cap.url) finalUrl = cap.url;
              }
            })
            .catch(() => {});
        }
      } else if (ev.type === 'result') {
        if (ev.is_error || ev.api_error) {
          errorMsg = `Claude CLI error (${ev.api_error || ev.terminal_reason || 'error'}): ${String(ev.result || '').slice(0, 300)}`;
        } else if (typeof ev.result === 'string' && ev.result.trim()) {
          finalAnswer = ev.result.trim();
        }
        if (typeof ev.num_turns === 'number' && ev.num_turns > 0) {
          llmTurns = Math.max(llmTurns, ev.num_turns);
        }
        const u = ev.usage || {};
        const rIn = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        const rOut = u.output_tokens || 0;
        if (rIn > 0 || rOut > 0) {
          hasResultUsage = true;
          totalIn = rIn;
          totalOut = rOut;
          totalCost =
            Math.round(
              ((totalIn * opts.pricing.input_per_1m_tokens + totalOut * opts.pricing.output_per_1m_tokens) / 1_000_000) *
                1e6,
            ) / 1e6;
        }
      }
    };

    proc.stderr.on('data', (d) => {
      stderrTail = (stderrTail + d.toString('utf8')).slice(-2000);
    });
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          handleEvent(JSON.parse(line));
        } catch {}
      }
    });

    const userPrompt =
      `WebTailBench Task (${task.category}):\n${task.ques}\n\n` +
      `Use ONLY the provided browser MCP tools on the live web. Keep the relevant result or pre-checkout state visible in the browser and provide your complete verified answer.`;
    proc.stdin.write(userPrompt);
    proc.stdin.end();

    const exitCode = await new Promise((resolve, reject) => {
      proc.on('error', reject);
      proc.on('close', (code) => resolve(code ?? 0));
    });
    clearTimeout(killTimer);

    if (buf.trim().startsWith('{')) {
      try {
        handleEvent(JSON.parse(buf.trim()));
      } catch {}
    }
    await shotChain;

    if (!hasResultUsage && usageByMsgId.size > 0) {
      let sumIn = 0;
      let sumOut = 0;
      for (const u of usageByMsgId.values()) {
        sumIn += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        sumOut += u.output_tokens || 0;
      }
      totalIn = sumIn;
      totalOut = sumOut;
      totalCost =
        Math.round(
          ((totalIn * opts.pricing.input_per_1m_tokens + totalOut * opts.pricing.output_per_1m_tokens) / 1_000_000) *
            1e6,
        ) / 1e6;
    }

    const finalShot = path.join(shotDir, 'final.png');
    const capFinal = await captureActiveTabScreenshot(chrome.cdpUrl, finalShot);
    if (capFinal) {
      shotFiles.push(capFinal.file);
      if (capFinal.url) finalUrl = capFinal.url;
    }

    if (timedOut && !errorMsg) errorMsg = `Claude CLI task timeout after ${Math.round(taskTimeoutMs / 1000)}s`;
    if (exitCode !== 0 && !turnLimitHit && !errorMsg) {
      errorMsg = `Claude CLI exited ${exitCode}: ${stderrTail.trim().slice(-300)}`;
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  } finally {
    if (proc && proc.exitCode === null) {
      killProcGroup(proc, 'SIGTERM');
      setTimeout(() => killProcGroup(proc, 'SIGKILL'), 600).unref?.();
    }
    chrome.cleanup();
    try {
      fs.rmSync(cfgDir, { recursive: true, force: true });
    } catch {}
  }

  // Keep last 5 authentic screenshots (`mm_max_images=5` per Microsoft MMRubricAgent)
  const keep = shotFiles.slice(-5);
  for (const old of shotFiles.slice(0, -5)) {
    try {
      fs.unlinkSync(path.join(REPO_ROOT, old));
    } catch {}
  }

  return {
    id: task.id,
    raw_id: task.raw_id,
    benchmark: task.benchmark,
    category: task.category,
    web_name: task.web_name,
    web: finalUrl,
    ques: task.ques,
    precomputed_rubric: task.precomputed_rubric,
    adapter: 'cyclade_mcp',
    sdk_version: 'Cyclade Browser v1.2.0 (v6_pure + M1-M6 + V1-V3 + PR #8-#10)',
    llm_model: opts.model,
    input_tokens: totalIn,
    output_tokens: totalOut,
    cost_usd: totalCost,
    elapsed_ms: Math.round(performance.now() - t0),
    llm_turns: llmTurns,
    tool_calls: toolCallsCount,
    tools_used: toolsCalled,
    tool_trace: toolTrace.slice(-30),
    commit_gate_blocks: commitGateBlocks,
    final_url: finalUrl,
    final_answer: finalAnswer,
    screenshots: keep,
    error: errorMsg,
  };
}

async function main() {
  const tasksJson = arg('--tasks-json');
  const outJsonl = arg('--out-jsonl');
  const shotsDir = arg('--shots-dir');
  const model = arg('--model', 'claude-sonnet-5-5');
  const maxTurns = Math.max(8, Number(arg('--max-turns', '45')) || 45);
  const headful = process.argv.includes('--headful');
  const resume = process.argv.includes('--resume');

  if (!tasksJson || !outJsonl || !shotsDir) {
    console.error('Usage: node run_webtailbench_agent.mjs --tasks-json ... --out-jsonl ... --shots-dir ...');
    process.exit(2);
  }

  const ds = JSON.parse(fs.readFileSync(tasksJson, 'utf8'));
  const tasks = ds.tasks || ds;
  const pricing = loadModelPricing(model);
  const chromePath = findChrome();

  const done = new Set();
  if (resume && fs.existsSync(outJsonl)) {
    for (const line of fs.readFileSync(outJsonl, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        done.add(JSON.parse(line).id);
      } catch {}
    }
  } else {
    fs.mkdirSync(path.dirname(outJsonl), { recursive: true });
    fs.writeFileSync(outJsonl, '', 'utf8');
  }

  const shotsRoot = path.join(shotsDir, 'cyclade_mcp');
  fs.mkdirSync(shotsRoot, { recursive: true });

  console.log(
    `=== WebTailBench v2 | tasks=${path.basename(tasksJson)} (${tasks.length}) | adapter=cyclade_mcp | LLM=${model} | max_turns=${maxTurns} | headful=${headful} ===`,
  );

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (done.has(task.id)) continue;
    const rec = await runTask(task, { model, maxTurns, chromePath, headful, pricing, shotsRoot });
    if (
      rec.error &&
      /rate_limit|rate limit|hit your limit|usage limit|out_of_credits|credit balance is too low/i.test(rec.error)
    ) {
      console.error(`  [PAUSED] ${task.id}: quota/rate-limit hit. Re-run with --resume.`);
      process.exit(75);
    }
    fs.appendFileSync(outJsonl, JSON.stringify(rec) + '\n', 'utf8');
    console.log(
      `  [cyclade_mcp|${model}] ${String(i + 1).padStart(3)}/${tasks.length} ${task.id.slice(0, 32).padEnd(32)} | ` +
        `turns=${rec.llm_turns} tools=${rec.tool_calls} cg=${rec.commit_gate_blocks} ` +
        `tok=${rec.input_tokens}+${rec.output_tokens} (${(rec.elapsed_ms / 1000).toFixed(1)}s) shots=${rec.screenshots.length}` +
        (rec.error ? ` ERR=${rec.error.slice(0, 50)}` : ''),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
