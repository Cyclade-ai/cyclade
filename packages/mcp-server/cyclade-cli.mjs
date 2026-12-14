#!/usr/bin/env node
/**
 * CYCLADE CLI — Pure Terminal Interface for Cyclade Browser (`Retina` + `Cyclade-1` + `Cyclade-1D` + `.webmcp`).
 *
 *   - `cyclade init [--apply]`                 → Auto-detect & configure MCP across 9 AI clients
 *   - `cyclade pull [--verify]`                → Download & SHA-256 verify `Cyclade-1` ONNX + `potion101_32k`
 *   - `cyclade doctor [--json]`                → Verify Chromium, `Cyclade-1` ONNX, `Potion-101`, `.webmcp` & CPU latency
 *   - `cyclade observe <url>`                  → Open URL and print `Cyclade-1D` 2D→1D projection
 *   - `cyclade run <file.webmcp>`              → Validate & replay `.webmcp` (site or flow) at Speed 1/2 (0 LLM)
 *   - `cyclade skills [list|validate|seal]`    → List, validate, or SHA-256 seal `.webmcp` skills
 *   - `cyclade mcp`                            → Launch the MCP 2024-11-05 stdio server (forwards SIGINT/SIGTERM)
 */

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { detectInstalledAiClients, configureAiClient } from './auto-config.mjs';
import { pullCycladeModels, verifyLocalModels, buildModelManifest, sha256File } from './model-pull.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = fileURLToPath(import.meta.url);
const CLI_CMD = /[\\/]_npx[\\/]/.test(CLI_PATH) ? 'npx @cyclade/mcp' : 'cyclade';
const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

const { findChromiumBinary } = require('@cyclade/cdp-core');
const {
  CycladeBrowser,
  Cyclade1OnnxEngine,
  WebMcpRegistry,
  executeWebMcpTool,
  executeWebMcpFlow,
  validateWebMcpDocument,
  computeWebMcpIntegrity,
  defaultCycladeHomeDir,
} = require('@cyclade/engine');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'help';

function flag(name, def = '') {
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : def;
}

function wantsSubcommandHelp(args) {
  return args.includes('--help') || args.includes('-h');
}

function loadTrustedPublicKeysFromSpec(spec, contextLabel) {
  const raw = String(spec || '').trim();
  if (!raw) return undefined;
  const keys = [];
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!fs.existsSync(part)) {
      console.error(`ERROR (${contextLabel}): --trusted-webmcp-keys path not found: "${part}"`);
      process.exit(1);
    }
    const st = fs.statSync(part);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(part).sort()) {
        if (!f.endsWith('.pem') && !f.endsWith('.pub')) continue;
        keys.push(fs.readFileSync(path.join(part, f), 'utf8'));
      }
    } else {
      keys.push(fs.readFileSync(part, 'utf8'));
    }
  }
  if (keys.length === 0) {
    console.error(`ERROR (${contextLabel}): --trusted-webmcp-keys contained no .pem/.pub files: "${raw}"`);
    process.exit(1);
  }
  return keys;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[m][n];
}

function validateSubcommandFlags(subArgs, allowedBool, allowedValue, subCmdName) {
  const allAllowed = [...allowedBool, ...allowedValue, '--help', '-h'];
  const boolSet = new Set([...allowedBool, '--help', '-h']);
  const valSet = new Set(allowedValue);
  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    if (!tok.startsWith('-')) continue;
    const eqIdx = tok.indexOf('=');
    const key = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok;
    if (boolSet.has(key)) continue;
    if (valSet.has(key)) {
      if (eqIdx < 0) i++; // consume value token
      continue;
    }
    let best = '';
    let bestDist = 4;
    for (const cand of allAllowed) {
      const d = levenshtein(key, cand);
      if (d < bestDist) { bestDist = d; best = cand; }
    }
    const hint = best ? ` Did you mean "${best}"?` : ` Run "${CLI_CMD} ${subCmdName} --help".`;
    console.error(`ERROR (${subCmdName}): unknown flag "${key}".${hint}`);
    process.exit(1);
  }
}

const SUBCOMMAND_HELP = {
  init: `Usage: ${CLI_CMD} init [--apply] [--client <id>] [--all] [--home <dir>] [--json]

Detect installed AI clients (9 supported) and preview or write the Cyclade MCP server config.
  --apply          Write configuration changes (creates timestamped .bak backups)
  --client <id>    Target a single client (claude-desktop, claude-code, antigravity, gemini-cli,
                   cursor, windsurf, vscode-copilot, codex-cli, mistral-vibe)
  --all            Include clients not currently detected on this machine
  --home <dir>     Override home directory for client config detection
  --json           Output machine-readable JSON`,

  pull: `Usage: ${CLI_CMD} pull [--dest <dir>] [--repo <owner/repo>] [--revision <rev>] [--endpoint <url>]
                   [--manifest <file|url>] [--sha256 <hex>] [--verify] [--emit-manifest [file]]
                   [--dry-run] [--force] [--allow-unverified] [--json]

Download and cryptographically verify Cyclade-1 ONNX INT8 + Potion-101 runtime pack (~57 MiB).
  --verify              Verify local files offline against pinned SHA-256 manifest
  --dry-run             Show download plan without writing files
  --dest <dir>          Override destination models directory (default: $CYCLADE_HOME/models)
  --revision <rev>      Hugging Face git ref/tag (default: v1.0.0)
  --manifest <file|url> Custom SHA-256 manifest path or URL
  --emit-manifest [out] Generate a deterministic manifest.json from local models
  --force               Re-download even when cached files match SHA-256
  --allow-unverified    Explicitly allow downloading without a pinned SHA-256 digest`,

  doctor: `Usage: ${CLI_CMD} doctor [--json]

Verify Chromium, Cyclade-1 ONNX INT8, Potion-101 vocabulary, local .webmcp skills, and live CPU inference.`,

  observe: `Usage: ${CLI_CMD} observe <http(s)://...> [--allow-localhost] [--viewport WxH]

Open a URL in headless Chromium, run Retina + Cyclade-1, and print the Cyclade-1D 2D->1D projection.
  --allow-localhost     Allow loopback URLs (127.0.0.1 / localhost)
  --viewport WxH        Set viewport dimensions (e.g. 390x844 or 1280x800)`,

  skills: `Usage: ${CLI_CMD} skills [list | validate <file.webmcp> | seal <file.webmcp>]
                     [--allow-unsigned] [--trusted-webmcp-keys <pemFile|dir>] [--json]

Inspect, validate, or SHA-256 seal declarative .webmcp skill/flow files.
  list                  List valid skills and flows in $CYCLADE_HOME/webmcp/ (default)
  validate <file>       Validate schema, Zero-Trust rules, SHA-256 integrity, and optional Ed25519 signature (fail-closed)
  seal <file>           Validate and stamp canonical SHA-256 integrity hash onto <file>`,

  run: `Usage: ${CLI_CMD} run <file.webmcp> [--tool <name>] [--input '{...}'] [--allow-commit]
                  [--allow-localhost] [--allow-unsigned] [--trusted-webmcp-keys <pemFile|dir>]

Validate and execute a declarative .webmcp site skill or multi-site flow at Speed 1/2 (0 LLM tokens).`,

  mcp: `Usage: ${CLI_CMD} mcp [--cdp-endpoint <url>] [--locale <tag>] [--timezone <tz>] [--proxy <url>]
                  [--proxy-bypass <list>] [--allow-localhost] [--allow-commit]
                  [--allow-commit-localhost] [--commit-gate-ui] [--allow-webmcp-write]
                  [--allow-unsigned] [--trusted-webmcp-keys <pemFile|dir>] [--no-crops]

Start the Cyclade Browser MCP 2024-11-05 stdio server.`,
};

const jsonOut = argv.includes('--json');

if (cmd === '--version' || cmd === '-v') {
  console.log(PKG_VERSION);
  process.exit(0);
}

if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`Cyclade Browser CLI v${PKG_VERSION} (Retina + Cyclade-1 + Cyclade-1D + .webmcp)

Usage:
  ${CLI_CMD} init [--apply] [--client <id>] [--all] [--home <dir>] [--json]
                                                 Detect & wire MCP config across 9 AI clients (dry-run by default)
  ${CLI_CMD} pull [--repo <owner/repo>] [--revision <rev>] [--manifest <file|url>] [--sha256 <hex>]
               [--verify] [--emit-manifest [file]] [--allow-unverified] [--dry-run] [--force]
                                                 Download & SHA-256 verify Cyclade-1 ONNX + Potion-101 pack
  ${CLI_CMD} doctor [--json]                     Check Chromium, Cyclade-1 ONNX, Potion-101 & CPU smoke latency
  ${CLI_CMD} observe <url> [--allow-localhost] [--viewport WxH]
                                                 Project a live 2D web viewport into Cyclade-1D
  ${CLI_CMD} run <file.webmcp> [--tool <name>] [--input '{...}'] [--allow-commit] [--allow-localhost]
               [--allow-unsigned] [--trusted-webmcp-keys <pemFile>]
                                                 Validate & execute a .webmcp skill/flow at Speed 1/2 (0 LLM tokens)
  ${CLI_CMD} skills [list|validate <file>|seal <file>]
                                                 Inspect, validate, or SHA-256 seal .webmcp skills
  ${CLI_CMD} mcp [--cdp-endpoint <url>] [--locale <tag>] [--timezone <tz>] [--proxy <url>] [--proxy-bypass <list>]
              [--allow-localhost] [--allow-commit] [--allow-commit-localhost] [--commit-gate-ui]
              [--allow-webmcp-write] [--trusted-webmcp-keys <pemFile|dir>] [--no-crops]
                                                 Run the pure Cyclade Browser stdio MCP server
  ${CLI_CMD} --version                           Print CLI version

Run "${CLI_CMD} <command> --help" for subcommand options.`);
  process.exit(0);
}

const subArgs = argv.slice(1);
if (SUBCOMMAND_HELP[cmd] && wantsSubcommandHelp(subArgs)) {
  console.log(SUBCOMMAND_HELP[cmd]);
  process.exit(0);
}

if (cmd === 'mcp') {
  validateSubcommandFlags(
    subArgs,
    ['--allow-localhost', '--allow-commit', '--allow-commit-localhost', '--commit-gate-ui', '--allow-webmcp-write', '--allow-unsigned', '--no-crops'],
    ['--cdp-endpoint', '--locale', '--timezone', '--proxy', '--proxy-bypass'],
    'mcp',
  );
  const child = spawn(process.execPath, [path.join(HERE, 'cyclade-mcp.mjs'), ...subArgs], { stdio: 'inherit' });
  const forward = (sig) => {
    try { child.kill(sig); } catch {}
  };
  process.on('SIGINT', () => forward('SIGINT'));
  process.on('SIGTERM', () => forward('SIGTERM'));
  child.on('exit', (code, signal) => {
    if (signal) process.exit(signal === 'SIGINT' ? 130 : 143);
    process.exit(code ?? 0);
  });
} else if (cmd === 'init') {
  validateSubcommandFlags(subArgs, ['--apply', '--all', '--json'], ['--client', '--home'], 'init');
  const apply = argv.includes('--apply');
  const includeAll = argv.includes('--all');
  const targetClient = flag('--client', '').trim().toLowerCase();
  const homeDir = flag('--home', '') || undefined;

  const detected = detectInstalledAiClients(homeDir ? { homeDir } : undefined);
  if (targetClient && !detected.some((c) => c.id.toLowerCase() === targetClient)) {
    const validIds = detected.map((c) => c.id).join(', ');
    console.error(`ERROR (init): unknown client "${targetClient}". Valid clients: ${validIds}`);
    process.exit(1);
  }
  const selected = detected.filter((c) => {
    if (targetClient) return c.id.toLowerCase() === targetClient;
    return includeAll || c.installed;
  });

  const customCycladeHome = process.env.CYCLADE_HOME?.trim() ? defaultCycladeHomeDir() : undefined;
  const actions = selected.map((c) =>
    configureAiClient(c, {
      nodePath: process.execPath,
      cliPath: CLI_PATH,
      apply,
      cycladeHome: customCycladeHome,
    }),
  );

  let chrome = null;
  try { chrome = findChromiumBinary(); } catch {}
  const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
  const potionDir = typeof Cyclade1OnnxEngine.resolveDefaultPotionPackDir === 'function'
    ? Cyclade1OnnxEngine.resolveDefaultPotionPackDir()
    : null;
  const hasErrors = actions.some((a) => a.action === 'error');

  const summary = {
    ok: !hasErrors,
    mode: apply ? 'apply' : 'dry-run',
    cliPath: CLI_PATH,
    nodePath: process.execPath,
    chromium: chrome,
    modelPath: onnxPath,
    potionPackDir: potionDir,
    detectedClients: detected.map((c) => ({
      id: c.id,
      name: c.name,
      installed: c.installed,
      configured: c.configured,
      configPath: c.configPath,
      ...(c.parseError ? { parseError: c.parseError } : {}),
    })),
    actions,
  };

  if (jsonOut) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`Cyclade Init (${apply ? 'APPLY' : 'DRY-RUN preview — pass --apply to write configs'})`);
    console.log(`  Chromium : ${chrome || 'NOT FOUND'}`);
    console.log(`  Cyclade-1: ${onnxPath || `NOT FOUND (run "${CLI_CMD} pull")`}`);
    console.log(`  Potion101: ${potionDir || `NOT FOUND (run "${CLI_CMD} pull")`}`);
    console.log('');
    if (actions.length === 0) {
      console.log('No supported AI clients detected. Pass --all or --client <id> to preview/configure a specific client.');
    } else {
      for (const a of actions) {
        if (a.action === 'error') {
          console.error(`  [ERROR] ${a.name} (${a.id}) -> ${a.error}`);
        } else {
          console.log(`  [${a.action.toUpperCase()}] ${a.name} (${a.id}) -> ${a.configPath}`);
        }
      }
      if (!apply) {
        console.log(`\nRe-run with \`${CLI_CMD} init --apply\` to write these MCP entries (existing files are backed up with a timestamp).`);
      } else if (actions.some((a) => a.action === 'written')) {
        console.log('\nRestart your AI client (Claude Desktop, Cursor, VS Code, etc.) to activate Cyclade.');
      }
    }
  }
  if (hasErrors) process.exit(1);
} else if (cmd === 'pull') {
  validateSubcommandFlags(
    subArgs,
    ['--verify', '--emit-manifest', '--dry-run', '--force', '--allow-unverified', '--json'],
    ['--dest', '--repo', '--revision', '--endpoint', '--manifest', '--sha256'],
    'pull',
  );
  const modelsDir = path.resolve(flag('--dest', path.join(defaultCycladeHomeDir(), 'models')));
  const verifyOnly = argv.includes('--verify');
  const emitManifest = argv.includes('--emit-manifest') || argv.some((a) => a.startsWith('--emit-manifest='));
  const emitManifestPath = flag('--emit-manifest', '');
  const dryRun = argv.includes('--dry-run');
  const force = argv.includes('--force');
  const allowUnverified = argv.includes('--allow-unverified');
  const sha256 = flag('--sha256', '');
  const repoFlag = flag('--repo', '');
  const revisionFlag = flag('--revision', '');
  const bundledManifestPath = path.join(HERE, 'MODEL_MANIFEST.json');
  const explicitManifest = flag('--manifest', '');
  const manifest =
    explicitManifest ||
    (!sha256 && !allowUnverified && !repoFlag && !revisionFlag && fs.existsSync(bundledManifestPath)
      ? bundledManifestPath
      : '');

  try {
    if (emitManifest) {
      const m = await buildModelManifest(modelsDir, emitManifestPath ? { outPath: emitManifestPath } : {});
      if (emitManifestPath && !jsonOut) {
        console.log(`Manifest written (${m.files.length} files) -> ${path.resolve(emitManifestPath)}`);
      } else {
        console.log(JSON.stringify(m, null, 2));
      }
      process.exit(0);
    }
    if (verifyOnly) {
      const res = await verifyLocalModels(modelsDir, { sha256, manifest });
      if (jsonOut) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`Cyclade Model Verification (${modelsDir})`);
        if (res.error) console.error(`  [ERROR] ${res.error}`);
        for (const f of res.files) {
          const state = !f.present ? (f.required ? 'MISSING' : 'optional-absent') : f.mismatch ? 'SHA256-MISMATCH' : f.verified ? 'VERIFIED' : 'UNVERIFIED';
          console.log(`  [${state}] ${f.relPath}${f.sha256 ? ` (sha256=${f.sha256.slice(0, 16)}...)` : ''}`);
        }
      }
      process.exit(res.ok ? 0 : 1);
    }

    const res = await pullCycladeModels({
      dest: modelsDir,
      repo: repoFlag || undefined,
      revision: revisionFlag || undefined,
      endpoint: flag('--endpoint', '') || undefined,
      manifest: manifest || undefined,
      sha256: sha256 || undefined,
      force,
      dryRun,
      allowUnverified,
    });

    if (jsonOut) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`Cyclade Pull (${res.dryRun ? 'DRY-RUN' : 'OK'}) — ${res.repo}@${res.revision} -> ${res.modelsDir}`);
      for (const f of res.files) {
        if (res.dryRun) {
          console.log(`  [PLAN] ${f.relPath} <- ${f.url}`);
        } else {
          const mb = typeof f.bytes === 'number' ? ` ${(f.bytes / 1048576).toFixed(2)} MB` : '';
          const sha = f.sha256 ? ` sha256=${f.sha256.slice(0, 16)}...` : '';
          const ver = f.verified ? ` [verified:${f.verifiedBy || 'sha256'}]` : ' [UNVERIFIED]';
          console.log(`  [${String(f.status || 'ok').toUpperCase()}] ${f.relPath}${mb}${sha}${ver}`);
        }
      }
    }
  } catch (err) {
    console.error(`ERROR (pull): ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
} else if (cmd === 'doctor') {
  validateSubcommandFlags(subArgs, ['--json'], [], 'doctor');
  let chrome = null;
  try { chrome = findChromiumBinary(); } catch {}
  const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
  const potionPackDir = typeof Cyclade1OnnxEngine.resolveDefaultPotionPackDir === 'function'
    ? Cyclade1OnnxEngine.resolveDefaultPotionPackDir()
    : null;
  const reg = new WebMcpRegistry({ webmcpDir: path.join(defaultCycladeHomeDir(), 'webmcp') });
  const regStats = reg.reload();

  if (!onnxPath || !chrome) {
    const out = { ok: false, chromium: chrome, onnxPath, potionPackDir, webmcp: regStats };
    if (jsonOut) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`Chromium : ${chrome || 'NOT FOUND'}`);
      console.log(`Cyclade-1: ${onnxPath || `NOT FOUND (run "${CLI_CMD} pull")`}`);
      console.log(`Potion101: ${potionPackDir || `NOT FOUND (run "${CLI_CMD} pull")`}`);
    }
    process.exit(1);
  }

  const onnxSha = await sha256File(onnxPath);
  const onnxBytes = fs.statSync(onnxPath).size;
  const smokeHtml =
    '<!doctype html><html><head><title>Cyclade Doctor Smoke</title></head>' +
    '<body style="font-family:sans-serif;padding:24px"><main><h1>Cyclade Smoke</h1>' +
    '<label for="q">Search</label><input id="q" type="search" placeholder="Search">' +
    '<button type="button">Continue</button></main></body></html>';
  const smokeServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(smokeHtml);
  });
  await new Promise((resolve) => smokeServer.listen(0, '127.0.0.1', resolve));
  const smokePort = smokeServer.address().port;

  const t0 = performance.now();
  // Launch ONCE (avoids double-loading Cyclade1OnnxEngine and leaking an extra ONNX session)
  const browser = await CycladeBrowser.launch({
    headless: true,
    allowLocalhost: true,
    onnxPath,
    ...(potionPackDir ? { potionPackDir } : {}),
  });
  const loadMs = Math.round(performance.now() - t0);
  const eng = browser.engine;
  const potionLoaded = Boolean(eng?.potionLoaded ?? eng?.isPotionLoaded?.() ?? eng?.tokenizer?.isLoaded ?? false);

  try {
    const pg = await browser.newPage({ url: `http://127.0.0.1:${smokePort}/`, allowLocalhost: true });
    const obs = await pg.observe();
    const report = {
      ok: obs.world.inferMs > 0 && obs.world.nodes.length > 0 && potionLoaded,
      chromium: chrome,
      onnxPath,
      onnxSizeMb: Number((onnxBytes / 1048576).toFixed(2)),
      onnxSha256: onnxSha,
      loadMs,
      potionPackDir,
      potionLoaded,
      webmcpSites: regStats.loadedSites,
      webmcpTools: regStats.loadedTools,
      webmcpFlows: regStats.loadedFlows ?? 0,
      smoke: {
        nodes: obs.world.nodes.length,
        captureMs: obs.world.captureMs,
        inferMs: Number(obs.world.inferMs.toFixed(2)),
        scene12: obs.world.scene12,
      },
    };
    if (jsonOut) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Chromium : ${chrome}`);
      console.log(`Cyclade-1: ${onnxPath} (${report.onnxSizeMb.toFixed(2)} MB, sha256=${onnxSha.slice(0, 16)}...)`);
      console.log(`Loaded   : ${loadMs} ms`);
      console.log(`Potion101: ${potionLoaded ? `LOADED (${potionPackDir || 'default'})` : `FALLBACK-HASH (${potionPackDir || 'pack not found'})`}`);
      console.log(`WebMCP   : ${regStats.loadedSites} sites, ${regStats.loadedTools} tools, ${regStats.loadedFlows ?? 0} flows (${reg.webmcpDir})`);
      const smokeTag = report.ok ? 'Smoke OK ' : 'Smoke FAIL';
      console.log(`${smokeTag}: nodes=${obs.world.nodes.length} | capture=${obs.world.captureMs}ms | onnx=${obs.world.inferMs.toFixed(1)}ms | scene=${obs.world.scene12}`);
    }
    if (!report.ok) process.exit(1);
  } finally {
    await browser.close().catch(() => {});
    smokeServer.closeAllConnections?.();
    await new Promise((resolve) => smokeServer.close(() => resolve()));
  }
} else if (cmd === 'observe') {
  validateSubcommandFlags(subArgs, ['--allow-localhost'], ['--viewport'], 'observe');
  const url = subArgs.find((a) => !a.startsWith('-'));
  if (!url) {
    console.error(`Usage: ${CLI_CMD} observe <http(s)://...> [--allow-localhost] [--viewport WxH]`);
    process.exit(1);
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) {
    console.error(`ERROR (observe): missing protocol in "${url}" — did you mean "https://${url}"?`);
    process.exit(1);
  }
  const vpRaw = flag('--viewport', '');
  let viewport;
  if (vpRaw) {
    const vpMatch = /^(\d+)x(\d+)$/i.exec(vpRaw);
    if (!vpMatch) {
      console.error(`ERROR (observe): invalid --viewport "${vpRaw}" (expected WxH, e.g. 1280x800 or 390x844).`);
      process.exit(1);
    }
    viewport = { width: Number(vpMatch[1]), height: Number(vpMatch[2]) };
  }
  let browser = null;
  try {
    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: argv.includes('--allow-localhost'),
      ...(viewport ? { viewport } : {}),
    });
    const pg = await browser.newPage(viewport ? { width: viewport.width, height: viewport.height } : {});
    const res = await pg.goto(url);
    console.log(res.view1d.text);
    console.error(`\n[cyclade-1d] scene=${res.world.scene12}(${res.world.sceneConf.toFixed(2)}) | nodes=${res.view1d.visibleNodes}/${res.view1d.totalNodes} | interactive=${res.view1d.interactiveCount} | ~${res.view1d.tokenEstimate} tok | capture=${res.world.captureMs}ms | onnx=${res.world.inferMs.toFixed(1)}ms`);
  } catch (err) {
    console.error(`ERROR (observe): ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
} else if (cmd === 'skills') {
  validateSubcommandFlags(subArgs, ['--allow-unsigned', '--json'], ['--trusted-webmcp-keys'], 'skills');
  const positional = subArgs.filter((a, i, arr) => !a.startsWith('-') && !(i > 0 && arr[i - 1] === '--trusted-webmcp-keys'));
  const sub = positional[0] || 'list';
  const keysSpec = flag('--trusted-webmcp-keys', process.env.CYCLADE_TRUSTED_WEBMCP_KEYS || '');
  const trustedPublicKeys = loadTrustedPublicKeysFromSpec(keysSpec, `skills ${sub}`);
  if (sub === 'validate') {
    const targetFile = positional[1];
    if (!targetFile) {
      console.error(`Usage: ${CLI_CMD} skills validate <file.webmcp> [--allow-unsigned] [--trusted-webmcp-keys <pub.pem>]`);
      process.exit(1);
    }
    if (!fs.existsSync(targetFile)) {
      console.error(`ERROR (skills validate): file not found: "${targetFile}"`);
      process.exit(1);
    }
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    } catch (err) {
      console.error(`ERROR (skills validate): invalid JSON in "${targetFile}" — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    const v = validateWebMcpDocument(doc, {
      requireIntegrity: !argv.includes('--allow-unsigned'),
      ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
    });
    console.log(JSON.stringify(v, null, 2));
    process.exit(v.valid ? 0 : 1);
  } else if (sub === 'seal') {
    const targetFile = positional[1];
    if (!targetFile) {
      console.error(`Usage: ${CLI_CMD} skills seal <file.webmcp>`);
      process.exit(1);
    }
    if (!fs.existsSync(targetFile)) {
      console.error(`ERROR (skills seal): file not found: "${targetFile}"`);
      process.exit(1);
    }
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    } catch (err) {
      console.error(`ERROR (skills seal): invalid JSON in "${targetFile}" — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    const pre = validateWebMcpDocument({ ...doc, integrity: undefined }, { requireIntegrity: false });
    if (!pre.valid) {
      console.error(`ERROR (skills seal): cannot seal invalid .webmcp document — ${pre.errors.join('; ')}`);
      process.exit(1);
    }
    const sealed = { ...doc, integrity: computeWebMcpIntegrity(doc) };
    fs.writeFileSync(targetFile, JSON.stringify(sealed, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
    console.log(JSON.stringify({ ok: true, file: path.resolve(targetFile), integrity: sealed.integrity }, null, 2));
    process.exit(0);
  } else if (sub === 'list') {
    const reg = new WebMcpRegistry({
      webmcpDir: path.join(defaultCycladeHomeDir(), 'webmcp'),
      allowUnsigned: argv.includes('--allow-unsigned'),
      ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
    });
    const stats = reg.reload();
    const tools = reg.listTools({ limit: 50 }).map((t) => ({
      kind: 'site',
      ref: t.ref,
      mcpName: t.mcpName,
      description: t.tool.description,
    }));
    const flows = (typeof reg.listFlows === 'function' ? reg.listFlows({ limit: 50 }) : []).map((f) => ({
      kind: 'flow',
      ref: f.id,
      name: f.name,
      description: f.description,
    }));
    if (stats.errors.length > 0 && !jsonOut) {
      for (const e of stats.errors) {
        console.error(`[WARN] skipped ${path.basename(e.file)}: ${e.errors.join('; ')}`);
      }
    }
    console.log(JSON.stringify([...tools, ...flows], null, 2));
  } else {
    console.error(`ERROR (skills): unknown subcommand "${sub}". Expected "list", "validate <file>", or "seal <file>".`);
    process.exit(1);
  }
} else if (cmd === 'run') {
  validateSubcommandFlags(
    subArgs,
    ['--allow-commit', '--confirm-commit', '--allow-localhost', '--allow-unsigned'],
    ['--tool', '--input', '--trusted-webmcp-keys'],
    'run',
  );
  const file = subArgs.find((a, i, arr) => !a.startsWith('-') && !(i > 0 && ['--tool', '--input', '--trusted-webmcp-keys'].includes(arr[i - 1])));
  if (!file || !fs.existsSync(file)) {
    console.error(`Usage: ${CLI_CMD} run <file.webmcp> [--tool <name>] [--input '{...}'] [--allow-commit] [--allow-localhost] [--allow-unsigned] [--trusted-webmcp-keys <pub.pem>]`);
    process.exit(1);
  }
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`ERROR (run): invalid JSON in "${file}" — ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const allowUnsigned = argv.includes('--allow-unsigned');
  const keysPath = flag('--trusted-webmcp-keys', process.env.CYCLADE_TRUSTED_WEBMCP_KEYS || '');
  const trustedPublicKeys = loadTrustedPublicKeysFromSpec(keysPath, 'run');
  const validation = validateWebMcpDocument(doc, {
    requireIntegrity: !allowUnsigned,
    ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
  });
  if (!validation.valid) {
    console.error(`ERROR (run): invalid .webmcp document — ${validation.errors.join('; ')}`);
    process.exit(1);
  }
  let input;
  try {
    input = JSON.parse(flag('--input', '{}'));
  } catch (err) {
    console.error(`ERROR (run): invalid --input JSON — ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const confirmCommit = argv.includes('--allow-commit') || argv.includes('--confirm-commit');
  const allowLocalhost = argv.includes('--allow-localhost');
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost, confirmCommit });
  try {
    const pg = await browser.newPage();
    const reg = new WebMcpRegistry({ allowUnsigned, ...(trustedPublicKeys ? { trustedPublicKeys } : {}) });
    reg.reload();
    let res;
    if (doc.kind === 'flow') {
      res = await executeWebMcpFlow(doc, input, {
        registry: reg,
        confirmCommit,
        verifyIntegrity: !allowUnsigned,
        ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
        createPage: () => browser.newPage({ allowLocalhost, confirmCommit }),
        replayCtx: {
          page: pg,
          allowLocalhost,
          confirmCommit,
          verifyIntegrity: !allowUnsigned,
          ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
        },
      });
    } else {
      const toolName = flag('--tool', doc.tools?.[0]?.name || '');
      res = await executeWebMcpTool(doc, toolName, input, {
        page: pg,
        allowLocalhost,
        confirmCommit,
        verifyIntegrity: !allowUnsigned,
        ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
      });
    }
    console.log(JSON.stringify(res, null, 2));
    process.exitCode = res.ok ? 0 : 1;
  } finally {
    await browser.close().catch(() => {});
  }
} else {
  console.error(`Unknown command: ${cmd}. Run "${CLI_CMD} help".`);
  process.exit(1);
}
