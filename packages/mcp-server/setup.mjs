import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CycladeBrowser, defaultCycladeHomeDir } from '@cyclade/engine';
import { buildCommandEntry, configureAiClient, getAiClientMatrix } from './auto-config.mjs';
import {
  defaultVersionedModelsDir,
  pullCycladeModels,
  resolveModelsDirWithLegacyFallback,
  verifyLocalModels,
} from './model-pull.mjs';

const manifest = fileURLToPath(new URL('./MODEL_MANIFEST.json', import.meta.url));

// The loopback grant exists only for this short-lived browser. It never
// reaches the installed MCP configuration or a user's own browser profile.
export async function checkLocalPage(onnxPath, potionPackDir) {
  const local = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Cyclade</title>
      <style>body{margin:64px;font:18px Arial}button{font:inherit;padding:12px}</style>
      <main><h1>Browser check</h1><button onclick="this.textContent='Cyclade is ready'">Test browser</button></main>`);
  });
  let browser;
  try {
    local.listen(0, '127.0.0.1');
    await once(local, 'listening');
    const start = performance.now();
    browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, onnxPath, potionPackDir });
    const loadMs = Math.round(performance.now() - start);
    const page = await browser.newPage();
    const obs = await page.goto('http://127.0.0.1:' + local.address().port + '/');
    const handle = obs.view1d.text.match(/\[(@\d+) [^\]\n]*"Test browser"/)?.[1];
    if (!handle || obs.view1d.text.includes('Cyclade is ready')) throw new Error('Cyclade-1D could not identify the test button.');
    const result = await page.click(handle, { until: 'Cyclade is ready' });
    const clicked = result.ok && result.view1d.text.includes('Cyclade is ready');
    const { potionLoaded, intraOpNumThreads } = browser.engine;
    return {
      ok: Boolean(clicked && obs.world.inferMs > 0 && obs.world.retina.cropBatch?.numCrops && potionLoaded),
      loadMs, potionLoaded, intraOpNumThreads,
      smoke: {
        nodes: obs.world.nodes.length, captureMs: obs.world.captureMs,
        inferMs: Number(obs.world.inferMs.toFixed(2)), scene12: obs.world.scene12, clicked,
      },
    };
  } finally {
    await browser?.close().catch(() => {});
    if (local.listening) {
      local.closeAllConnections();
      await new Promise(resolve => local.close(resolve));
    }
  }
}

export const setupFlags = {
  client: { type: 'string' }, 'dry-run': { type: 'boolean' }, offline: { type: 'boolean' }, json: { type: 'boolean' },
};

function options(args) {
  const { values, tokens } = parseArgs({
    args, tokens: true,
    options: setupFlags,
  });
  if (new Set(tokens.map(t => t.name)).size !== tokens.length) throw new Error('Specify each setup option only once.');
  if (values.client !== undefined && !values.client.trim()) throw new Error('Missing client name.');
  return values;
}

const aliases = new Map([
  ['codex', 'codex-cli'], ['vscode', 'vscode-copilot'], ['gemini', 'gemini-cli'], ['vibe', 'mistral-vibe'],
]);

export const clientNames = [...getAiClientMatrix().map(c => c.id), ...aliases.keys()];

export async function setup(args, { cliPath, version, probeChromiumBinary, progress }) {
  const report = { ok: false, ready: false, stage: 'options' };
  try {
    const opts = options(args);
    const id = opts.client?.trim().toLowerCase();
    const clients = getAiClientMatrix();
    const client = id && clients.find(c => c.id === (aliases.get(id) ?? id));
    if (id && !client) throw new Error('Choose a client from ' + clients.map(c => c.id).join(', ') + '.');
    report.mode = opts['dry-run'] ? 'preview' : 'setup';
    report.offline = Boolean(opts.offline);
    const baseModelsDir = path.join(defaultCycladeHomeDir(), 'models');
    const versionedModelsDir = defaultVersionedModelsDir(baseModelsDir);
    const allowedOnnxPaths = new Set([
      path.join(versionedModelsDir, 'cyclade-1-int8.onnx'),
      path.join(baseModelsDir, 'cyclade-1-int8.onnx'),
    ]);
    const allowedPotionDirs = new Set([
      path.join(versionedModelsDir, 'potion101_32k'),
      path.join(baseModelsDir, 'potion101_32k'),
    ]);
    for (const [key, allowed] of [['CYCLADE1_ONNX_PATH', allowedOnnxPaths], ['CYCLADE_POTION_DIR', allowedPotionDirs]]) {
      if (process.env[key] && !allowed.has(path.resolve(process.env[key]))) {
        throw new Error('Custom ' + key + ' is set. Use doctor for custom models or unset it for setup.');
      }
    }
    report.modelsDir = versionedModelsDir;
    report.stage = 'browser';
    const chrome = probeChromiumBinary();
    if (!chrome.path) throw new Error(chrome.error || 'Install Chrome, Edge, Brave or Chromium and retry.');
    report.browser = chrome.brandLabel;
    const customChrome = process.env.CYCLADE_CHROMIUM_PATH || process.env.CYCLADE_CHROME_PATH || process.env.CHROME_PATH;
    const config = {
      nodePath: process.execPath, cliPath, version, preserveExisting: true,
      cycladeHome: process.env.CYCLADE_HOME ? defaultCycladeHomeDir() : undefined,
      chromiumPath: customChrome ? path.resolve(chrome.path) : undefined,
      maxThreads: /^[1-9]\d*$/.test(process.env.CYCLADE_MAX_THREADS ?? '') ? process.env.CYCLADE_MAX_THREADS : undefined,
    };
    report.server = buildCommandEntry(client || {}, config);
    function configure(apply) {
      const result = configureAiClient(client, { ...config, apply });
      report.client = { id: client.id, name: client.name, path: client.configPath, action: result.action, backup: result.backupPath };
      if (result.action === 'error') throw new Error(result.error);
    }
    // Reject malformed or conflicting client files before downloading anything.
    report.stage = 'client';
    if (client) configure(false);
    report.stage = 'models';
    const resolved = await resolveModelsDirWithLegacyFallback(baseModelsDir, { manifest });
    report.modelsDir = resolved.dir;
    let check = resolved.check;
    const onnxPath = path.join(report.modelsDir, 'cyclade-1-int8.onnx');
    const potionDir = path.join(report.modelsDir, 'potion101_32k');
    report.downloaded = 0;
    report.needed = check.files.filter(f => f.mismatch || (f.required && !f.present)).map(f => f.relPath);
    if (!check.ok && opts.offline) throw new Error('Missing or damaged files. Run setup online to verify and repair ' + report.needed.join(', '));
    if (opts['dry-run']) return { ...report, ok: true, stage: 'preview' };
    if (!check.ok) {
      progress('Downloading missing or damaged model files and checking SHA-256…');
      const pull = await pullCycladeModels({ dest: report.modelsDir, manifest });
      report.downloaded = pull.files.filter(f => f.status === 'downloaded').length;
      check = await verifyLocalModels(report.modelsDir, { manifest });
      if (!check.ok) throw new Error('Model verification failed. Check the model directory and rerun setup.');
    }
    report.verified = check.files.filter(f => f.verified).length;
    report.stage = 'interaction';
    progress('Checking the local model, browser and a visible click…');
    const trial = await checkLocalPage(onnxPath, potionDir);
    report.smoke = trial.smoke;
    report.threads = trial.intraOpNumThreads;
    if (!trial.ok) throw new Error('Local browser check failed. Run doctor for details.');
    if (client) {
      report.stage = 'client';
      configure(true);
    }
    return { ...report, ok: true, ready: true, stage: 'ready' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = message === 'fetch failed' ? 'Cannot reach the model host. Check the connection or mirror, then rerun setup.' : message;
    return { ...report, error: detail.replace(/https?:\/\/\S+/gi, '[URL]') };
  }
}
