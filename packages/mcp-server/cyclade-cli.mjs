#!/usr/bin/env node
/**
 * CYCLADE CLI — Pure Terminal Interface for Cyclade Browser (`Retina` + `Cyclade-1` + `Cyclade-1D` + `.webmcp`).
 *
 *   - `cyclade init [--apply]`         → Auto-detect & configure MCP across 9 AI clients
 *   - `cyclade pull [--verify]`        → Download & SHA-256 verify `Cyclade-1` ONNX + `potion101_32k`
 *   - `cyclade doctor [--json]`        → Verify Chromium, `Cyclade-1` ONNX, `Potion-101`, `.webmcp` & CPU latency
 *   - `cyclade observe <url>`          → Open URL and print `Cyclade-1D` 2D→1D projection
 *   - `cyclade run <file.webmcp>`      → Validate & replay `.webmcp` (site or flow) at Speed 1/2 (0 LLM)
 *   - `cyclade skills [list|validate]` → List or validate `.webmcp` skills in `~/.cyclade/webmcp/`
 *   - `cyclade mcp`                    → Launch the MCP 2024-11-05 stdio server (forwards SIGINT/SIGTERM)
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

const jsonOut = argv.includes('--json');

if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`Cyclade Browser CLI (Retina + Cyclade-1 + Cyclade-1D + .webmcp)

Usage:
  cyclade init [--apply] [--client <id>] [--all] [--json]
                                                 Detect & wire MCP config across 9 AI clients (dry-run by default)
  cyclade pull [--repo <owner/repo>] [--revision <rev>] [--manifest <file|url>] [--sha256 <hex>]
               [--verify] [--emit-manifest [file]] [--allow-unverified] [--dry-run] [--force]
                                                 Download & SHA-256 verify Cyclade-1 ONNX + Potion-101 pack
  cyclade doctor [--json]                        Check Chromium, Cyclade-1 ONNX, Potion-101 & CPU smoke latency
  cyclade observe <url> [--allow-localhost] [--viewport WxH]
                                                 Project a live 2D web viewport into Cyclade-1D
  cyclade run <file.webmcp> [--tool <name>] [--input '{...}'] [--allow-commit] [--allow-localhost]
                                                 Validate & execute a .webmcp skill/flow at Speed 1/2 (0 LLM tokens)
  cyclade skills [list|validate <file>]          Inspect or validate local ~/.cyclade/webmcp/ skills
  cyclade mcp [--cdp-endpoint <url>] [--locale <tag>] [--timezone <tz>] [--proxy <url>] [--proxy-bypass <list>]
              [--allow-localhost] [--allow-commit] [--commit-gate-ui] [--allow-webmcp-write] [--no-crops]
                                                 Run the pure Cyclade Browser stdio MCP server`);
  process.exit(0);
}

if (cmd === 'mcp') {
  const child = spawn(process.execPath, [path.join(HERE, 'cyclade-mcp.mjs'), ...argv.slice(1)], { stdio: 'inherit' });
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
  const apply = argv.includes('--apply');
  const includeAll = argv.includes('--all');
  const targetClient = flag('--client', '').trim().toLowerCase();
  const homeDir = flag('--home', '') || undefined;

  const detected = detectInstalledAiClients(homeDir ? { homeDir } : undefined);
  const selected = detected.filter((c) => {
    if (targetClient) return c.id.toLowerCase() === targetClient;
    return includeAll || c.installed;
  });

  const actions = selected.map((c) =>
    configureAiClient(c, {
      nodePath: process.execPath,
      cliPath: CLI_PATH,
      apply,
    }),
  );

  let chrome = null;
  try { chrome = findChromiumBinary(); } catch {}
  const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
  const potionDir = typeof Cyclade1OnnxEngine.resolveDefaultPotionPackDir === 'function'
    ? Cyclade1OnnxEngine.resolveDefaultPotionPackDir()
    : null;

  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    cliPath: CLI_PATH,
    nodePath: process.execPath,
    chromium: chrome,
    modelPath: onnxPath,
    potionPackDir: potionDir,
    detectedClients: detected.map((c) => ({ id: c.id, name: c.name, installed: c.installed, configured: c.configured, configPath: c.configPath })),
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
        console.log(`  [${a.action.toUpperCase()}] ${a.name} (${a.id}) -> ${a.configPath}`);
      }
      if (!apply) {
        console.log(`\nRe-run with \`${CLI_CMD} init --apply\` to write these MCP entries (existing files are backed up with a timestamp).`);
      }
    }
  }
} else if (cmd === 'pull') {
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
      console.log(`Potion101: ${potionPackDir || 'NOT FOUND'}`);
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
      console.log(`WebMCP   : ${regStats.loadedSites} sites, ${regStats.loadedTools} tools (${reg.webmcpDir})`);
      console.log(`Smoke OK : nodes=${obs.world.nodes.length} | capture=${obs.world.captureMs}ms | onnx=${obs.world.inferMs.toFixed(1)}ms | scene=${obs.world.scene12}`);
    }
    if (!report.ok) process.exit(1);
  } finally {
    await browser.close().catch(() => {});
    smokeServer.closeAllConnections?.();
    await new Promise((resolve) => smokeServer.close(() => resolve()));
  }
} else if (cmd === 'observe') {
  const url = argv[1];
  if (!url) { console.error(`Usage: ${CLI_CMD} observe <http(s)://...> [--allow-localhost] [--viewport WxH]`); process.exit(1); }
  const vpRaw = flag('--viewport', '');
  const vpMatch = /^(\d+)x(\d+)$/i.exec(vpRaw);
  const viewport = vpMatch ? { width: Number(vpMatch[1]), height: Number(vpMatch[2]) } : undefined;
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
  const sub = argv[1] || 'list';
  const reg = new WebMcpRegistry({ webmcpDir: path.join(defaultCycladeHomeDir(), 'webmcp') });
  reg.reload();
  if (sub === 'validate' && argv[2]) {
    const doc = JSON.parse(fs.readFileSync(argv[2], 'utf8'));
    const v = validateWebMcpDocument(doc);
    console.log(JSON.stringify(v, null, 2));
    process.exit(v.valid ? 0 : 1);
  }
  console.log(JSON.stringify(reg.listTools({ limit: 50 }).map((t) => ({ ref: t.ref, mcpName: t.mcpName, description: t.tool.description })), null, 2));
} else if (cmd === 'run') {
  const file = argv[1];
  if (!file || !fs.existsSync(file)) { console.error('Usage: cyclade run <file.webmcp> [--tool <name>] [--input \'{...}\'] [--allow-commit]'); process.exit(1); }
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const validation = validateWebMcpDocument(doc);
  if (!validation.valid) {
    console.error(`ERROR (run): invalid .webmcp document — ${validation.errors.join('; ')}`);
    process.exit(1);
  }
  if (doc.integrity && typeof computeWebMcpIntegrity === 'function') {
    const expected = computeWebMcpIntegrity(doc);
    if (expected !== doc.integrity) {
      console.error(`ERROR (run): SHA-256 integrity mismatch on "${file}" (expected ${doc.integrity}, computed ${expected})`);
      process.exit(1);
    }
  }
  const input = JSON.parse(flag('--input', '{}'));
  const confirmCommit = argv.includes('--allow-commit') || argv.includes('--confirm-commit');
  const allowLocalhost = argv.includes('--allow-localhost');
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost, confirmCommit });
  try {
    const pg = await browser.newPage();
    const reg = new WebMcpRegistry();
    reg.reload();
    let res;
    if (doc.kind === 'flow') {
      res = await executeWebMcpFlow(doc, input, { registry: reg, confirmCommit, replayCtx: { page: pg, allowLocalhost, confirmCommit } });
    } else {
      const toolName = flag('--tool', doc.tools?.[0]?.name || '');
      res = await executeWebMcpTool(doc, toolName, input, { page: pg, allowLocalhost, confirmCommit });
    }
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } finally {
    await browser.close().catch(() => {});
    smokeServer.closeAllConnections?.();
    await new Promise((resolve) => smokeServer.close(() => resolve()));
  }
} else {
  console.error(`Unknown command: ${cmd}. Run "cyclade help".`);
  process.exit(1);
}
