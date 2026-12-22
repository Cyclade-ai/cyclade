/**
 * Official WebVoyager Open-MCP Agent Runner (Apples-to-Apples).
 *
 * Runs ANY stdio MCP browser server (`@cyclade/mcp`, `@playwright/mcp`, etc.) through the
 * EXACT same neutral Anthropic `tool_use` loop on identical isolated Chromium (`1280x800`),
 * capturing the last 3 authentic browser viewport PNG screenshots via independent CDP for
 * the official blind multimodal WebVoyager evaluator (`judge_webvoyager.py`).
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const WV_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname));
const REPO_ROOT = path.resolve(WV_DIR, '../..');

function arg(flag, def = '') {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function loadEnv() {
  const envFile = path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envFile)) return;
  for (const raw of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = raw.trim().match(/^([A-Z0-9_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

function loadModelPricing(model) {
  try {
    const tbl = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'benchmarks/cyclade-webbench/PRICING_TABLE.json'), 'utf8'));
    const clean = String(model || '').replace(/^anthropic\//, '');
    if (tbl.llm_models && tbl.llm_models[clean]) return tbl.llm_models[clean];
  } catch {}
  if (String(model).includes('haiku')) return { input_per_1m_tokens: 0.10, output_per_1m_tokens: 0.50 };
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

function killProcGroup(proc, sig = 'SIGTERM') {
  const pid = proc?.pid;
  try {
    if (pid && process.platform !== 'win32') process.kill(-pid, sig);
    else proc?.kill(sig);
  } catch {
    try { proc?.kill(sig); } catch {}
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
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); });
      ws.addEventListener('error', (e) => { clearTimeout(t); reject(new Error(String(e?.message || 'WS error'))); });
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
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function launchIsolatedChrome(chromePath, port, headful = false, envOpts = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv_chrome_'));
  const locale = String(envOpts.locale || 'en-US').trim() || 'en-US';
  const baseLang = locale.split(/[-_]/)[0] || 'en';
  const acceptLangs = locale.toLowerCase() === baseLang.toLowerCase() ? locale : `${locale},${baseLang}`;
  const timezone = String(envOpts.timezone || '').trim();
  const proxy = String(envOpts.proxy || '').trim();
  // Ensure Chrome genuinely sends Accept-Language even on non-English macOS hosts
  // (Chrome ignores --lang / --accept-lang alone unless intl.accept_languages is in Preferences).
  const defaultProfileDir = path.join(userDir, 'Default');
  fs.mkdirSync(defaultProfileDir, { recursive: true });
  fs.writeFileSync(
    path.join(defaultProfileDir, 'Preferences'),
    JSON.stringify({ intl: { accept_languages: acceptLangs, selected_languages: acceptLangs } }),
    'utf8',
  );
  const chromeArgs = [
    ...(headful ? [] : ['--headless=new', '--disable-gpu']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    '--window-size=1280,800',
    `--lang=${locale}`,
    `--accept-lang=${acceptLangs}`,
    ...(proxy ? [`--proxy-server=${proxy}`] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
    '--mute-audio',
    'about:blank',
  ];
  const proc = spawn(chromePath, chromeArgs, {
    stdio: 'ignore',
    env: {
      ...process.env,
      LANG: `${locale.replace('-', '_')}.UTF-8`,
      LC_ALL: `${locale.replace('-', '_')}.UTF-8`,
      LANGUAGE: `${locale.replace('-', '_')}:${baseLang}`,
      ...(timezone ? { TZ: timezone } : {}),
    },
  });
  const cdpUrl = `http://127.0.0.1:${port}`;
  let pageWs = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${cdpUrl}/json/list`);
      const arr = await r.json();
      const pg = arr.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (pg) { pageWs = pg.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(150);
  }
  if (!pageWs) {
    try { proc.kill('SIGKILL'); } catch {}
    throw new Error('Failed to start isolated Chromium');
  }
  return {
    cdpUrl,
    pageWs,
    cleanup: () => {
      try { proc.kill('SIGKILL'); } catch {}
      try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
    },
  };
}

async function captureActiveTabScreenshot(cdpUrl, outFile) {
  try {
    const r = await fetch(`${cdpUrl}/json/list`);
    const arr = await r.json();
    // Chrome `/json/list` orders the active / most recently opened tab first (index 0).
    const pages = arr.filter(
      (t) => t.type === 'page' && t.webSocketDebuggerUrl && !String(t.url || '').startsWith('devtools://'),
    );
    const active = pages.find((t) => /^https?:\/\//i.test(String(t.url || ''))) || pages[0];
    if (!active) return null;
    const cdp = new HarnessCdp(active.webSocketDebuggerUrl);
    await cdp.connect();
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }, 8000);
      if (shot?.data) {
        fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
        return { file: outFile, url: active.url || '' };
      }
    } finally {
      cdp.close();
    }
  } catch {}
  return null;
}

class McpStdioClient {
  constructor(cmd, args, cwd) {
    this.proc = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.seq = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderrTail = '';
    this.proc.stderr.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-2000);
    });
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let idx;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve, reject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        } catch {}
      }
    });
  }
  rpc(method, params = {}, timeoutMs = 30000) {
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP RPC timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'webvoyager-official-runner', version: '1.0.0' },
    });
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const res = await this.rpc('tools/list', {});
    return res?.tools || [];
  }
  async callTool(name, args = {}) {
    const res = await this.rpc('tools/call', { name, arguments: args }, 35000);
    const parts = [];
    for (const c of res?.content || []) {
      if (c.type === 'text' && c.text) parts.push(c.text);
      else if (c.type === 'image') parts.push('[image screenshot captured]');
    }
    let text = parts.join('\n');
    const fileMatch = text.match(/\[Snapshot\]\(([^)]+\.(?:yml|yaml|txt|md))\)/i);
    if (fileMatch && fs.existsSync(fileMatch[1])) {
      try { text += '\n' + fs.readFileSync(fileMatch[1], 'utf8'); } catch {}
    }
    return { text, isError: Boolean(res?.isError) };
  }
  close() {
    const pid = this.proc?.pid;
    try {
      if (pid && process.platform !== 'win32') process.kill(-pid, 'SIGTERM');
      else this.proc.kill('SIGTERM');
    } catch {
      try { this.proc.kill('SIGTERM'); } catch {}
    }
    setTimeout(() => {
      try {
        if (pid && process.platform !== 'win32') process.kill(-pid, 'SIGKILL');
        else this.proc.kill('SIGKILL');
      } catch {
        try { this.proc.kill('SIGKILL'); } catch {}
      }
    }, 600).unref?.();
  }
}

function windowToolText(s, maxHead = 12000, maxTail = 8000) {
  const txt = String(s || '');
  if (txt.length <= maxHead + maxTail + 200) return txt;
  return txt.slice(0, maxHead) + '\n... [middle truncated for context window] ...\n' + txt.slice(-maxTail);
}

function mcpToolsToAnthropic(mcpTools) {
  const blockedNames = new Set([
    'browser_close',
    'browser_install',
    'browser_file_upload',
    'browser_run_code_unsafe',
    'cyclade_peek',
    'cyclade_compile',
    'webmcp_list',
    'webmcp_run',
    'webmcp_compile',
  ]);
  return mcpTools
    .filter((t) => !blockedNames.has(t.name))
    .map((t) => {
      const schema = t.inputSchema && typeof t.inputSchema === 'object' ? { ...t.inputSchema } : { type: 'object', properties: {} };
      if (!schema.type) schema.type = 'object';
      if (!schema.properties) schema.properties = {};
      return {
        name: t.name,
        description: String(t.description || t.name).slice(0, 650),
        input_schema: schema,
      };
    });
}

function compactOldObservations(messages, keepLastObs) {
  if (!keepLastObs || keepLastObs <= 0) return messages;
  const toolTurnIndices = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user' && Array.isArray(messages[i].content)) {
      toolTurnIndices.push(i);
    }
  }
  if (toolTurnIndices.length <= keepLastObs) return messages;
  const compactSet = new Set(toolTurnIndices.slice(0, toolTurnIndices.length - keepLastObs));
  return messages.map((m, idx) => {
    if (!compactSet.has(idx)) return m;
    return {
      ...m,
      content: m.content.map((part) => {
        if (part.type !== 'tool_result' || typeof part.content !== 'string' || part.content.length <= 420) return part;
        const head = part.content.split('\n').slice(0, 3).join('\n').slice(0, 260);
        return { ...part, content: `${head}\n[earlier observation compacted — see latest turns]` };
      }),
    };
  });
}

async function callAnthropic(model, systemPrompt, messages, tools, pricing) {
  const payload = JSON.stringify({ model, max_tokens: 2048, system: systemPrompt, tools, messages });
  for (let attempt = 0; attempt < 5; attempt++) {
    const t0 = performance.now();
    let resp;
    try {
      resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: payload,
        signal: AbortSignal.timeout(90000),
      });
    } catch (netErr) {
      if (attempt < 4) { await sleep(3000 * (attempt + 1)); continue; }
      throw netErr;
    }
    const ms = performance.now() - t0;
    if (resp.status === 429 || resp.status === 529 || resp.status >= 500) {
      await sleep(2500 * (attempt + 1));
      continue;
    }
    const data = await resp.json();
    if (!resp.ok) throw new Error(`Anthropic HTTP ${resp.status}: ${JSON.stringify(data).slice(0, 300)}`);
    const tin = data.usage?.input_tokens || 0;
    const tout = data.usage?.output_tokens || 0;
    const cost = Math.round(((tin * pricing.input_per_1m_tokens + tout * pricing.output_per_1m_tokens) / 1_000_000) * 1e6) / 1e6;
    return { content: data.content || [], stop_reason: data.stop_reason || 'end_turn', tin, tout, ms, bytes: Buffer.byteLength(payload, 'utf8'), cost };
  }
  throw new Error('Anthropic API retries exhausted');
}

const NEUTRAL_SYSTEM_PROMPT =
  'You are an autonomous web browsing agent evaluated on the WebVoyager benchmark. ' +
  'Use the provided browser tools to navigate the live website, dismiss any blocking cookie banner if present, ' +
  'interact with search/filters/links as required, and gather exact factual answers observed on the page. ' +
  'Do not fabricate information not observed on the page. When finished, provide a clear, complete, concise final answer containing every detail requested by the user.';

async function runViaClaudeCli(task, opts, chrome, shotDir, shotFiles, mcpCmdBin, mcpCmdArgs) {
  const claudeBin = findClaudeCli();
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-claude-mcp-'));
  const cfgPath = path.join(cfgDir, 'mcp-config.json');
  const mcpServerName = 'browser';
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      mcpServers: {
        [mcpServerName]: {
          command: mcpCmdBin,
          args: mcpCmdArgs,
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

  const userPrompt =
    `Starting website (already open in the browser): ${task.web}\n` +
    `WebVoyager Task: ${task.ques}\n` +
    `Use ONLY the provided browser MCP tools to interact with the live website. ` +
    `Complete every part of the task on the live website, keep the relevant result visible in the browser, and provide your exact verified answer.`;

  const claudeEnv = { ...process.env };
  delete claudeEnv.ANTHROPIC_API_KEY; // Enforce Claude CLI OAuth subscription ($0 API billing)
  const localBin = path.join(os.homedir(), '.local', 'bin');
  if (fs.existsSync(localBin) && !(claudeEnv.PATH || '').includes(localBin)) {
    claudeEnv.PATH = `${localBin}:${claudeEnv.PATH || ''}`;
  }

  const systemPrompt = opts.systemPromptExtra
    ? `${NEUTRAL_SYSTEM_PROMPT} ${opts.systemPromptExtra}`
    : NEUTRAL_SYSTEM_PROMPT;

  const cliArgs = [
    '-p',
    '--model', opts.model,
    '--system-prompt', systemPrompt,
    '--tools', '',
    '--strict-mcp-config',
    '--mcp-config', cfgPath,
    '--disallowedTools', disallowedMcp,
    '--permission-mode', 'bypassPermissions',
    '--permission-prompts', 'none',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--no-chrome',
    '--output-format', 'stream-json',
    '--verbose',
  ];

  let finalAnswer = '';
  let finalUrl = task.web;
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let totalBytes = 0;
  let llmTurns = 0;
  let toolCallsCount = 0;
  const toolsCalled = [];
  let errorMsg = '';
  let shotStep = 0;
  let shotChain = Promise.resolve();
  let proc = null;

  try {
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

    const taskTimeoutMs = Math.max(180_000, (opts.maxTurns || 15) * 18_000);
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
        const txt = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n').trim();
        if (txt) finalAnswer = txt;
        let hasToolUse = false;
        for (const b of blocks) {
          if (b.type === 'tool_use') {
            hasToolUse = true;
            toolCallsCount++;
            toolsCalled.push(String(b.name || '').replace(/^mcp__[^_]+__/, ''));
          }
        }
        // Only enforce maxTurns when exceeding distinct API turns AND attempting yet another tool call
        // (never interrupt a final text-only answer on the closing turn!).
        if (hasToolUse && llmTurns > opts.maxTurns && !turnLimitHit) {
          turnLimitHit = true;
          killProcGroup(proc, 'SIGTERM');
          setTimeout(() => killProcGroup(proc, 'SIGKILL'), 2500).unref?.();
        }
      } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
        const hasToolResult = ev.message.content.some((b) => b && b.type === 'tool_result');
        if (hasToolResult) {
          const stepNum = ++shotStep;
          const snapFile = path.join(shotDir, `step_${String(stepNum).padStart(2, '0')}.png`);
          shotChain = shotChain.then(async () => {
            const cap = await captureActiveTabScreenshot(chrome.cdpUrl, snapFile);
            if (cap) {
              shotFiles.push(cap.file);
              if (cap.url) finalUrl = cap.url;
            }
          }).catch(() => {});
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
          totalCost = Math.round(((totalIn * opts.pricing.input_per_1m_tokens + totalOut * opts.pricing.output_per_1m_tokens) / 1_000_000) * 1e6) / 1e6;
          totalBytes = Math.round((totalIn + totalOut) * 4);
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
        try { handleEvent(JSON.parse(line)); } catch {}
      }
    });

    proc.stdin.write(userPrompt);
    proc.stdin.end();

    const exitCode = await new Promise((resolve, reject) => {
      proc.on('error', reject);
      proc.on('close', (code) => resolve(code ?? 0));
    });
    clearTimeout(killTimer);

    if (buf.trim().startsWith('{')) {
      try { handleEvent(JSON.parse(buf.trim())); } catch {}
    }
    await shotChain;

    // Fallback usage accounting if the run hit turnLimit/timeout before Claude CLI emitted `type: "result"`
    if (!hasResultUsage && usageByMsgId.size > 0) {
      let sumIn = 0;
      let sumOut = 0;
      for (const u of usageByMsgId.values()) {
        sumIn += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        sumOut += u.output_tokens || 0;
      }
      totalIn = sumIn;
      totalOut = sumOut;
      totalCost = Math.round(((totalIn * opts.pricing.input_per_1m_tokens + totalOut * opts.pricing.output_per_1m_tokens) / 1_000_000) * 1e6) / 1e6;
      totalBytes = Math.round((totalIn + totalOut) * 4);
    }

    if (timedOut && !errorMsg) errorMsg = `Claude CLI task timeout after ${Math.round(taskTimeoutMs / 1000)}s`;
    if (exitCode !== 0 && !turnLimitHit && !errorMsg) {
      errorMsg = `Claude CLI exited ${exitCode}: ${stderrTail.trim().slice(-300)}`;
    }
  } finally {
    if (proc && proc.exitCode === null) {
      killProcGroup(proc, 'SIGTERM');
      setTimeout(() => killProcGroup(proc, 'SIGKILL'), 600).unref?.();
    }
    try { fs.rmSync(cfgDir, { recursive: true, force: true }); } catch {}
  }

  return {
    finalAnswer,
    finalUrl,
    totalIn,
    totalOut,
    totalCost,
    totalBytes,
    llmTurns,
    toolCallsCount,
    toolsCalled,
    errorMsg,
  };
}

async function runTask(task, opts) {
  const t0 = performance.now();
  const port = await findFreePort();
  const chrome = await launchIsolatedChrome(opts.chromePath, port, Boolean(opts.headful), {
    locale: opts.locale,
    timezone: opts.timezone,
    proxy: opts.proxy,
  });
  const shotDir = path.join(opts.shotsRoot, safeId(task.id));
  fs.mkdirSync(shotDir, { recursive: true });
  const shotFiles = [];

  let mcp = null;
  let pwOutDir = null;
  let finalAnswer = '';
  let finalUrl = task.web;
  let totalIn = 0;
  let totalOut = 0;
  let totalCost = 0;
  let totalBytes = 0;
  let llmTurns = 0;
  let toolCallsCount = 0;
  const toolsCalled = [];
  let errorMsg = '';

  try {
    // Open starting URL cleanly before starting agent so all adapters start on the exact same page
    const initCdp = new HarnessCdp(chrome.pageWs);
    await initCdp.connect();
    try {
      await initCdp.send('Page.enable');
      if (opts.locale) {
        await initCdp.send('Emulation.setLocaleOverride', { locale: opts.locale }, 3000).catch(() => {});
      }
      if (opts.timezone) {
        await initCdp.send('Emulation.setTimezoneOverride', { timezoneId: opts.timezone }, 3000).catch(() => {});
      }
      await initCdp.send('Page.navigate', { url: task.web }, 15000);
      await sleep(1800);
    } catch {}
    initCdp.close();

    // Spawn MCP server pointing at live CDP endpoint
    let cmd;
    let args;
    if (opts.mcpCmd) {
      const expanded = opts.mcpCmd.replaceAll('{CDP_URL}', chrome.cdpUrl);
      const parts = expanded.match(/(?:[^\s"]+|"[^"]*")+/g).map((s) => s.replace(/^"|"$/g, ''));
      cmd = parts[0];
      args = parts.slice(1);
    } else {
      const pwBin = path.join(REPO_ROOT, 'benchmarks/cyclade-webbench/sdks/node_modules/.bin/playwright-mcp');
      pwOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wv-pw-out-'));
      cmd = pwBin;
      args = ['--cdp-endpoint', chrome.cdpUrl, '--viewport-size', '1280x800', '--output-dir', pwOutDir];
    }

    if (opts.useClaudeCli) {
      const cliRes = await runViaClaudeCli(task, opts, chrome, shotDir, shotFiles, cmd, args);
      finalAnswer = cliRes.finalAnswer;
      finalUrl = cliRes.finalUrl;
      totalIn = cliRes.totalIn;
      totalOut = cliRes.totalOut;
      totalCost = cliRes.totalCost;
      totalBytes = cliRes.totalBytes;
      llmTurns = cliRes.llmTurns;
      toolCallsCount = cliRes.toolCallsCount;
      toolsCalled.push(...cliRes.toolsCalled);
      errorMsg = cliRes.errorMsg;
    } else {
      mcp = new McpStdioClient(cmd, args, REPO_ROOT);
      const mcpTools = await mcp.init();
      const anthropicTools = mcpToolsToAnthropic(mcpTools);

      const messages = [
        {
          role: 'user',
          content:
            `Starting website (already open in the browser): ${task.web}\n` +
            `WebVoyager Task: ${task.ques}\n` +
            `Complete every part of the task on the live website, keep the relevant result visible in the browser, and provide your exact verified answer.`,
        },
      ];

      for (let turn = 0; turn < opts.maxTurns; turn++) {
        llmTurns++;
        const reqMessages = compactOldObservations(messages, opts.keepLastObs || 0);
        const sysPrompt = opts.systemPromptExtra
          ? `${NEUTRAL_SYSTEM_PROMPT} ${opts.systemPromptExtra}`
          : NEUTRAL_SYSTEM_PROMPT;
        const resp = await callAnthropic(opts.model, sysPrompt, reqMessages, anthropicTools, opts.pricing);
        totalIn += resp.tin;
        totalOut += resp.tout;
        totalCost += resp.cost;
        totalBytes += resp.bytes;

        const textBlocks = resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
        const toolUses = resp.content.filter((b) => b.type === 'tool_use');
        messages.push({ role: 'assistant', content: resp.content });

        if (textBlocks) finalAnswer = textBlocks;
        if (toolUses.length === 0 || resp.stop_reason === 'end_turn') break;

        const toolResults = [];
        for (const tu of toolUses) {
          toolCallsCount++;
          toolsCalled.push(tu.name);
          try {
            const out = await mcp.callTool(tu.name, tu.input || {});
            toolResults.push({
              type: 'tool_result',
              tool_use_id: tu.id,
              content: windowToolText(out.text),
              ...(out.isError ? { is_error: true } : {}),
            });
          } catch (err) {
            toolResults.push({
              type: 'tool_result',
              tool_use_id: tu.id,
              content: `Tool error: ${err instanceof Error ? err.message : String(err)}`,
              is_error: true,
            });
          }
        }
        messages.push({ role: 'user', content: toolResults });

        // Capture authentic browser screenshot after every turn (ring buffer of last 3 screenshots for official WebVoyager judge!)
        const snapFile = path.join(shotDir, `step_${String(turn + 1).padStart(2, '0')}.png`);
        const cap = await captureActiveTabScreenshot(chrome.cdpUrl, snapFile);
        if (cap) {
          shotFiles.push(cap.file);
          if (cap.url) finalUrl = cap.url;
        }
      }
    }

    // Always capture final viewport screenshot before closing Chrome
    const finalShot = path.join(shotDir, 'final.png');
    const capFinal = await captureActiveTabScreenshot(chrome.cdpUrl, finalShot);
    if (capFinal) {
      shotFiles.push(capFinal.file);
      if (capFinal.url) finalUrl = capFinal.url;
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  } finally {
    mcp?.close();
    chrome.cleanup();
    if (pwOutDir) {
      try { fs.rmSync(pwOutDir, { recursive: true, force: true }); } catch {}
    }
  }

  // Keep only last 3 screenshots on disk to stay lean & match official WebVoyager `img_num=3`
  const keep = shotFiles.slice(-3);
  for (const old of shotFiles.slice(0, -3)) {
    try { fs.unlinkSync(old); } catch {}
  }

  return {
    id: task.id,
    web_name: task.web_name,
    web: task.web,
    ques: task.ques,
    ...(task.level ? { level: task.level } : {}),
    adapter: opts.adapterName,
    sdk_version: opts.sdkVersion,
    llm_model: opts.model,
    input_tokens: totalIn,
    output_tokens: totalOut,
    cost_usd: Math.round(totalCost * 1e6) / 1e6,
    bytes_sent_to_cloud: totalBytes,
    elapsed_ms: Math.round(performance.now() - t0),
    llm_turns: llmTurns,
    tool_calls: toolCallsCount,
    tools_used: toolsCalled,
    final_url: finalUrl,
    final_answer: finalAnswer,
    screenshots: keep,
    error: errorMsg,
  };
}

async function main() {
  loadEnv();
  const tasksJson = arg('--tasks-json');
  const outJsonl = arg('--out-jsonl');
  const shotsDir = arg('--shots-dir');
  const adapterName = arg('--adapter-name', 'playwright_mcp');
  const sdkVersion = arg('--sdk-version', adapterName);
  const mcpCmd = arg('--mcp-cmd', '');
  const model = arg('--model', 'claude-haiku-5-5');
  const maxTurns = Math.max(4, Number(arg('--max-turns', '15')) || 15);
  const chromePath = arg('--chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  const resume = process.argv.includes('--resume');
  const headful = process.argv.includes('--headful');
  const useClaudeCli = process.argv.includes('--claude-cli');
  const locale = arg('--locale', 'en-US');
  const timezone = arg('--timezone', '');
  const proxy = arg('--proxy', '');
  const systemPromptExtra = arg('--system-prompt-extra', '');
  const keepLastObs = Math.max(0, Number(arg('--keep-last-obs', '0')) || 0);

  if (!tasksJson || !outJsonl || !shotsDir) {
    console.error('Usage: node run_mcp_agent.mjs --tasks-json ... --out-jsonl ... --shots-dir ...');
    process.exit(2);
  }

  const ds = JSON.parse(fs.readFileSync(tasksJson, 'utf8'));
  const tasks = ds.tasks || ds;
  const pricing = loadModelPricing(model);
  const offset = Math.max(0, Number(arg('--offset', '0')) || 0) % Math.max(1, tasks.length);
  const orderedTasks = offset > 0 ? [...tasks.slice(offset), ...tasks.slice(0, offset)] : tasks;

  const done = new Set();
  if (resume && fs.existsSync(outJsonl)) {
    for (const line of fs.readFileSync(outJsonl, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { done.add(JSON.parse(line).id); } catch {}
    }
  } else {
    fs.mkdirSync(path.dirname(outJsonl), { recursive: true });
    fs.writeFileSync(outJsonl, '', 'utf8');
  }

  const shotsRoot = path.join(shotsDir, adapterName);
  fs.mkdirSync(shotsRoot, { recursive: true });

  for (let i = 0; i < orderedTasks.length; i++) {
    const task = orderedTasks[i];
    if (done.has(task.id)) continue;
    const rec = await runTask(task, {
      adapterName,
      sdkVersion,
      mcpCmd,
      model,
      maxTurns,
      chromePath,
      headful,
      useClaudeCli,
      locale,
      timezone,
      proxy,
      systemPromptExtra,
      keepLastObs,
      pricing,
      shotsRoot,
    });
    if (
      rec.error &&
      /rate_limit|rate limit|hit your limit|usage limit|out_of_credits|credit balance is too low/i.test(rec.error)
    ) {
      console.error(`  [${adapterName}|${model}] PAUSED on ${task.id}: quota/rate-limit hit (${rec.error.slice(0, 120)}). Re-run with --resume.`);
      process.exit(75);
    }
    fs.appendFileSync(outJsonl, JSON.stringify(rec) + '\n', 'utf8');
    console.log(
      `  [${adapterName}|${model}] ${String(i + 1).padStart(3)}/${tasks.length} ${task.id.padEnd(26)} | ` +
      `turns=${rec.llm_turns} tools=${rec.tool_calls} tok=${rec.input_tokens}+${rec.output_tokens} ` +
      `(${(rec.elapsed_ms / 1000).toFixed(1)}s) shots=${rec.screenshots.length}` +
      (rec.error ? ` ERR=${rec.error.slice(0, 60)}` : ''),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
