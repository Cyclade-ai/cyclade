#!/usr/bin/env node
/**
 * CYCLADE CLI — Pure Terminal Interface for Cyclade Browser (`Retina` + `Cyclade-1` + `Cyclade-1D` + `.webmcp`).
 *
 *   - `cyclade pull [--verify]`                    → Download & SHA-256 verify `Cyclade-1` ONNX + `potion101_32k`
 *   - `cyclade doctor [--clean] [--json]`          → Verify Chromium, `Cyclade-1` ONNX, `Potion-101`, `.webmcp`, orphans & CPU latency
 *   - `cyclade init [--apply] [--client <id>]`     → Auto-detect & configure MCP across 9 AI clients
 *   - `cyclade clean [--dry-run] [--json]`         → Terminate verified orphan Chrome processes & clean stale temp profiles
 *   - `cyclade observe <url>`                      → Open URL and print `Cyclade-1D` 2D→1D projection
 *   - `cyclade peek <url>`                         → Open live interactive Peek window (human login / visual check)
 *   - `cyclade run <file.webmcp|ref>`              → Validate & replay `.webmcp` (site or flow) at Speed 1/2 (0 LLM)
 *   - `cyclade skills [list|inspect|validate|seal|keygen|sign]` → Full `.webmcp` lifecycle & Ed25519 signing
 *   - `cyclade mcp` (alias: `serve`)               → Launch the MCP 2024-11-05 stdio server in-process
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { detectInstalledAiClients, configureAiClient, resolveAiClientId } from './auto-config.mjs';
import {
  DEFAULT_HF_REVISION,
  defaultVersionedModelsDir,
  pullCycladeModels,
  resolveModelsDirWithLegacyFallback,
  verifyLocalModels,
  buildModelManifest,
  sha256File,
} from './model-pull.mjs';
import { openPeekSession, openNativeLoginWindow, killAllPeekSessionsSync } from './peek-window.mjs';
import {
  buildCompactStepsPreview as summarizeStepsCompact,
  isLoopbackLikeUrl,
  isTruthyEnv,
  loadTrustedPublicKeysFromSpec as loadTrustedKeysShared,
  parsePrivateOriginsList,
  printSsrfAndTlsHints,
  readUtf8StripBom,
  redactResultUrls,
} from './shared-policy.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = fileURLToPath(import.meta.url);
const CLI_CMD = /[\\/]_npx[\\/]/.test(CLI_PATH) ? 'npx @cyclade/mcp' : 'cyclade';
const PKG_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version || '1.2.3';
  } catch {
    return '1.2.3';
  }
})();

const cdpCorePkg = require('@cyclade/cdp-core');
const { findChromiumBinary } = cdpCorePkg;
const enginePkg = require('@cyclade/engine');
const {
  CycladeBrowser,
  Cyclade1OnnxEngine,
  WebMcpRegistry,
  executeWebMcpTool,
  executeWebMcpFlow,
  validateWebMcpDocument,
  validateWebMcpPatchOverlay,
  assertSafeNavigationUrlWithDns,
  computeWebMcpIntegrity,
  defaultCycladeHomeDir,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  signWebMcpPatchOverlay,
  verifyWebMcpSignature,
  verifyWebMcpPatchOverlay,
} = enginePkg;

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

function safeChmodSync(filePath, mode) {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    /* ignore non-POSIX filesystem / SMB permission errors */
  }
}

function detectBrowserBrandInfo(binPath) {
  if (!binPath) return { brand: null, label: null };
  let brand = typeof cdpCorePkg.detectBrowserBrand === 'function' ? cdpCorePkg.detectBrowserBrand(binPath) : null;
  if (!brand) {
    const base = (String(binPath).split(/[\\/]/).pop() || '').toLowerCase();
    if (base === 'msedge' || base === 'msedge.exe' || base.startsWith('microsoft-edge') || base.includes('microsoft edge')) brand = 'edge';
    else if (base.includes('brave')) brand = 'brave';
    else if (base.includes('chromium')) brand = 'chromium';
    else brand = 'chrome';
  }
  const labelMap = {
    edge: 'Microsoft Edge',
    chrome: 'Google Chrome',
    brave: 'Brave',
    chromium: 'Chromium',
  };
  return { brand, label: labelMap[brand] || 'Chromium' };
}

function probeChromiumBinary() {
  try {
    const binPath = findChromiumBinary();
    const { brand, label } = detectBrowserBrandInfo(binPath);
    return { path: binPath || null, brand, brandLabel: label, error: null };
  } catch (err) {
    return {
      path: null,
      brand: null,
      brandLabel: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function loadTrustedPublicKeysFromSpec(spec, contextLabel) {
  try {
    return loadTrustedKeysShared(spec, { anonymizeLabels: true });
  } catch (err) {
    console.error(`ERROR (${contextLabel}): ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

function parseBoundedNumberFlag(name, min, max, contextLabel) {
  const raw = flag(name, '');
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    console.error(`ERROR (${contextLabel}): ${name} must be a number between ${min} and ${max} (got "${raw}").`);
    process.exit(1);
  }
  return n;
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

function cliFriendlyErrors(errors) {
  return errors.map((e) => String(e).replace(/\bpass allowUnsigned\b/g, 'pass --allow-unsigned'));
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
    if (key === '--http-safe-methods' && eqIdx >= 0) {
      console.error('ERROR: --http-safe-methods is a flag without a value.');
      process.exit(1);
    }
    if (boolSet.has(key)) continue;
    if (valSet.has(key)) {
      if (eqIdx >= 0) {
        const inlineVal = tok.slice(eqIdx + 1);
        if (key === '--trusted-webmcp-keys' && inlineVal.trimStart().startsWith('-----BEGIN')) {
          console.error(`ERROR (${subCmdName}): --trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.`);
          process.exit(1);
        }
        if (!inlineVal.trim()) {
          console.error(`ERROR (${subCmdName}): flag "${key}" requires a non-empty value.`);
          process.exit(1);
        }
      } else {
        const nextVal = subArgs[i + 1];
        if (key === '--trusted-webmcp-keys' && typeof nextVal === 'string' && nextVal.trimStart().startsWith('-----BEGIN')) {
          console.error(`ERROR (${subCmdName}): --trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.`);
          process.exit(1);
        }
        if (nextVal === undefined || !nextVal.trim() || nextVal.startsWith('-')) {
          console.error(`ERROR (${subCmdName}): flag "${key}" requires a non-empty value.`);
          process.exit(1);
        }
        i++; // consume value token
      }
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

function extractPositionals(subArgs, valueFlags) {
  const valSet = new Set(valueFlags);
  const out = [];
  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    if (tok.startsWith('-')) {
      if (!tok.includes('=') && valSet.has(tok)) i++;
      continue;
    }
    out.push(tok);
  }
  return out;
}

function inspectStaleResourcesSafe(opts = {}) {
  if (typeof cdpCorePkg.inspectStaleChromeResources === 'function') {
    return cdpCorePkg.inspectStaleChromeResources(opts);
  }
  return {
    tmpDir: '',
    orphanProcesses: [],
    staleDirs: [],
    activeDirs: [],
    totalStaleBytes: 0,
    unavailable: true,
  };
}

function cleanStaleResourcesSafe(opts = {}) {
  if (typeof cdpCorePkg.cleanupStaleChromeResources === 'function') {
    return cdpCorePkg.cleanupStaleChromeResources(opts);
  }
  return {
    dryRun: Boolean(opts.dryRun),
    killedPids: [],
    removedDirs: [],
    freedBytes: 0,
    skippedActiveDirs: [],
    errors: [],
    unavailable: true,
  };
}

function normalizeHygieneScan(raw) {
  const orphanProcesses = Array.isArray(raw?.orphanProcesses) ? raw.orphanProcesses : [];
  const orphanPids = orphanProcesses.map((p) => (typeof p === 'number' ? p : p?.pid)).filter((n) => Number.isInteger(n));
  const staleDirs = Array.isArray(raw?.staleDirs) ? raw.staleDirs : [];
  const activeDirs = Array.isArray(raw?.activeDirs) ? raw.activeDirs : [];
  const totalBytes = typeof raw?.totalStaleBytes === 'number'
    ? raw.totalStaleBytes
    : staleDirs.reduce((acc, d) => acc + (typeof d?.bytes === 'number' ? d.bytes : 0), 0);
  return {
    orphanProcesses,
    orphanPids,
    staleDirs,
    activeDirs,
    totalStaleBytes: totalBytes,
    totalMb: Number((totalBytes / 1048576).toFixed(2)),
  };
}

function normalizeHygieneClean(raw) {
  const killed = Array.isArray(raw?.killedPids) ? raw.killedPids : [];
  const removed = Array.isArray(raw?.removedDirs) ? raw.removedDirs : [];
  const freedBytes = typeof raw?.freedBytes === 'number' ? raw.freedBytes : 0;
  const skippedActiveDirs = Array.isArray(raw?.skippedActiveDirs) ? raw.skippedActiveDirs : [];
  return {
    killedPids: killed,
    removedDirs: removed,
    freedBytes,
    reclaimedMb: Number((freedBytes / 1048576).toFixed(2)),
    skippedActiveDirs,
    errors: Array.isArray(raw?.errors) ? raw.errors : [],
  };
}

function validateSignatureStructure(sigObj) {
  if (!sigObj || typeof sigObj !== 'object' || Array.isArray(sigObj)) {
    return { ok: false, reason: 'signature must be an object' };
  }
  if (sigObj.alg !== 'Ed25519') {
    return { ok: false, reason: `unsupported signature algorithm "${String(sigObj.alg)}" (expected "Ed25519")` };
  }
  if (typeof sigObj.sig !== 'string' || !sigObj.sig.trim()) {
    return { ok: false, reason: 'missing base64 signature payload (signature.sig)' };
  }
  const rawBuf = Buffer.from(sigObj.sig, 'base64');
  if (rawBuf.length !== 64) {
    return { ok: false, reason: `invalid Ed25519 signature byte length (${rawBuf.length}, expected 64 bytes)` };
  }
  if (typeof sigObj.signedAt !== 'string' || !sigObj.signedAt.trim()) {
    return { ok: false, reason: 'missing signature.signedAt timestamp' };
  }
  return { ok: true };
}

const SUBCOMMAND_HELP = {
  setup: `Usage: ${CLI_CMD} setup [--client <id>] [--dry-run] [--offline] [--json]

Install and verify the standard Cyclade-1 pack. Test a real click in an isolated browser.
With --client, connect only that client after the test passes. A different existing entry
is preserved. Without --client, leave all client configurations unchanged.

  --client <id>   codex (codex-cli), cursor, claude-desktop, claude-code, vscode (vscode-copilot),
                  gemini (gemini-cli), windsurf, antigravity or vibe (mistral-vibe)
  --dry-run       Check paths and hashes without network, browser launch or file changes
  --offline       Use verified local files only
  --json          Print one report for automation. A preview always has ready=false.

Examples
  ${CLI_CMD} setup --client codex
  ${CLI_CMD} setup --client cursor --dry-run
  ${CLI_CMD} setup --offline`,
  'agent-skill': `Usage: ${CLI_CMD} agent-skill [--apply] [--dir <skills-directory>]

Preview or install the bundled cyclade-browser agent guide.
Defaults to CODEX_HOME/skills or ~/.codex/skills. Use --dir to choose another skills directory.
Existing guides are preserved. MCP configuration and .webmcp workflows are unchanged.`,
  init: `Usage: ${CLI_CMD} init [--apply] [--client <id>] [--all] [--home <dir>] [--locale <tag>]
                    [--timezone <tz>] [--commit-gate-ui] [--allow-webmcp-write]
                    [--allow-localhost] [--allow-commit-localhost] [--http-safe-methods]
                    [--allow-private-network] [--allow-private-origins <csv>] [--ignore-https-errors] [--json]

Detect installed AI clients (9 supported) and preview or write the Cyclade MCP server config.
  --apply                        Write configuration changes (creates timestamped .bak backups)
  --client <id>                  Target a single client safely (claude-desktop, claude-code, antigravity,
                                 gemini (gemini-cli), cursor, windsurf, vscode (vscode-copilot),
                                 codex (codex-cli), vibe (mistral-vibe))
  --all                          Include clients not currently detected on this machine
  --home <dir>                   Override home directory for client config detection
  --locale <tag>                 Pass --locale <tag> (e.g. fr-FR, en-US) into the MCP server config
  --timezone <tz>                Pass --timezone <tz> (e.g. Europe/Paris) into the MCP server config
  --commit-gate-ui               Pass --commit-gate-ui (interactive approval window for commits)
  --allow-webmcp-write           Pass --allow-webmcp-write (allow updating existing unsigned skills)
  --allow-localhost              Pass --allow-localhost (enable loopback URLs for local dev)
  --allow-commit-localhost       Pass --allow-commit-localhost (auto-approve commits on localhost only)
  --http-safe-methods            Limit intercepted HTTP requests to GET, HEAD and OPTIONS
  --allow-private-network        Pass --allow-private-network (enable RFC1918/corporate intranet; IMDS stays blocked)
  --allow-private-origins <csv>  Pass --allow-private-origins <origin|*.domain|cidr,...> (least-privilege intranet)
  --ignore-https-errors          Pass --ignore-https-errors (trust self-signed corporate intranet TLS certs)
  --json                         Output machine-readable JSON`,

  pull: `Usage: ${CLI_CMD} pull [--dest <dir>] [--repo <owner/repo>] [--revision <rev>] [--endpoint <url>]
                    [--manifest <file|url>] [--sha256 <hex>] [--verify] [--emit-manifest [file]]
                    [--dry-run] [--force] [--allow-unverified] [--json]

Download and cryptographically verify Cyclade-1.1 ONNX INT8 + Potion-101 runtime pack (~46.5 MiB).
  --verify              Verify local files offline against pinned SHA-256 manifest
  --dry-run             Show download plan without writing files
  --dest <dir>          Override destination models directory (default: $CYCLADE_HOME/models/${DEFAULT_HF_REVISION})
  --revision <rev>      Hugging Face git ref/tag (default: v1.1.0)
  --manifest <file|url> Custom SHA-256 manifest path or URL
  --emit-manifest [out] Generate a deterministic manifest.json from local models
  --force               Re-download even when cached files match SHA-256
  --allow-unverified    Explicitly allow downloading without a pinned SHA-256 digest`,

  doctor: `Usage: ${CLI_CMD} doctor [--clean] [--json]

Verify Chromium, Cyclade-1 ONNX INT8, Potion-101 vocabulary, local .webmcp skills,
orphan Chrome processes / stale temp profiles, and live CPU inference latency.
  --clean               Terminate verified orphan Chrome PIDs and clean stale temp profiles first
  --json                Output machine-readable JSON`,

  clean: `Usage: ${CLI_CMD} clean [--dry-run] [--json]

Safely terminate verified orphan Cyclade Chrome processes (never touching active sessions)
and reclaim stale temporary profile/download/peek directories (cyclade-chrome-*, prof_cyc_*, etc.).
  --dry-run             Report orphan PIDs and reclaimable MB without killing or deleting
  --json                Output machine-readable JSON`,

  observe: `Usage: ${CLI_CMD} observe <http(s)://...> [--allow-localhost] [--allow-private-network] [--http-safe-methods]
                       [--allow-private-origins <csv>] [--ignore-https-errors]
                       [--viewport WxH] [--locale <tag>] [--timezone <tz>] [--json]
                       [--focus <subject>] [--max-chars <n>]

Open a URL in headless Chromium/Edge, run Retina + Cyclade-1, and print the Cyclade-1D 2D->1D projection.
  --allow-localhost              Allow loopback URLs (127.0.0.1 / localhost)
  --allow-private-network        Allow RFC1918 / corporate intranet hosts (IMDS & pivots stay blocked)
  --allow-private-origins <csv>  Allow specific intranet origins, *.corp.local suffixes, or RFC1918 CIDRs
  --ignore-https-errors          Trust self-signed intranet HTTPS certificates
  --viewport WxH                 Set viewport dimensions (e.g. 390x844 or 1280x800)
  --locale <tag>                 Browser locale (e.g. fr-FR, en-US)
  --timezone <tz>                IANA timezone (e.g. Europe/Paris)
  --focus <subject>              Prefer visible text or a row reference (up to 160 characters)
  --max-chars <n>                1200–28000 characters (default 2400 with focus, 12000 otherwise)
  --json                         Output structured JSON instead of raw Cyclade-1D text`,

  peek: `Usage: ${CLI_CMD} peek <http(s)://...> [--profile <dir>] [--allow-localhost] [--allow-private-network]
                    [--allow-private-origins <csv>] [--ignore-https-errors] [--timeout <sec>]

Open an interactive local Peek window (zero Electron) to inspect a live page or sign in manually.
  --profile <dir>                Use a persistent Chrome/Edge user-data-dir (native --app window for Passkey/SSO)
  --allow-localhost              Allow loopback URLs (127.0.0.1 / localhost)
  --allow-private-network        Allow RFC1918 / corporate intranet hosts (IMDS & pivots stay blocked)
  --allow-private-origins <csv>  Allow specific intranet origins, *.corp.local suffixes, or RFC1918 CIDRs
  --ignore-https-errors          Trust self-signed intranet HTTPS certificates
  --timeout <sec>                Session timeout in seconds (default: 180)`,

  skills: `Usage: ${CLI_CMD} skills [list | inspect <file|ref> | validate <file> | seal <file> |
                      keygen [--out <dir>] [--name <prefix>] [--force] |
                      sign <file> --key <cyclade-ed25519.key> [--publisher <name>] [--key-id <id>]]
                     [--allow-unsigned] [--trusted-webmcp-keys <cyclade-ed25519.pub|dir>] [--json]

Inspect, validate, SHA-256 seal, or Ed25519 sign declarative .webmcp skills, flows, and .patch.json overlays.
  list                  List valid skills and flows in $CYCLADE_HOME/webmcp/ (default)
  inspect <file|ref>    Show entry URL, inputs, steps, extractors, integrity, signature & active overlay
  validate <file>       Verify schema, Zero-Trust rules, SHA-256 integrity, and Ed25519 signature (fail-closed)
  seal <file>           Validate and stamp canonical SHA-256 integrity hash onto <file>
  keygen                Generate a local Ed25519 keypair (cyclade-ed25519.key 0600 + .pub 0644)
  sign <file>           Cryptographically sign a .webmcp document or .patch.json overlay with Ed25519`,

  run: `Usage: ${CLI_CMD} run <file.webmcp|siteId/tool|flowId> [--tool <name>] [--input '{...}']
                   [--min-score <0.55..0.95>] [--min-margin <0.04..0.40>]
                   [--allow-commit] [--allow-localhost] [--allow-private-network] [--http-safe-methods]
                   [--allow-private-origins <csv>] [--ignore-https-errors]
                   [--allow-unsigned] [--trusted-webmcp-keys <cyclade-ed25519.pub|dir>]

Validate and execute a declarative .webmcp site skill (applying local .patch.json overlays)
or parallel multi-site flow at Speed 1/2 (0 LLM tokens).`,

  mcp: `Usage: ${CLI_CMD} mcp [--cdp-endpoint <url>] [--locale <tag>] [--timezone <tz>] [--proxy <url>]
                   [--proxy-bypass <list>] [--allow-localhost] [--allow-private-network]
                   [--allow-private-origins <csv>] [--ignore-https-errors]
                   [--allow-commit] [--allow-commit-localhost] [--commit-gate-ui]
                   [--allow-webmcp-write] [--allow-unsigned] [--http-safe-methods]
                   [--review-actions <file.json>]
                   [--trusted-webmcp-keys <cyclade-ed25519.pub|dir>] [--no-crops]
                   [--allow-invisible-ocr] [--show-unverified-icon-names]

Start the Cyclade Browser MCP 2024-11-05 stdio server (19 tools, alias "${CLI_CMD} serve").
--review-actions adds host confirmation checks for controls listed by origin in a local JSON file.
--http-safe-methods permits GET, HEAD and OPTIONS on intercepted HTTP(S) requests in a locally launched browser.
This can interrupt login and search. Use server-side permissions for read-only access.
--allow-invisible-ocr reads the invisible text layer of scanned PDF pages. Nobody sees this text: it can differ from the scan.
--show-unverified-icon-names prints the hidden name of a textless icon, marked "unverified". A site can write anything there.`,
};
SUBCOMMAND_HELP.serve = SUBCOMMAND_HELP.mcp;

const jsonOut = argv.includes('--json');

if (cmd === '--version' || cmd === '-v') {
  console.log(PKG_VERSION);
  process.exit(0);
}

if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`Cyclade Browser CLI v${PKG_VERSION} (Retina + Cyclade-1 + Cyclade-1D + .webmcp)

Setup & Health:
  ${CLI_CMD} setup [--client <id>] [--dry-run] [--offline] [--json]
                                                 Verify models, test a click, connect one named client
  ${CLI_CMD} pull [--verify] [--dry-run] [--force] [--manifest <file|url>]
                                                 Download & SHA-256 verify Cyclade-1 ONNX + Potion-101 pack
  ${CLI_CMD} doctor [--clean] [--json]              Check Chromium, Cyclade-1 ONNX, Potion-101, orphans & CPU latency
  ${CLI_CMD} init [--apply] [--client <id>] [--locale <tag>] [--timezone <tz>] [--commit-gate-ui]
                                                 Detect & wire MCP config across 9 AI clients (dry-run by default)
  ${CLI_CMD} agent-skill [--apply] [--dir <skills-directory>]   Preview or install the optional agent guide
  ${CLI_CMD} clean [--dry-run] [--json]             Reap verified orphan Chrome PIDs & stale temp profiles

Live Browser & MCP:
  ${CLI_CMD} observe <url> [--allow-localhost] [--allow-private-network] [--allow-private-origins <csv>]
                   [--ignore-https-errors] [--viewport WxH] [--locale <tag>] [--timezone <tz>] [--json]
                   [--focus <subject>] [--max-chars <n>]
                                                 Project a live 2D web viewport into Cyclade-1D
  ${CLI_CMD} peek <url> [--profile <dir>] [--allow-localhost] [--allow-private-network] [--ignore-https-errors]
                                                 Open an interactive local Peek window (login / visual inspection)
  ${CLI_CMD} mcp [--cdp-endpoint <url>] [--locale <tag>] [--timezone <tz>] [--proxy <url>] [--proxy-bypass <list>]
              [--allow-localhost] [--allow-private-network] [--allow-private-origins <csv>] [--ignore-https-errors]
              [--allow-commit] [--allow-commit-localhost] [--commit-gate-ui] [--allow-webmcp-write]
              [--allow-unsigned] [--trusted-webmcp-keys <pub|dir>] [--no-crops] [--http-safe-methods]
              [--review-actions <file.json>] [--allow-invisible-ocr] [--show-unverified-icon-names]
                                                 Run the pure Cyclade Browser stdio MCP server (alias: serve)

Skills (.webmcp — 0 LLM Replay):
  ${CLI_CMD} skills [list|inspect <file|ref>|validate <file>|seal <file>|keygen|sign <file> --key <key>]
                                                 Manage, inspect, validate, seal, and Ed25519 sign .webmcp skills
  ${CLI_CMD} run <file.webmcp|ref> [--tool <name>] [--input '{...}'] [--min-score <n>] [--min-margin <n>]
               [--allow-commit] [--allow-localhost] [--allow-private-network] [--allow-private-origins <csv>]
               [--ignore-https-errors] [--allow-unsigned] [--trusted-webmcp-keys <pub|dir>]
                                                 Validate & execute a .webmcp skill or parallel flow (0 LLM tokens)
  ${CLI_CMD} --version                           Print CLI version

Quickstart:
  ${CLI_CMD} setup --client codex                 Connect one client (see setup --help for all names)
  ${CLI_CMD} setup                                Prepare local CLI and SDK use only
  ${CLI_CMD} observe https://example.com

Security defaults: Commit Gate locked ON · SSRF loopback blocked · .webmcp SHA-256 fail-closed.
Run "${CLI_CMD} <command> --help" for detailed subcommand options.`);
  process.exit(0);
}

const subArgs = argv.slice(1);
if (SUBCOMMAND_HELP[cmd] && wantsSubcommandHelp(subArgs)) {
  console.log(SUBCOMMAND_HELP[cmd]);
  process.exit(0);
}

if (cmd === 'mcp' || cmd === 'serve') {
  validateSubcommandFlags(
    subArgs,
    ['--allow-localhost', '--allow-private-network', '--ignore-https-errors', '--allow-commit', '--allow-commit-localhost', '--commit-gate-ui', '--allow-webmcp-write', '--allow-unsigned', '--no-crops', '--http-safe-methods', '--allow-invisible-ocr', '--show-unverified-icon-names'],
    ['--cdp-endpoint', '--locale', '--timezone', '--proxy', '--proxy-bypass', '--trusted-webmcp-keys', '--allow-private-origins', '--review-actions', '--download-dir'],
    cmd,
  );
  // Run in-process (eliminates redundant wrapper Node PID, preserves true client PPID & clean SIGHUP/SIGTERM handling)
  const { startStdioServer } = await import('./cyclade-mcp.mjs');
  startStdioServer(subArgs);
} else if (cmd === 'setup') {
  const { setup } = await import('./setup.mjs');
  const result = await setup(subArgs, {
    cliPath: CLI_PATH, version: PKG_VERSION, probeChromiumBinary,
    progress: message => { if (!jsonOut) console.error(message); },
  });
  if (jsonOut) console.log(JSON.stringify(result, null, 2));
  else if (!result.ok) {
    console.error(`Setup stopped (${result.stage}). ${result.error}`);
    if (result.client) console.error('Client file  ' + result.client.path);
    if (result.stage === 'client' && result.server) console.error('Expected server  ' + JSON.stringify(result.server));
    if (result.stage === 'options') console.error(SUBCOMMAND_HELP.setup);
  } else if (!result.ready) {
    console.log(`Preview only. No changes. Browser  ${result.browser}`);
    console.log('Models  ' + result.modelsDir);
    console.log(result.needed.length ? 'Required or damaged files  ' + result.needed.join(', ') : 'Local model verification passed.');
    console.log(result.client ? 'Client  ' + result.client.path : 'No client selected.');
    console.log('Server  ' + JSON.stringify(result.server));
  } else {
    console.log(`Cyclade is ready. Verified ${result.verified} files and confirmed a click in ${result.browser}.`);
    if (result.client) {
      console.log(`${result.client.name}  ${result.client.path}`);
      if (result.client.backup) console.log('Backup  ' + result.client.backup);
      console.log('Restart ' + result.client.name + ' and ask it to open example.com with Cyclade and read the heading.');
    } else {
      console.log('No client settings changed. For any stdio client, use this server entry.');
      console.log(JSON.stringify(result.server, null, 2));
    }
  }
  if (!result.ok) process.exitCode = 1;
} else if (cmd === 'agent-skill') {
  validateSubcommandFlags(subArgs, ['--apply'], ['--dir'], cmd);
  if (extractPositionals(subArgs, ['--dir']).length || subArgs.some(arg => arg.startsWith('--apply='))) {
    console.error(SUBCOMMAND_HELP[cmd]);
    process.exit(1);
  }
  const name = 'cyclade-browser';
  const base = path.resolve(flag('--dir', path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'skills')));
  const target = path.join(base, name);
  const source = path.join(HERE, 'skills', name);
  const files = ['SKILL.md', 'agents/openai.yaml'];
  const apply = subArgs.includes('--apply');
  try {
    const existing = fs.lstatSync(target, { throwIfNoEntry: false });
    if (existing) {
      const current = existing.isDirectory() && files.every(file => {
        const dest = path.join(target, file);
        return fs.lstatSync(dest, { throwIfNoEntry: false })?.isFile() &&
          fs.readFileSync(dest).equals(fs.readFileSync(path.join(source, file)));
      });
      if (!current) throw new Error('Existing guide differs. Preserved ' + target);
      console.log('Already installed at ' + target);
    } else if (!apply) {
      console.log('Would install ' + name + ' at ' + target + '. Pass --apply to install.');
    } else {
      fs.mkdirSync(base, { recursive: true });
      const stage = fs.mkdtempSync(path.join(base, '.cyclade-guide-'));
      try {
        fs.mkdirSync(path.join(stage, 'agents'));
        for (const file of files) fs.copyFileSync(path.join(source, file), path.join(stage, file));
        fs.renameSync(stage, target);
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
      console.log('Installed at ' + target + '. Start a new agent session. MCP configuration is unchanged.');
    }
  } catch (error) {
    console.error('ERROR (agent-skill): ' + error.message);
    process.exitCode = 1;
  }
} else if (cmd === 'init') {
  validateSubcommandFlags(
    subArgs,
    ['--apply', '--all', '--json', '--commit-gate-ui', '--allow-webmcp-write', '--allow-localhost', '--allow-commit-localhost', '--allow-private-network', '--ignore-https-errors', '--http-safe-methods', '--no-crops', '--allow-invisible-ocr', '--show-unverified-icon-names'],
    ['--client', '--home', '--locale', '--timezone', '--allow-private-origins'],
    'init',
  );
  const apply = argv.includes('--apply');
  const includeAll = argv.includes('--all');
  const rawTargetClient = flag('--client', '').trim();
  const targetClient = resolveAiClientId(rawTargetClient);
  const homeDir = flag('--home', '') || undefined;

  const mcpArgs = [];
  const initLocale = flag('--locale', '').trim();
  const initTz = flag('--timezone', '').trim();
  const initPrivOrigins = flag('--allow-private-origins', '').trim();
  if (initLocale) mcpArgs.push('--locale', initLocale);
  if (initTz) mcpArgs.push('--timezone', initTz);
  if (argv.includes('--commit-gate-ui')) mcpArgs.push('--commit-gate-ui');
  if (argv.includes('--allow-webmcp-write')) mcpArgs.push('--allow-webmcp-write');
  if (argv.includes('--allow-localhost')) mcpArgs.push('--allow-localhost');
  if (argv.includes('--allow-commit-localhost')) mcpArgs.push('--allow-commit-localhost');
  if (argv.includes('--http-safe-methods')) mcpArgs.push('--http-safe-methods');
  if (argv.includes('--allow-private-network')) mcpArgs.push('--allow-private-network');
  if (initPrivOrigins) mcpArgs.push('--allow-private-origins', initPrivOrigins);
  for (const name of ['--ignore-https-errors', '--no-crops', '--allow-invisible-ocr', '--show-unverified-icon-names']) {
    if (argv.includes(name)) mcpArgs.push(name);
  }

  const detected = detectInstalledAiClients(homeDir ? { homeDir } : undefined);
  if (rawTargetClient && !detected.some((c) => c.id.toLowerCase() === targetClient)) {
    const validIds = detected.map((c) => c.id).join(', ');
    const errMsg = `unknown client "${rawTargetClient}". Valid clients: ${validIds} (aliases: codex, gemini, vscode, vibe)`;
    if (jsonOut) {
      console.log(JSON.stringify({ ok: false, error: errMsg, validClients: detected.map((c) => c.id) }, null, 2));
    } else {
      console.error(`ERROR (init): ${errMsg}`);
    }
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
      mcpArgs,
    }),
  );

  const chromeInfo = probeChromiumBinary();
  const chrome = chromeInfo.path;
  const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
  const potionDir = typeof Cyclade1OnnxEngine.resolveDefaultPotionPackDir === 'function'
    ? Cyclade1OnnxEngine.resolveDefaultPotionPackDir()
    : null;
  const hasErrors = actions.some((a) => a.action === 'error');

  const summary = {
    ok: !hasErrors,
    mode: apply ? 'apply' : 'dry-run',
    platform: process.platform,
    cliPath: CLI_PATH,
    nodePath: process.execPath,
    mcpArgs,
    chromium: chrome,
    browserBrand: chromeInfo.brand,
    ...(chromeInfo.error ? { chromiumError: chromeInfo.error } : {}),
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
    console.log(`  Chromium : ${chrome ? `${chrome} (${chromeInfo.brandLabel})` : chromeInfo.error ? `ERROR — ${chromeInfo.error}` : 'NOT FOUND (install Chrome/Chromium/Edge or set CYCLADE_CHROMIUM_PATH)'}`);
    console.log(`  Cyclade-1: ${onnxPath || `NOT FOUND (run "${CLI_CMD} pull")`}`);
    console.log(`  Potion101: ${potionDir || `NOT FOUND (run "${CLI_CMD} pull")`}`);
    if (mcpArgs.length > 0) console.log(`  MCP flags: ${mcpArgs.join(' ')}`);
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
        const firstId = actions[0]?.id || 'claude-code';
        console.log(`\nNext steps:`);
        console.log(`  Single client : ${CLI_CMD} init --client ${firstId} --apply`);
        console.log(`  All detected  : ${CLI_CMD} init --apply  (creates timestamped .bak backups)`);
      } else if (actions.some((a) => a.action === 'written')) {
        console.log('\nRestart your AI client (Claude Desktop, Claude Code, Cursor, VS Code, etc.) to activate Cyclade.');
      }
    }
    if (!onnxPath || !potionDir) {
      console.log(`Model pack missing — run "${CLI_CMD} pull" then "${CLI_CMD} doctor".`);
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
  const explicitDest = flag('--dest', '');
  const verifyOnly = argv.includes('--verify');
  const emitManifest = argv.includes('--emit-manifest') || argv.some((a) => a.startsWith('--emit-manifest='));
  const emitManifestPath = flag('--emit-manifest', '');
  const dryRun = argv.includes('--dry-run');
  const force = argv.includes('--force');
  const allowUnverified = argv.includes('--allow-unverified');
  const sha256 = flag('--sha256', '');
  const repoFlag = flag('--repo', '');
  const revisionFlag = flag('--revision', '');
  const effectiveRevision = revisionFlag || process.env.CYCLADE_HF_REVISION || DEFAULT_HF_REVISION;
  const baseModelsDir = path.join(defaultCycladeHomeDir(), 'models');
  const modelsDir = explicitDest
    ? path.resolve(explicitDest)
    : defaultVersionedModelsDir(baseModelsDir, effectiveRevision);
  const bundledManifestPath = path.join(HERE, 'MODEL_MANIFEST.json');
  const explicitManifest = flag('--manifest', '');
  const manifest =
    explicitManifest ||
    (!sha256 && !allowUnverified && !repoFlag && !revisionFlag && fs.existsSync(bundledManifestPath)
      ? bundledManifestPath
      : '');

  try {
    if (emitManifest) {
      const emitDir =
        explicitDest || fs.existsSync(path.join(modelsDir, 'cyclade-1-int8.onnx'))
          ? modelsDir
          : fs.existsSync(path.join(baseModelsDir, 'cyclade-1-int8.onnx'))
            ? baseModelsDir
            : modelsDir;
      const m = await buildModelManifest(emitDir, emitManifestPath ? { outPath: emitManifestPath } : {});
      if (emitManifestPath && !jsonOut) {
        console.log(`Manifest written (${m.files.length} files) -> ${path.resolve(emitManifestPath)}`);
      } else {
        console.log(JSON.stringify(m, null, 2));
      }
      process.exit(0);
    }
    if (verifyOnly) {
      let verifiedDir = modelsDir;
      let res;
      if (explicitDest) {
        res = await verifyLocalModels(modelsDir, { sha256, manifest });
      } else {
        const resolved = await resolveModelsDirWithLegacyFallback(baseModelsDir, {
          revision: effectiveRevision,
          sha256,
          manifest,
        });
        verifiedDir = resolved.legacyCheck && !resolved.check.files.some((f) => f.present)
          ? baseModelsDir
          : resolved.dir;
        res = resolved.legacyCheck && !resolved.check.files.some((f) => f.present)
          ? resolved.legacyCheck
          : resolved.check;
      }
      if (jsonOut) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`Cyclade Model Verification (${verifiedDir})`);
        if (res.error) console.error(`  [ERROR] ${res.error}`);
        for (const f of res.files) {
          const state = !f.present ? (f.required ? 'MISSING' : 'optional-absent') : f.mismatch ? 'SHA256-MISMATCH' : f.verified ? 'VERIFIED' : 'UNVERIFIED';
          console.log(`  [${state}] ${f.relPath}${f.sha256 ? ` (sha256=${f.sha256.slice(0, 16)}...)` : ''}`);
        }
        const hasLegacyV10 = res.files.some(
          (f) =>
            f.mismatch &&
            (f.sha256 === '4ff6de12d5b53e71b10ce0bd815f3c3fe484b4f1f8100d16dbbd419bf74dbc5b' ||
              f.sha256 === 'a81be86a7959d9b6c58b034f5c93ce8805e52585fe32828a3f1d559a607bed64'),
        );
        if (hasLegacyV10) {
          console.log(`\nHint: Cached Cyclade-1 v1.0.0 weights detected; run "${CLI_CMD} pull" to upgrade to Cyclade-1.1.`);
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
} else if (cmd === 'clean') {
  validateSubcommandFlags(subArgs, ['--dry-run', '--json'], [], 'clean');
  const dryRun = argv.includes('--dry-run');
  if (dryRun) {
    const scan = normalizeHygieneScan(inspectStaleResourcesSafe());
    const out = { ok: true, mode: 'dry-run', ...scan };
    if (jsonOut) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      console.log(`Cyclade Clean (DRY-RUN)`);
      console.log(`  Orphan Chrome PIDs : ${scan.orphanPids.length}${scan.orphanPids.length ? ` [${scan.orphanPids.join(', ')}]` : ''}`);
      console.log(`  Stale temp dirs    : ${scan.staleDirs.length} (${scan.totalMb.toFixed(2)} MB)`);
      if (scan.orphanPids.length > 0 || scan.staleDirs.length > 0) {
        console.log(`\nRun "${CLI_CMD} clean" to terminate orphan Chrome processes and reclaim ${scan.totalMb.toFixed(2)} MB.`);
      } else {
        console.log('  Clean — zero orphan Chrome processes or stale temp profiles.');
      }
    }
    process.exit(0);
  }
  const cleaned = normalizeHygieneClean(cleanStaleResourcesSafe({ dryRun: false, killOrphanProcesses: true }));
  const out = { ok: cleaned.errors.length === 0, mode: 'clean', ...cleaned };
  if (jsonOut) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(`Cyclade Clean (${out.ok ? 'OK' : 'PARTIAL'})`);
    console.log(`  Terminated orphan PIDs : ${cleaned.killedPids.length}${cleaned.killedPids.length ? ` [${cleaned.killedPids.join(', ')}]` : ''}`);
    console.log(`  Removed stale dirs     : ${cleaned.removedDirs.length} (reclaimed ${cleaned.reclaimedMb.toFixed(2)} MB)`);
    if (cleaned.skippedActiveDirs.length > 0) {
      console.log(`  Preserved active dirs  : ${cleaned.skippedActiveDirs.length} (live session)`);
    }
    for (const e of cleaned.errors) console.error(`  [WARN] ${e}`);
  }
  process.exit(out.ok ? 0 : 1);
} else if (cmd === 'doctor') {
  validateSubcommandFlags(subArgs, ['--clean', '--json'], [], 'doctor');
  try {
    const doClean = argv.includes('--clean');
    let cleanedSummary = null;
    if (doClean) {
      cleanedSummary = normalizeHygieneClean(cleanStaleResourcesSafe({ dryRun: false, killOrphanProcesses: true }));
    }
    const hygieneBeforeSmoke = normalizeHygieneScan(inspectStaleResourcesSafe());

    const chromeInfo = probeChromiumBinary();
    const chrome = chromeInfo.path;
    const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
    const potionPackDir = typeof Cyclade1OnnxEngine.resolveDefaultPotionPackDir === 'function'
      ? Cyclade1OnnxEngine.resolveDefaultPotionPackDir()
      : null;
    const reg = new WebMcpRegistry({ webmcpDir: path.join(defaultCycladeHomeDir(), 'webmcp') });
    const regStats = reg.reload();
    const overlayCount = fs.existsSync(reg.overlaysDir)
      ? fs.readdirSync(reg.overlaysDir).filter((f) => f.endsWith('.patch.json')).length
      : 0;

    if (!onnxPath || !chrome) {
      const out = {
        ok: false,
        platform: process.platform,
        arch: process.arch,
        chromium: chrome,
        browserBrand: chromeInfo.brand,
        browserLabel: chromeInfo.brandLabel,
        ...(chromeInfo.error ? { chromiumError: chromeInfo.error } : {}),
        onnxPath,
        potionPackDir,
        webmcp: { ...regStats, overlays: overlayCount },
        hygiene: hygieneBeforeSmoke,
        ...(cleanedSummary ? { cleaned: cleanedSummary } : {}),
      };
      if (jsonOut) console.log(JSON.stringify(out, null, 2));
      else {
        console.log(`Platform : ${process.platform}/${process.arch}`);
        console.log(`Chromium : ${chrome ? `${chrome} (${chromeInfo.brandLabel})` : chromeInfo.error ? `UNSUPPORTED/ERROR — ${chromeInfo.error}` : 'NOT FOUND (install Chrome/Chromium/Edge or set CYCLADE_CHROMIUM_PATH; Firefox/Safari are unsupported)'}`);
        console.log(`Cyclade-1: ${onnxPath || `NOT FOUND (run "${CLI_CMD} pull")`}`);
        console.log(`Potion101: ${potionPackDir || `NOT FOUND (run "${CLI_CMD} pull")`}`);
        console.log(`Hygiene  : ${hygieneBeforeSmoke.orphanPids.length} orphan Chrome PID(s), ${hygieneBeforeSmoke.staleDirs.length} stale temp dir(s) (${hygieneBeforeSmoke.totalMb.toFixed(2)} MB)`);
      }
      process.exit(1);
    }

    const onnxSha = await sha256File(onnxPath);
    const onnxBytes = fs.statSync(onnxPath).size;
    let manifestVerified = null;
    const bundledManifestPath = path.join(HERE, 'MODEL_MANIFEST.json');
    if (fs.existsSync(bundledManifestPath)) {
      try {
        const mRes = await verifyLocalModels(path.dirname(onnxPath), { manifest: bundledManifestPath });
        manifestVerified = Boolean(mRes.ok);
      } catch {
        manifestVerified = false;
      }
    }

    const { checkLocalPage } = await import('./setup.mjs');
    const trial = await checkLocalPage(onnxPath, potionPackDir || undefined);
    const { loadMs, potionLoaded } = trial;
    const report = {
      ...trial,
      ok: trial.ok && manifestVerified !== false,
      platform: process.platform,
      arch: process.arch,
      chromium: chrome,
      browserBrand: chromeInfo.brand,
      browserLabel: chromeInfo.brandLabel,
      onnxPath,
      onnxSizeMb: Number((onnxBytes / 1048576).toFixed(2)),
      onnxSha256: onnxSha,
      manifestVerified,
      potionPackDir,
      webmcpSites: regStats.loadedSites,
      webmcpTools: regStats.loadedTools,
      webmcpFlows: regStats.loadedFlows ?? 0,
      webmcpOverlays: overlayCount,
      hygiene: hygieneBeforeSmoke,
      ...(cleanedSummary ? { cleaned: cleanedSummary } : {}),
    };
    if (jsonOut) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const mTag = manifestVerified === true ? ', manifest OK' : manifestVerified === false ? ', manifest MISMATCH' : '';
      console.log(`Platform : ${process.platform}/${process.arch}`);
      console.log(`Chromium : ${chrome} (${chromeInfo.brandLabel})`);
      console.log(`Cyclade-1: ${onnxPath} (${report.onnxSizeMb.toFixed(2)} MB, sha256=${onnxSha.slice(0, 16)}...${mTag})`);
      console.log(`Loaded   : ${loadMs} ms (${report.intraOpNumThreads} CPU threads)`);
      console.log(`Potion101: ${potionLoaded ? `LOADED (${potionPackDir || 'default'})` : `FALLBACK-HASH (${potionPackDir || 'pack not found'})`}`);
      console.log(`WebMCP   : ${regStats.loadedSites} sites, ${regStats.loadedTools} tools, ${regStats.loadedFlows ?? 0} flows, ${overlayCount} overlay(s) (${reg.webmcpDir})`);
      if (cleanedSummary) {
        console.log(`Cleaned  : ${cleanedSummary.killedPids.length} orphan PID(s), ${cleanedSummary.removedDirs.length} stale dir(s) (${cleanedSummary.reclaimedMb.toFixed(2)} MB reclaimed)`);
      }
      console.log(`Hygiene  : ${hygieneBeforeSmoke.orphanPids.length} orphan Chrome PID(s), ${hygieneBeforeSmoke.staleDirs.length} stale temp dir(s) (${hygieneBeforeSmoke.totalMb.toFixed(2)} MB)`);
      if (hygieneBeforeSmoke.orphanPids.length > 0 || hygieneBeforeSmoke.staleDirs.length > 0) {
        console.log(`           Tip: run "${CLI_CMD} clean" (or "${CLI_CMD} doctor --clean") to reclaim ${hygieneBeforeSmoke.totalMb.toFixed(2)} MB.`);
      }
      const smokeTag = report.ok ? 'Smoke OK ' : 'Smoke FAIL';
      const { nodes, captureMs, inferMs, scene12, clicked } = report.smoke;
      console.log(`${smokeTag}: nodes=${nodes} | capture=${captureMs}ms | onnx=${inferMs.toFixed(2)}ms | scene=${scene12} | click=${clicked}`);
    }
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (jsonOut) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    else console.error('Doctor failed. ' + message);
    process.exitCode = 1;
  }
} else if (cmd === 'observe') {
  validateSubcommandFlags(
    subArgs,
    ['--allow-localhost', '--allow-private-network', '--ignore-https-errors', '--json', '--http-safe-methods'],
    ['--viewport', '--locale', '--timezone', '--allow-private-origins', '--focus', '--max-chars'],
    'observe',
  );
  const pos = extractPositionals(subArgs, ['--viewport', '--locale', '--timezone', '--allow-private-origins', '--focus', '--max-chars']);
  const url = pos[0];
  if (!url) {
    console.error(`Usage: ${CLI_CMD} observe <http(s)://...> [--allow-localhost] [--allow-private-network] [--allow-private-origins <csv>] [--ignore-https-errors] [--viewport WxH] [--locale <tag>] [--timezone <tz>] [--focus <subject>] [--max-chars <n>] [--json]`);
    process.exit(1);
  }
  if (!/^https?:\/\//i.test(url)) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
      console.error(`ERROR (observe): expected an http(s):// URL (got "${url}").`);
    } else {
      console.error(`ERROR (observe): missing protocol in "${url}" — did you mean "https://${url}"?`);
    }
    process.exit(1);
  }
  const focus = flag('--focus', null);
  const rawBudget = flag('--max-chars', null);
  const maxChars = rawBudget === null ? undefined : Number(rawBudget);
  if (focus !== null && (!focus.trim() || focus.length > 160)) {
    console.error('ERROR (observe): --focus requires 1–160 characters.');
    process.exit(1);
  }
  if (maxChars !== undefined && (!Number.isInteger(maxChars) || maxChars < 1200 || maxChars > 28000)) {
    console.error('ERROR (observe): --max-chars requires an integer from 1200 to 28000.');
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
  const locale = flag('--locale', '').trim() || undefined;
  const timezoneId = flag('--timezone', '').trim() || undefined;
  const allowLocalhost = argv.includes('--allow-localhost');
  const allowPrivateNetwork = argv.includes('--allow-private-network') || isTruthyEnv(process.env.CYCLADE_ALLOW_PRIVATE_NETWORK);
  const allowedPrivateOrigins = parsePrivateOriginsList(
    flag('--allow-private-origins', process.env.CYCLADE_ALLOWED_PRIVATE_ORIGINS || ''),
  );
  const ignoreHTTPSErrors = argv.includes('--ignore-https-errors') || isTruthyEnv(process.env.CYCLADE_IGNORE_HTTPS_ERRORS);
  try {
    await assertSafeNavigationUrlWithDns(url, '', allowLocalhost, {
      blockedLoopbackPorts: new Set([9222, 9229]),
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`ERROR (observe): ${msg}`);
    printSsrfAndTlsHints(msg, url, { allowLocalhost, allowPrivateNetwork, allowedPrivateOrigins, ignoreHTTPSErrors, actionLabel: 'observe' });
    process.exit(1);
  }
  let browser = null;
  try {
    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost,
      ...(argv.includes('--http-safe-methods') ? { httpPolicy: 'safe-methods' } : {}),
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
      ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
      ...(viewport ? { viewport } : {}),
      ...(locale ? { locale } : {}),
      ...(timezoneId ? { timezoneId } : {}),
    });
    if (argv.includes('--http-safe-methods') && !browser.httpPolicyStats) {
      throw new Error('The installed engine did not enable the HTTP policy.');
    }
    const pg = await browser.newPage({
      ...(viewport ? { width: viewport.width, height: viewport.height } : {}),
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
      ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
    });
    const res = await pg.goto(url, { focus: focus ?? undefined, maxChars });
    const policy = browser.httpPolicyStats;
    if (policy?.blocked) {
      console.error(`[HTTP_POLICY_BLOCKED] Blocked ${policy.blocked} HTTP request(s). The page may be incomplete.`);
      process.exitCode = 1;
    }
    if (jsonOut) {
      console.log(JSON.stringify({
        ...(policy ? { httpPolicy: policy } : {}),
        url: res.world.url,
        scene12: res.world.scene12,
        sceneConf: Number(res.world.sceneConf.toFixed(4)),
        ...(res.world.pageSignals ? { pageSignals: res.world.pageSignals } : {}),
        captureMs: res.world.captureMs,
        inferMs: Number(res.world.inferMs.toFixed(2)),
        view1d: {
          text: res.view1d.text,
          visibleNodes: res.view1d.visibleNodes,
          totalNodes: res.view1d.totalNodes,
          interactiveCount: res.view1d.interactiveCount,
          tokenEstimate: res.view1d.tokenEstimate,
          ...(res.view1d.antiBot ? { antiBot: res.view1d.antiBot } : {}),
        },
      }, null, 2));
    } else {
      console.log(res.view1d.text);
      const ab = res.world.pageSignals?.antiBot?.blocked ? ` | ANTI_BOT=${res.world.pageSignals.antiBot.kind}` : '';
      console.error(`\n[cyclade-1d] scene=${res.world.scene12}(${res.world.sceneConf.toFixed(2)}) | nodes=${res.view1d.visibleNodes}/${res.view1d.totalNodes} | interactive=${res.view1d.interactiveCount} | ~${res.view1d.tokenEstimate} tok | capture=${res.world.captureMs}ms | onnx=${res.world.inferMs.toFixed(1)}ms${ab}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`ERROR (observe): ${msg}`);
    if (/model|onnx/i.test(msg)) console.error(`Hint: run "${CLI_CMD} pull" then "${CLI_CMD} doctor".`);
    else if (/firefox|safari|unsupported browser/i.test(msg)) console.error('Hint: Cyclade requires a Chromium-based browser (Chrome, Chromium, Microsoft Edge, or Brave).');
    else if (/chrome|chromium|edge/i.test(msg)) console.error('Hint: install Chrome/Chromium/Edge or set CYCLADE_CHROMIUM_PATH.');
    else printSsrfAndTlsHints(msg, url, { allowLocalhost, allowPrivateNetwork, allowedPrivateOrigins, ignoreHTTPSErrors, actionLabel: 'observe' });
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
} else if (cmd === 'peek') {
  validateSubcommandFlags(
    subArgs,
    ['--allow-localhost', '--allow-private-network', '--ignore-https-errors'],
    ['--profile', '--timeout', '--allow-private-origins'],
    'peek',
  );
  const pos = extractPositionals(subArgs, ['--profile', '--timeout', '--allow-private-origins']);
  const url = pos[0];
  if (!url) {
    console.error(`Usage: ${CLI_CMD} peek <http(s)://...> [--profile <dir>] [--allow-localhost] [--allow-private-network] [--allow-private-origins <csv>] [--ignore-https-errors] [--timeout <sec>]`);
    process.exit(1);
  }
  if (!/^https?:\/\//i.test(url)) {
    console.error(`ERROR (peek): expected an http(s):// URL (got "${url}").`);
    process.exit(1);
  }
  const profileDir = flag('--profile', '').trim();
  const timeoutSec = parseBoundedNumberFlag('--timeout', 5, 600, 'peek') ?? 180;
  const allowLocalhost = argv.includes('--allow-localhost');
  const allowPrivateNetwork = argv.includes('--allow-private-network') || isTruthyEnv(process.env.CYCLADE_ALLOW_PRIVATE_NETWORK);
  const allowedPrivateOrigins = parsePrivateOriginsList(
    flag('--allow-private-origins', process.env.CYCLADE_ALLOWED_PRIVATE_ORIGINS || ''),
  );
  const ignoreHTTPSErrors = argv.includes('--ignore-https-errors') || isTruthyEnv(process.env.CYCLADE_IGNORE_HTTPS_ERRORS);
  const abortCtrl = new AbortController();
  let browser = null;
  const onSig = (code) => {
    try { abortCtrl.abort(); } catch {}
    killAllPeekSessionsSync();
    Promise.race([
      browser ? browser.close().catch(() => {}) : Promise.resolve(),
      new Promise((r) => setTimeout(r, 2_000).unref?.()),
    ]).finally(() => {
      try { cdpCorePkg.cleanupAllHeadlessSync?.(); } catch {}
      process.exit(code);
    });
  };
  process.on('SIGINT', () => onSig(130));
  process.on('SIGTERM', () => onSig(143));
  if (process.platform !== 'win32') {
    process.on('SIGHUP', () => onSig(129));
  } else {
    try { process.on('SIGBREAK', () => onSig(130)); } catch {}
  }

  try {
    await assertSafeNavigationUrlWithDns(url, '', allowLocalhost, {
      blockedLoopbackPorts: new Set([9222, 9229]),
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
    });
    const chromeBinary = findChromiumBinary();
    if (profileDir) {
      const absProfile = path.resolve(profileDir);
      fs.mkdirSync(absProfile, { recursive: true, mode: 0o700 });
      console.error(`Opening native Peek window (${url}) with persistent profile ${absProfile}...`);
      const res = await openNativeLoginWindow({
        chromeBinary,
        userDataDir: absProfile,
        url,
        timeoutMs: timeoutSec * 1000,
        signal: abortCtrl.signal,
        ignoreHTTPSErrors,
      });
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
    }
    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost,
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
      ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
    });
    const pg = await browser.newPage({
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
      ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
    });
    await pg.goto(url);
    console.error(`Opening Cyclade Peek session on ${url} (close window or click "Done" to exit)...`);
    const res = await openPeekSession(pg.cdp, {
      mode: 'screencast',
      reason: `Cyclade Peek: ${url}`,
      chromeBinary,
      waitForDone: true,
      timeoutMs: timeoutSec * 1000,
      signal: abortCtrl.signal,
    });
    console.log(JSON.stringify({ ok: true, status: res.status, url: pg.world?.url || url }, null, 2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`ERROR (peek): ${msg}`);
    printSsrfAndTlsHints(msg, url, { allowLocalhost, allowPrivateNetwork, allowedPrivateOrigins, ignoreHTTPSErrors, actionLabel: 'peek' });
    process.exitCode = 1;
  } finally {
    killAllPeekSessionsSync();
    if (browser) await browser.close().catch(() => {});
  }
} else if (cmd === 'skills') {
  const allSkillValueFlags = ['--trusted-webmcp-keys', '--key', '--publisher', '--key-id', '--out', '--name'];
  const positional = extractPositionals(subArgs, allSkillValueFlags);
  const sub = positional[0] || 'list';
  const SKILLS_FLAG_SCHEMA = {
    list: { bool: ['--allow-unsigned', '--json'], val: ['--trusted-webmcp-keys'] },
    inspect: { bool: ['--allow-unsigned', '--json'], val: ['--trusted-webmcp-keys'] },
    validate: { bool: ['--allow-unsigned', '--json'], val: ['--trusted-webmcp-keys'] },
    seal: { bool: ['--json'], val: [] },
    keygen: { bool: ['--force', '--json'], val: ['--out', '--name'] },
    sign: { bool: ['--json'], val: ['--key', '--publisher', '--key-id'] },
  };
  const flagSpec = SKILLS_FLAG_SCHEMA[sub];
  if (flagSpec) {
    validateSubcommandFlags(subArgs, flagSpec.bool, flagSpec.val, `skills ${sub}`);
  } else {
    const validSubs = Object.keys(SKILLS_FLAG_SCHEMA);
    let bestSub = '';
    let bestDist = 4;
    for (const c of validSubs) {
      const d = levenshtein(sub, c);
      if (d < bestDist) { bestDist = d; bestSub = c; }
    }
    const hint = bestSub ? ` Did you mean "${bestSub}"?` : '';
    console.error(`ERROR (skills): unknown subcommand "${sub}".${hint} Expected "list", "inspect", "validate", "seal", "keygen", or "sign".`);
    process.exit(1);
  }
  const keysSpec = flag('--trusted-webmcp-keys', process.env.CYCLADE_TRUSTED_WEBMCP_KEYS || '');
  const trustedPublicKeys = ['list', 'inspect', 'validate'].includes(sub)
    ? loadTrustedPublicKeysFromSpec(keysSpec, `skills ${sub}`)
    : undefined;

  if (sub === 'validate') {
    const targetFile = positional[1];
    if (!targetFile) {
      console.error(`Usage: ${CLI_CMD} skills validate <file.webmcp|file.patch.json> [--allow-unsigned] [--trusted-webmcp-keys <cyclade-ed25519.pub|dir>]`);
      process.exit(1);
    }
    if (!fs.existsSync(targetFile)) {
      console.error(`ERROR (skills validate): file not found: "${targetFile}"`);
      process.exit(1);
    }
    let doc;
    try {
      doc = JSON.parse(readUtf8StripBom(targetFile));
    } catch (err) {
      console.error(`ERROR (skills validate): invalid JSON in "${targetFile}" — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }

    // Support validating `.patch.json` Vitesse 3 overlays as well as `.webmcp` site/flow documents!
    const isPatchOverlayCandidate =
      targetFile.endsWith('.patch.json') ||
      (doc && typeof doc === 'object' && !Array.isArray(doc) && !doc.kind && ('targetId' in doc || 'anchorPatches' in doc));
    if (isPatchOverlayCandidate) {
      const ovCheck = typeof validateWebMcpPatchOverlay === 'function'
        ? validateWebMcpPatchOverlay(doc)
        : { valid: true, errors: [] };
      const errors = [...(ovCheck.errors || [])];
      const warnings = [];
      let signatureStatus = 'unsigned';
      if (doc && typeof doc === 'object' && !Array.isArray(doc) && doc.signature !== undefined) {
        const sigShape = validateSignatureStructure(doc.signature);
        if (!sigShape.ok) {
          if (!errors.some((e) => /signature/i.test(e))) {
            errors.push(`Malformed overlay signature: ${sigShape.reason}`);
          }
          signatureStatus = 'invalid';
        } else if (trustedPublicKeys && trustedPublicKeys.length > 0) {
          const okSig = typeof verifyWebMcpPatchOverlay === 'function'
            && trustedPublicKeys.some((pk) => verifyWebMcpPatchOverlay(doc, pk).valid);
          if (!okSig) {
            errors.push('Untrusted or invalid Ed25519 overlay signature');
            signatureStatus = 'invalid';
          } else {
            signatureStatus = 'verified';
          }
        } else {
          signatureStatus = 'unverified_no_trusted_key';
          warnings.push('Ed25519 signature present on overlay but not verified (pass --trusted-webmcp-keys <cyclade-ed25519.pub>).');
        }
      } else if (trustedPublicKeys && trustedPublicKeys.length > 0) {
        errors.push('Missing Ed25519 signature required by --trusted-webmcp-keys');
        signatureStatus = 'invalid';
      }
      const res = {
        valid: errors.length === 0,
        kind: 'patch_overlay',
        targetId: doc && typeof doc === 'object' && !Array.isArray(doc) && typeof doc.targetId === 'string' ? doc.targetId : null,
        targetIntegrity: doc && typeof doc === 'object' && !Array.isArray(doc) && typeof doc.targetIntegrity === 'string' ? doc.targetIntegrity : null,
        signatureStatus,
        errors,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.valid ? 0 : 1);
    }

    const v = validateWebMcpDocument(doc, {
      requireIntegrity: !argv.includes('--allow-unsigned'),
      ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
    });
    const errors = cliFriendlyErrors(v.errors);
    const warnings = [];
    const integrityStatus = doc?.integrity
      ? (doc.integrity === computeWebMcpIntegrity(doc) ? 'verified' : 'mismatch')
      : 'missing';
    let signatureStatus = 'unsigned';
    let publisher;
    if (doc?.signature !== undefined) {
      const sigShape = validateSignatureStructure(doc.signature);
      if (!sigShape.ok) {
        if (!errors.some((e) => /signature/i.test(e))) {
          errors.push(`Malformed Ed25519 signature: ${sigShape.reason}`);
        }
        signatureStatus = 'invalid';
      } else if (trustedPublicKeys && trustedPublicKeys.length > 0) {
        const matched = typeof verifyWebMcpSignature === 'function'
          ? trustedPublicKeys.map((pk) => verifyWebMcpSignature(doc, pk)).find((r) => r.valid)
          : null;
        if (matched) {
          signatureStatus = 'verified';
          publisher = matched.publisher || doc.signature.publisher;
        } else {
          signatureStatus = 'invalid';
        }
      } else {
        signatureStatus = 'unverified_no_trusted_key';
        publisher = doc.signature.publisher;
        warnings.push('Ed25519 signature is present but NOT cryptographically verified — pass --trusted-webmcp-keys <cyclade-ed25519.pub> to verify.');
      }
    } else if (trustedPublicKeys && trustedPublicKeys.length > 0) {
      signatureStatus = 'invalid';
    }

    const out = {
      valid: errors.length === 0,
      errors,
      integrityStatus,
      signatureStatus,
      ...(publisher ? { publisher } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.valid ? 0 : 1);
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
      doc = JSON.parse(readUtf8StripBom(targetFile));
    } catch (err) {
      console.error(`ERROR (skills seal): invalid JSON in "${targetFile}" — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    const pre = validateWebMcpDocument({ ...doc, integrity: undefined }, { requireIntegrity: false });
    if (!pre.valid) {
      console.error(`ERROR (skills seal): cannot seal invalid .webmcp document — ${pre.errors.join('; ')}`);
      process.exit(1);
    }
    const newIntegrity = computeWebMcpIntegrity(doc);
    const hadSig = Boolean(doc.signature);
    const sealed = { ...doc, integrity: newIntegrity };
    if (hadSig && doc.integrity !== newIntegrity) {
      delete sealed.signature;
      console.error(`WARN (skills seal): content changed so stale Ed25519 signature was stripped — re-sign with "${CLI_CMD} skills sign ${targetFile} --key <cyclade-ed25519.key>".`);
    }
    fs.writeFileSync(targetFile, JSON.stringify(sealed, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
    console.log(JSON.stringify({ ok: true, file: path.resolve(targetFile), integrity: sealed.integrity }, null, 2));
    process.exit(0);
  } else if (sub === 'keygen') {
    if (typeof generateWebMcpKeyPair !== 'function') {
      console.error('ERROR (skills keygen): @cyclade/engine does not export generateWebMcpKeyPair().');
      process.exit(1);
    }
    const outDir = path.resolve(flag('--out', path.join(defaultCycladeHomeDir(), 'keys')));
    const prefix = flag('--name', 'cyclade-ed25519').replace(/[^a-zA-Z0-9._-]/g, '_') || 'cyclade-ed25519';
    const force = argv.includes('--force');
    const privPath = path.join(outDir, `${prefix}.key`);
    const pubPath = path.join(outDir, `${prefix}.pub`);
    if (!force && (fs.existsSync(privPath) || fs.existsSync(pubPath))) {
      console.error(`ERROR (skills keygen): key files already exist in ${outDir} (pass --force to overwrite or --name <prefix>).`);
      process.exit(1);
    }
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const { publicKeyPem, privateKeyPem } = generateWebMcpKeyPair();
    fs.writeFileSync(privPath, privateKeyPem, { encoding: 'utf8', mode: 0o600 });
    safeChmodSync(privPath, 0o600);
    fs.writeFileSync(pubPath, publicKeyPem, { encoding: 'utf8', mode: 0o644 });
    safeChmodSync(pubPath, 0o644);
    const out = {
      ok: true,
      algorithm: 'Ed25519',
      privateKeyPath: privPath,
      publicKeyPath: pubPath,
      nextStep: `Sign a skill: ${CLI_CMD} skills sign <file.webmcp> --key ${privPath} --publisher <name>`,
    };
    console.log(JSON.stringify(out, null, 2));
    process.exit(0);
  } else if (sub === 'sign') {
    const targetFile = positional[1];
    const keyPath = flag('--key', '').trim();
    if (!targetFile || !keyPath) {
      console.error(`Usage: ${CLI_CMD} skills sign <file.webmcp|file.patch.json> --key <cyclade-ed25519.key> [--publisher <name>] [--key-id <id>]`);
      process.exit(1);
    }
    if (!fs.existsSync(targetFile)) {
      console.error(`ERROR (skills sign): file not found: "${targetFile}"`);
      process.exit(1);
    }
    if (!fs.existsSync(keyPath)) {
      console.error(`ERROR (skills sign): private key file not found: "${keyPath}"`);
      process.exit(1);
    }
    const privateKeyPem = readUtf8StripBom(keyPath);
    const publisher = flag('--publisher', '').trim() || undefined;
    const keyId = flag('--key-id', '').trim() || undefined;
    const meta = { ...(publisher ? { publisher } : {}), ...(keyId ? { keyId } : {}) };
    let doc;
    try {
      doc = JSON.parse(readUtf8StripBom(targetFile));
    } catch (err) {
      console.error(`ERROR (skills sign): invalid JSON in "${targetFile}" — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    const isPatchOverlayCandidate =
      targetFile.endsWith('.patch.json') ||
      (doc && typeof doc === 'object' && !Array.isArray(doc) && !doc.kind && ('targetId' in doc || 'anchorPatches' in doc));
    if (isPatchOverlayCandidate) {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        console.error('ERROR (skills sign): cannot sign invalid .patch.json overlay — expected a JSON object.');
        process.exit(1);
      }
      const { signature: _oldOvSig, ...unsignedOv } = doc;
      if (typeof validateWebMcpPatchOverlay === 'function') {
        const preOv = validateWebMcpPatchOverlay(unsignedOv);
        if (!preOv.valid) {
          console.error(`ERROR (skills sign): cannot sign invalid .patch.json overlay — ${preOv.errors.join('; ')}`);
          process.exit(1);
        }
      }
      let signedOv;
      try {
        signedOv = signWebMcpPatchOverlay(unsignedOv, privateKeyPem, meta);
      } catch (err) {
        console.error(`ERROR (skills sign): failed to sign .patch.json overlay — ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
      fs.writeFileSync(targetFile, JSON.stringify(signedOv, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
      console.log(JSON.stringify({
        ok: true,
        kind: 'patch_overlay',
        file: path.resolve(targetFile),
        targetId: signedOv.targetId,
        targetIntegrity: signedOv.targetIntegrity || null,
        signature: { alg: signedOv.signature.alg, publisher: signedOv.signature.publisher, keyId: signedOv.signature.keyId, signedAt: signedOv.signature.signedAt },
      }, null, 2));
      process.exit(0);
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      console.error('ERROR (skills sign): cannot sign invalid .webmcp document — expected a JSON object.');
      process.exit(1);
    }
    const { integrity: _oldIntegrity, signature: _oldSignature, ...unsignedDoc } = doc;
    const pre = validateWebMcpDocument(unsignedDoc, { requireIntegrity: false });
    if (!pre.valid) {
      console.error(`ERROR (skills sign): cannot sign invalid .webmcp document — ${pre.errors.join('; ')}`);
      process.exit(1);
    }
    let signed;
    try {
      signed = signWebMcpDocument(unsignedDoc, privateKeyPem, meta);
    } catch (err) {
      console.error(`ERROR (skills sign): failed to sign .webmcp document — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    fs.writeFileSync(targetFile, JSON.stringify(signed, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
    console.log(JSON.stringify({
      ok: true,
      kind: signed.kind,
      id: signed.id,
      file: path.resolve(targetFile),
      integrity: signed.integrity,
      signature: { alg: signed.signature.alg, publisher: signed.signature.publisher, keyId: signed.signature.keyId, signedAt: signed.signature.signedAt },
    }, null, 2));
    process.exit(0);
  } else if (sub === 'inspect') {
    const target = positional[1];
    if (!target) {
      console.error(`Usage: ${CLI_CMD} skills inspect <file.webmcp|siteId/tool|flowId> [--allow-unsigned] [--trusted-webmcp-keys <cyclade-ed25519.pub>]`);
      process.exit(1);
    }
    const reg = new WebMcpRegistry({
      webmcpDir: path.join(defaultCycladeHomeDir(), 'webmcp'),
      allowUnsigned: argv.includes('--allow-unsigned'),
      ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
    });
    reg.reload();
    let doc = null;
    let selectedToolName = null;
    let loadedFromFile = false;
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      loadedFromFile = true;
      try {
        doc = JSON.parse(readUtf8StripBom(target));
      } catch (err) {
        console.error(`ERROR (skills inspect): invalid JSON in "${target}" — ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    } else {
      const ft = reg.findTool(target);
      if (ft) {
        doc = ft.doc;
        selectedToolName = ft.tool.name;
      } else {
        doc = reg.getSite(target) || (typeof reg.getFlow === 'function' ? reg.getFlow(target) : null);
      }
    }
    if (!loadedFromFile && !doc) {
      console.error(`ERROR (skills inspect): "${target}" not found as file or registered skill/flow. Run "${CLI_CMD} skills list".`);
      process.exit(1);
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || (doc.kind !== 'site' && doc.kind !== 'flow')) {
      if (doc && typeof doc === 'object' && !Array.isArray(doc) && !doc.kind && (target.endsWith('.patch.json') || 'targetId' in doc || 'anchorPatches' in doc)) {
        console.error(`ERROR (skills inspect): "${target}" is a .patch.json overlay, not a .webmcp site/flow document. Run "${CLI_CMD} skills validate ${target}" instead.`);
      } else {
        console.error(`ERROR (skills inspect): "${target}" is not a valid .webmcp site or flow document (expected JSON object with kind "site" or "flow").`);
      }
      process.exit(1);
    }
    const patch = doc.kind === 'site' ? reg.getPatch(doc.id) : null;
    const integrityOk = Boolean(doc.integrity && doc.integrity === computeWebMcpIntegrity(doc));
    const sigStatus = doc.signature?.sig
      ? (trustedPublicKeys?.length && typeof verifyWebMcpSignature === 'function'
          ? (trustedPublicKeys.some((pk) => verifyWebMcpSignature(doc, pk).valid) ? 'verified' : 'invalid')
          : 'unverified_no_trusted_key')
      : 'unsigned';
    const patchSigStatus = patch
      ? (patch.signature?.sig
          ? (trustedPublicKeys?.length && typeof verifyWebMcpPatchOverlay === 'function'
              ? (trustedPublicKeys.some((pk) => verifyWebMcpPatchOverlay(patch, pk).valid) ? 'verified' : 'invalid')
              : 'unverified_no_trusted_key')
          : 'unsigned')
      : undefined;
    const summary = doc.kind === 'site'
      ? {
          kind: 'site',
          id: doc.id,
          version: doc.version,
          title: doc.title,
          origins: doc.origins,
          integrityStatus: doc.integrity ? (integrityOk ? 'verified' : 'mismatch') : 'missing',
          signatureStatus: sigStatus,
          ...(doc.signature?.publisher ? { publisher: doc.signature.publisher } : {}),
          hasPatchOverlay: Boolean(patch),
          ...(patch ? { patchKeys: Object.keys(patch.anchorPatches || {}), patchSigned: Boolean(patch.signature?.sig), patchSignatureStatus: patchSigStatus } : {}),
          tools: (doc.tools || [])
            .filter((t) => !selectedToolName || t.name === selectedToolName)
            .map((t) => ({
              ref: `${doc.id}/${t.name}`,
              name: t.name,
              description: t.description,
              entry: t.entry,
              inputSchema: t.inputSchema,
              annotations: t.annotations,
              stepsPreview: summarizeStepsCompact(t.steps),
            })),
        }
      : {
          kind: 'flow',
          id: doc.id,
          name: doc.name,
          version: doc.version,
          description: doc.description,
          integrityStatus: doc.integrity ? (integrityOk ? 'verified' : 'mismatch') : 'missing',
          signatureStatus: sigStatus,
          inputSchema: doc.inputSchema,
          uses: doc.uses || null,
          bundledSites: doc.bundledSites ? Object.keys(doc.bundledSites) : [],
          permissions: doc.permissions || null,
          stepsCount: Array.isArray(doc.steps) ? doc.steps.length : 0,
          outputs: doc.outputs || null,
        };
    console.log(JSON.stringify(summary, null, 2));
    process.exit(0);
  } else if (sub === 'list') {
    const reg = new WebMcpRegistry({
      webmcpDir: path.join(defaultCycladeHomeDir(), 'webmcp'),
      allowUnsigned: argv.includes('--allow-unsigned'),
      ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
    });
    const stats = reg.reload();
    const tools = reg.listTools({ limit: 50 }).map((t) => {
      const patch = reg.getPatch(t.siteId);
      const signatureStatus = t.doc.signature?.sig
        ? (trustedPublicKeys?.length ? 'verified' : 'unverified_no_trusted_key')
        : 'unsigned';
      return {
        kind: 'site',
        ref: t.ref,
        invokeVia: 'webmcp_run',
        version: t.doc.version,
        origins: t.origins,
        signed: Boolean(t.doc.signature?.sig),
        signatureStatus,
        ...(t.doc.signature?.publisher ? { publisher: t.doc.signature.publisher } : {}),
        hasPatch: Boolean(patch && Object.keys(patch.anchorPatches || {}).length > 0),
        stepsCount: Array.isArray(t.tool.steps) ? t.tool.steps.length : 0,
        description: t.tool.description,
      };
    });
    const flows = (typeof reg.listFlows === 'function' ? reg.listFlows({ limit: 50 }) : []).map((f) => ({
      kind: 'flow',
      ref: f.id,
      invokeVia: 'webmcp_run',
      name: f.name,
      version: f.doc.version,
      signed: Boolean(f.doc.signature?.sig),
      signatureStatus: f.doc.signature?.sig
        ? (trustedPublicKeys?.length ? 'verified' : 'unverified_no_trusted_key')
        : 'unsigned',
      ...(f.doc.signature?.publisher ? { publisher: f.doc.signature.publisher } : {}),
      description: f.description,
    }));
    if (stats.errors.length > 0 && !jsonOut) {
      for (const e of stats.errors) {
        console.error(`[WARN] skipped ${path.basename(e.file)}: ${e.errors.join('; ')}`);
      }
    }
    console.log(JSON.stringify([...tools, ...flows], null, 2));
  } else {
    console.error(`ERROR (skills): unknown subcommand "${sub}". Expected "list", "inspect", "validate", "seal", "keygen", or "sign".`);
    process.exit(1);
  }
} else if (cmd === 'run') {
  validateSubcommandFlags(
    subArgs,
    ['--allow-commit', '--confirm-commit', '--allow-localhost', '--allow-private-network', '--ignore-https-errors', '--allow-unsigned', '--http-safe-methods'],
    ['--tool', '--input', '--trusted-webmcp-keys', '--min-score', '--min-margin', '--allow-private-origins'],
    'run',
  );
  const pos = extractPositionals(subArgs, ['--tool', '--input', '--trusted-webmcp-keys', '--min-score', '--min-margin', '--allow-private-origins']);
  const target = pos[0];
  if (!target) {
    console.error(`Usage: ${CLI_CMD} run <file.webmcp|siteId/tool|flowId> [--tool <name>] [--input '{...}'] [--min-score <0.55..0.95>] [--min-margin <0.04..0.40>] [--allow-commit] [--allow-localhost] [--allow-private-network] [--allow-private-origins <csv>] [--ignore-https-errors] [--allow-unsigned] [--trusted-webmcp-keys <cyclade-ed25519.pub>]`);
    process.exit(1);
  }
  const allowUnsigned = argv.includes('--allow-unsigned');
  const keysPath = flag('--trusted-webmcp-keys', process.env.CYCLADE_TRUSTED_WEBMCP_KEYS || '');
  const trustedPublicKeys = loadTrustedPublicKeysFromSpec(keysPath, 'run');
  const minScore = parseBoundedNumberFlag('--min-score', 0.55, 0.95, 'run');
  const minMargin = parseBoundedNumberFlag('--min-margin', 0.04, 0.40, 'run');

  const reg = new WebMcpRegistry({ allowUnsigned, ...(trustedPublicKeys ? { trustedPublicKeys } : {}) });
  reg.reload();

  let doc = null;
  let resolvedToolName = '';
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    try {
      doc = JSON.parse(readUtf8StripBom(target));
    } catch (err) {
      console.error(`ERROR (run): invalid JSON in "${target}" — ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  } else {
    const registeredTool = reg.findTool(target);
    if (registeredTool) {
      doc = registeredTool.doc;
      resolvedToolName = registeredTool.tool.name;
    } else {
      doc = reg.getSite(target) || (typeof reg.getFlow === 'function' ? reg.getFlow(target) : null);
    }
  }

  if (!doc) {
    console.error(`ERROR (run): file or registered skill "${target}" not found. Pass a .webmcp file path or run "${CLI_CMD} skills list" to see registered skill refs.`);
    process.exit(1);
  }

  const validation = validateWebMcpDocument(doc, {
    requireIntegrity: !allowUnsigned,
    ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
  });
  if (!validation.valid) {
    console.error(`ERROR (run): invalid .webmcp document — ${cliFriendlyErrors(validation.errors).join('; ')}`);
    process.exit(1);
  }
  let input;
  try {
    input = JSON.parse(flag('--input', '{}'));
  } catch (err) {
    console.error(`ERROR (run): invalid --input JSON — ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const requestedConfirmCommit = argv.includes('--allow-commit') || argv.includes('--confirm-commit');
  const confirmCommit = (doc.kind === 'flow' && doc.permissions?.allowCommit === false)
    ? false
    : requestedConfirmCommit;
  const allowLocalhost = argv.includes('--allow-localhost');
  const allowPrivateNetwork = argv.includes('--allow-private-network') || isTruthyEnv(process.env.CYCLADE_ALLOW_PRIVATE_NETWORK);
  const allowedPrivateOrigins = parsePrivateOriginsList(
    flag('--allow-private-origins', process.env.CYCLADE_ALLOWED_PRIVATE_ORIGINS || ''),
  );
  const ignoreHTTPSErrors = argv.includes('--ignore-https-errors') || isTruthyEnv(process.env.CYCLADE_IGNORE_HTTPS_ERRORS);
  const netOpts = {
    allowLocalhost,
    ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
    ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
    ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
  };
  const filterHttp = argv.includes('--http-safe-methods');
  const browser = await CycladeBrowser.launch({
    headless: true, confirmCommit, ...netOpts,
    ...(filterHttp ? { httpPolicy: 'safe-methods' } : {}),
  });
  try {
    if (filterHttp && !browser.httpPolicyStats) {
      throw new Error('The installed engine did not enable the HTTP policy.');
    }
    const createPage = () => browser.newPage({
      confirmCommit, ...netOpts,
      ...(filterHttp ? { onBeforeAction: () => browser.httpPolicyStats?.blocked === 0 } : {}),
    });
    const pg = await createPage();
    let res;
    if (doc.kind === 'flow') {
      res = await executeWebMcpFlow(doc, input, {
        registry: reg,
        confirmCommit,
        verifyIntegrity: !allowUnsigned,
        ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
        createPage,
        replayCtx: {
          page: pg,
          allowLocalhost,
          ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
          ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
          confirmCommit,
          verifyIntegrity: !allowUnsigned,
          ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
          ...(minScore !== undefined ? { minScore } : {}),
          ...(minMargin !== undefined ? { minMargin } : {}),
        },
      });
    } else {
      const toolName = flag('--tool', resolvedToolName || doc.tools?.[0]?.name || '');
      const rawOverlay = reg.getPatch(doc.id);
      const matchingOverlay =
        rawOverlay && rawOverlay.targetId === doc.id && Boolean(doc.integrity && rawOverlay.targetIntegrity === doc.integrity)
          ? rawOverlay
          : undefined;
      let staleOverlayWarning;
      if (rawOverlay && !matchingOverlay) {
        staleOverlayWarning = `Skipped stale patch overlay for "${doc.id}" (overlay targetIntegrity=${rawOverlay.targetIntegrity || 'none'} !== document integrity=${doc.integrity || 'none'}).`;
        console.error(`[cyclade run] WARN: ${staleOverlayWarning}`);
      }
      res = await executeWebMcpTool(doc, toolName, input, {
        page: pg,
        allowLocalhost,
        ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
        ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
        confirmCommit,
        verifyIntegrity: !allowUnsigned,
        ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
        ...(minScore !== undefined ? { minScore } : {}),
        ...(minMargin !== undefined ? { minMargin } : {}),
        ...(matchingOverlay ? { patchOverlay: matchingOverlay } : {}),
      });
      if (staleOverlayWarning) {
        res = {
          ...res,
          warnings: [...(Array.isArray(res.warnings) ? res.warnings : []), staleOverlayWarning],
        };
      }
    }
    if (browser.httpPolicyStats?.blocked) {
      res = { ok: false, status: 'http_policy_blocked', httpPolicy: browser.httpPolicyStats,
        error: '[HTTP_POLICY_BLOCKED] A request was blocked. Some effects may already have occurred. Verify state before retrying.' };
    }
    console.log(JSON.stringify(redactResultUrls(res), null, 2));
    if (!res.ok) {
      if (res.status === 'needs_heal') {
        const pk = res.healRequest?.patchKey || '';
        const top = res.healRequest?.topCandidates?.[0];
        const cause = res.healRequest?.cause;
        if (cause === 'row_missing' || cause === 'row_ambiguous') {
          console.error(`[cyclade run] needs_heal${pk ? ` (${pk})` : ''} (${cause}) — check the input and visible rows; require one exact row reference (do not lower thresholds or patch another row).`);
        } else {
          console.error(`[cyclade run] needs_heal${pk ? ` (${pk})` : ''}${top ? ` — top candidate ${top.handle} "${top.text || top.label}" score=${top.score}` : ''}. Heal via MCP webmcp_heal, saveAnchorPatch, or retry with --min-score.`);
        }
      } else if (res.status === 'commit_gate_blocked' || res.status === 'commit_gate') {
        if (doc.kind === 'flow' && doc.permissions?.allowCommit === false) {
          console.error('[cyclade run] Blocked by flow policy (permissions.allowCommit === false forbids irreversible actions even with --allow-commit).');
        } else {
          console.error('[cyclade run] Blocked by Hardware Commit Gate — pass --allow-commit explicitly if you intend to authorize irreversible actions.');
        }
      } else if (res.error) {
        printSsrfAndTlsHints(res.error, res.url || '', { allowLocalhost, allowPrivateNetwork, allowedPrivateOrigins, ignoreHTTPSErrors, actionLabel: 'run' });
      }
    } else if (Array.isArray(res.warnings) && res.warnings.length > 0) {
      console.error(`[cyclade run] WARNINGS: ${res.warnings.join(' | ')}`);
    }
    process.exitCode = res.ok ? 0 : 1;
  } finally {
    await browser.close().catch(() => {});
  }
} else {
  const knownCmds = ['agent-skill', 'init', 'pull', 'doctor', 'clean', 'observe', 'peek', 'skills', 'run', 'mcp', 'serve', 'help', '--version'];
  let best = '';
  let bestDist = 4;
  for (const c of knownCmds) {
    const d = levenshtein(cmd, c);
    if (d < bestDist) { bestDist = d; best = c; }
  }
  const hint = best ? ` Did you mean "${best}"?` : '';
  console.error(`Unknown command: "${cmd}".${hint} Run "${CLI_CMD} help".`);
  process.exit(1);
}
