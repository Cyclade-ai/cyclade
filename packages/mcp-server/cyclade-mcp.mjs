#!/usr/bin/env node
/**
 * CYCLADE BROWSER — Thin Stdio Adapter (JSON-RPC 2.0 · MCP 2024-11-05).
 *
 * Exposes pure Cyclade Browser primitives powered by `Retina` + `Cyclade-1` + `Cyclade-1D` + `.webmcp`.
 *
 * SECURITY INVARIANTS:
 *   1. `confirm_commit` is NEVER exposed in any LLM-facing tool schema and any LLM-supplied
 *      `confirm_commit` field is strictly ignored. Irreversible actions (`COMMIT_ACTION`/`COMMIT_CTA`)
 *      can ONLY be authorized out-of-band by the host (`--allow-commit`, `--commit-gate-ui` Peek
 *      window outside site DOM, or programmatic host `onCommitGate`).
 *   2. `followNewTabIfOpened()` strictly enforces `assertSafeNavigationUrl()` with full page
 *      navigation security policy (`blockedLoopbackPorts`, `allowedLoopbackOrigins`) in both remote
 *      CDP and launched Chromium modes (preventing `target="_blank"` SSRF escapes).
 *   3. `webmcp_compile` NEVER overwrites signed `.webmcp` documents, NEVER adds foreign origins to
 *      an existing site, and refuses overwriting existing site files unless host `--allow-webmcp-write`
 *      is explicitly enabled. `webmcp_run` verifies SHA-256 `integrity` (and pinned Ed25519 keys)
 *      before replay.
 *   4. `webmcp_heal` NEVER modifies `.webmcp` files (writes only local `.patch.json` overlays bound
 *      to `targetIntegrity`), refuses unsigned local overlays under `--trusted-webmcp-keys`, and
 *      refuses re-anchoring a non-commit step onto a Commit-Gate target (anti-IPI anchor hijacking).
 *   5. Outer MCP timeouts & disconnect/signal shutdowns immediately abort pending tool/Peek calls
 *      and tear down Chromium + temp profiles cleanly (zero orphan Chrome PIDs).
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { openPeekSession, killAllPeekSessionsSync } from './peek-window.mjs';

const require = createRequire(import.meta.url);
const enginePkg = require('@cyclade/engine');
const {
  CycladeBrowser,
  CommitGateError,
  AmbiguousTargetError,
  TargetNotFoundError,
  SsrfBlockedError,
  CausalTraceBuffer,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  WebMcpRegistry,
  executeWebMcpTool,
  executeWebMcpFlow,
  validateWebMcpDocument,
  assertSafeNavigationUrl,
  assertSafeNavigationUrlWithDns,
  redactTaintedText,
  buildSemanticAnchorFromNode,
  evaluateEffectiveCommitGuard,
  isLikelyCommitLabel,
  detectLiteralSecret,
  CYCLADE1_ROLE40_NAMES,
} = enginePkg;
const cdpCorePkg = require('@cyclade/cdp-core');
const { findChromiumBinary } = cdpCorePkg;

const SAFE_SITE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SAFE_PATCH_KEY_RE = /^[a-z0-9_]{1,48}:[a-zA-Z0-9_.-]{1,64}(?::\d{1,3})?$/;
const VALID_EXTRACT_REGIONS = new Set([
  'MAIN',
  'MAIN_CONTENT',
  'MAIN_STAGE',
  'TOP_BAR',
  'LEFT_RAIL',
  'RIGHT_RAIL',
  'BOTTOM_BAR',
  'OVERLAY',
  'POPOVER',
  'PANEL',
]);
const VALID_EXTRACT_FILTER_KEYS = new Set([
  'role40',
  'roleGroup',
  'region',
  'excludeRegions',
  'textContains',
  'textPattern',
  'excludeTextContains',
  'hrefContains',
  'hrefPattern',
  'extract',
  'minTextLength',
  'limit',
  'maxItems',
  'minItems',
  'required',
]);
const VALID_ROLE_GROUPS = new Set([
  'PRIMARY_CTA',
  'COMMIT_CTA',
  'ACTION_BUTTON',
  'ICON_BUTTON',
  'DISCLOSURE_TOGGLE',
  'TAB',
  'SECONDARY_ACTION',
  'NAV_LINK',
  'INLINE_LINK',
  'CARD_LINK',
  'FORM_FIELD',
  'ENTITY_METRIC',
  'OBSTACLE_EXIT',
]);
const VALID_ROLE40_SET = new Set(Array.isArray(CYCLADE1_ROLE40_NAMES) ? CYCLADE1_ROLE40_NAMES : []);
const MCP_VALUE_FLAGS = new Set([
  '--cdp-endpoint',
  '--locale',
  '--timezone',
  '--proxy',
  '--proxy-bypass',
  '--trusted-webmcp-keys',
  '--allow-private-origins',
]);
const FORBIDDEN_PATCH_KEYS = new Set([
  'selector',
  'cssSelector',
  'css_selector',
  'xpath',
  'xPath',
  'script',
  'js',
  'javascript',
  'code',
  'eval',
  'fn',
  'handler',
  '__proto__',
  'prototype',
  'constructor',
]);
const FORBIDDEN_CODE_RE = /\b(?:javascript\s*:|eval\s*\(|new\s+Function\s*\(|document\.querySelector|window\.location\s*=)|<\s*script\b/i;

const MCP_SERVER_INSTRUCTIONS =
  'Cyclade Browser (Retina + Cyclade-1 + Cyclade-1D + .webmcp):\n' +
  '- Live browsing: goto/observe return Cyclade-1D with interactive @id handles. Prefer @id handles over text labels when controls share a label.\n' +
  '- 0-token .webmcp skills: call webmcp_list first and replay with webmcp_run. To build a skill: call webmcp_inspect({ clear_trace: true }), navigate cleanly, call webmcp_compile (pass sample_inputs, extract_roles, extract_filters), then ALWAYS verify real extracted outputs with webmcp_run before trusting.\n' +
  '- Healing: if webmcp_run returns needs_heal, check healRequest.topCandidates and call webmcp_heal({ site_id, patch_key, handle: "@id" }) or pass min_score/min_margin — never hand-edit signed .webmcp files.\n' +
  '- Security & honesty: Commit Gate blocks irreversible actions and is host-only (never overridable by tool args). If # anti_bot or [ACCESS_RESTRICTED] appears, stop and tell the user rather than retrying blindly.';

function parseFlag(argv, name, fallback = '') {
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === name) {
      const next = argv[i + 1];
      if (name === '--trusted-webmcp-keys' && typeof next === 'string' && next.trimStart().startsWith('-----BEGIN')) {
        throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
      }
      if (next === undefined || !next.trim() || next.startsWith('-')) {
        throw new Error(`flag "${name}" requires a non-empty value.`);
      }
      return next;
    }
    if (tok.startsWith(`${name}=`)) {
      const val = tok.slice(name.length + 1);
      if (name === '--trusted-webmcp-keys' && val.trimStart().startsWith('-----BEGIN')) {
        throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
      }
      if (!val.trim()) {
        throw new Error(`flag "${name}" requires a non-empty value.`);
      }
      return val;
    }
  }
  return fallback;
}

function validateMcpValueFlags(argv) {
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--')) continue;
    const eqIdx = tok.indexOf('=');
    const key = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok;
    if (!MCP_VALUE_FLAGS.has(key)) continue;
    if (eqIdx >= 0) {
      const inlineVal = tok.slice(eqIdx + 1);
      if (key === '--trusted-webmcp-keys' && inlineVal.trimStart().startsWith('-----BEGIN')) {
        throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
      }
      if (!inlineVal.trim()) {
        throw new Error(`flag "${key}" requires a non-empty value.`);
      }
    } else {
      const next = argv[i + 1];
      if (key === '--trusted-webmcp-keys' && typeof next === 'string' && next.trimStart().startsWith('-----BEGIN')) {
        throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
      }
      if (next === undefined || !next.trim() || next.startsWith('-')) {
        throw new Error(`flag "${key}" requires a non-empty value.`);
      }
      i++;
    }
  }
}

export const TOOLS = [
  {
    name: 'observe',
    description: 'Capture viewport as Cyclade-1D (@id handles, overlays, scene).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'goto',
    description: 'Navigate to http(s) URL; returns Cyclade-1D.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    name: 'click',
    description: 'Click @id, label, or icon (Commit Gate guards irreversible actions).',
    inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
  },
  {
    name: 'type',
    description: 'Type into @id/field or set range slider; submit=true presses Enter.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } },
      required: ['target', 'text'],
    },
  },
  {
    name: 'select',
    description: 'Select option in <select> or combobox @id.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, option: { type: 'string' } },
      required: ['target', 'option'],
    },
  },
  {
    name: 'toggle',
    description: 'Toggle checkbox, radio, or switch @id.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, checked: { type: 'boolean' } },
      required: ['target'],
    },
  },
  {
    name: 'press',
    description: 'Press key (Enter, Escape, Tab, ArrowDown, /).',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  },
  {
    name: 'scroll',
    description: 'Scroll by direction, pages, absolute to_y, or inside a target pane.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
        to_y: { type: 'number' },
        pages: { type: 'number' },
        target: { type: 'string', description: 'Optional @id in scrollable pane' },
      },
    },
  },
  {
    name: 'find',
    description: 'Find visible text and jump to occurrence #N.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, occurrence: { type: 'number' } },
      required: ['query'],
    },
  },
  {
    name: 'set_viewport',
    description: 'Resize viewport (mobile auto-sets below 600px).',
    inputSchema: {
      type: 'object',
      properties: { width: { type: 'number' }, height: { type: 'number' }, mobile: { type: 'boolean' } },
      required: ['width', 'height'],
    },
  },
  {
    name: 'back',
    description: 'Go back in browser or SPA history.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wait',
    description: 'Wait 500-6000ms for async UI updates, then observe.',
    inputSchema: { type: 'object', properties: { ms: { type: 'number' } } },
  },
  {
    name: 'console',
    description: 'Read browser console logs (secret-redacted).',
    inputSchema: {
      type: 'object',
      properties: { level: { type: 'string' }, limit: { type: 'number' } },
    },
  },
  {
    name: 'network',
    description: 'Read captured JSON API responses (bounded & secret-redacted).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number' },
        errors_only: { type: 'boolean' },
        url_contains: { type: 'string' },
        max_body_chars: { type: 'number' },
      },
    },
  },
  {
    name: 'webmcp_list',
    description: 'List installed .webmcp skills & flows (0-LLM replayable).',
    inputSchema: {
      type: 'object',
      properties: { origin: { type: 'string' }, query: { type: 'string' }, limit: { type: 'number' } },
    },
  },
  {
    name: 'webmcp_inspect',
    description: 'Inspect a .webmcp skill/flow (steps, extractors, patch) or inspect/clear live trace.',
    inputSchema: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'Skill ref (site/tool), site_id, or flow id' },
        trace: { type: 'boolean', description: 'Return recorded session trace entries' },
        clear_trace: { type: 'boolean', description: 'Clear session trace before a clean recording' },
      },
    },
  },
  {
    name: 'webmcp_run',
    description: 'Replay a .webmcp skill or flow at 0 LLM tokens; check warnings & nextStep.',
    inputSchema: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'Skill ref (site/tool, mcpName) or flow id' },
        input: { type: 'object', additionalProperties: true },
        min_score: { type: 'number', description: 'Anchor threshold (0.55-0.95, default 0.78)' },
        min_margin: { type: 'number', description: 'Disambiguation margin (0.04-0.40, default 0.15)' },
      },
      required: ['tool'],
    },
  },
  {
    name: 'webmcp_compile',
    description: 'Compile session trace to .webmcp skill; verify outputs with webmcp_run after.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Tool name (a-z0-9_)' },
        description: { type: 'string' },
        title: { type: 'string' },
        site_id: { type: 'string', description: 'Distinct site id (e.g. com.site.search)' },
        sample_inputs: { type: 'object', additionalProperties: true, description: 'Map param->trace value for {{input.param}}' },
        output_keys: { type: 'array', items: { type: 'string' }, description: 'Output fields (e.g. ["repos"] or ["cards:CARD_LINK"])' },
        extract_roles: { type: 'object', additionalProperties: { type: 'string' }, description: 'Map outputKey->role40/roleGroup' },
        extract_filters: { type: 'object', additionalProperties: { type: 'object' }, description: 'Per-key: region (MAIN/MAIN_CONTENT/TOP_BAR/...), excludeRegions, textContains, excludeTextContains (str|str[]), textPattern, hrefContains, limit' },
        save: { type: 'boolean' },
      },
      required: ['name', 'description'],
    },
  },
  {
    name: 'webmcp_heal',
    description: 'Save local anchor patch overlay (.patch.json) after needs_heal without editing .webmcp.',
    inputSchema: {
      type: 'object',
      properties: {
        site_id: { type: 'string' },
        patch_key: { type: 'string', description: 'healRequest.patchKey (tool:stepId)' },
        handle: { type: 'string', description: 'Live viewport @id to capture fresh 128-D anchor' },
        label: { type: 'string' },
        aliases: { type: 'array', items: { type: 'string' } },
        role40: { type: 'string' },
        roleGroup: { type: 'string' },
        zoneHint: { type: 'string' },
        section: { type: 'string' },
        clear: { type: 'boolean', description: 'Remove local patch overlay for site_id' },
      },
      required: ['site_id'],
    },
  },
];

function extractWorldMeta(world, engine) {
  if (!world) return undefined;
  const captureMs = Number(world.captureMs);
  const inferMs = Number(world.inferMs);
  const potionLoaded = Boolean(
    engine?.potionLoaded ??
    engine?.isPotionLoaded?.() ??
    engine?.tokenizer?.isLoaded ??
    false,
  );
  const signals = world.pageSignals;
  const antiBot = signals?.antiBot;
  return {
    cyclade: {
      capture_ms: Number.isFinite(captureMs) ? Math.round(captureMs * 100) / 100 : 0,
      model_perception_ms: Number.isFinite(inferMs) ? Math.round(inferMs * 100) / 100 : 0,
      scene12: String(world.scene12 || ''),
      potion_loaded: potionLoaded,
      ...(typeof signals?.httpStatus === 'number' ? { http_status: signals.httpStatus } : {}),
      ...(antiBot?.blocked
        ? {
            anti_bot: true,
            anti_bot_kind: String(antiBot.kind || 'blocked'),
            ...(antiBot.reason ? { anti_bot_reason: String(antiBot.reason) } : {}),
          }
        : {}),
    },
  };
}

function formatViewTextWithSignals(res) {
  const baseText = res?.view1d?.text || '';
  const antiBot = res?.world?.pageSignals?.antiBot || res?.view1d?.antiBot;
  if (antiBot?.blocked && !/^# anti_bot:/m.test(baseText)) {
    const reason = antiBot.reason ? `${antiBot.kind || 'blocked'}: ${antiBot.reason}` : String(antiBot.kind || 'blocked');
    return `[ACCESS_RESTRICTED: anti-bot/challenge detected (${reason}) — do not retry blindly; inform the user]\n\n${baseText}`;
  }
  return baseText;
}

function verifyDocumentIntegrity(doc, requireIntegrity = true, trustedPublicKeys = undefined) {
  const check = validateWebMcpDocument(doc, {
    requireIntegrity,
    ...(trustedPublicKeys && trustedPublicKeys.length > 0 ? { trustedPublicKeys } : {}),
  });
  if (!check.valid) {
    return { ok: false, error: `Invalid .webmcp document: ${check.errors.join('; ')}` };
  }
  if (doc.integrity && typeof computeWebMcpIntegrity === 'function') {
    const expected = computeWebMcpIntegrity(doc);
    if (expected !== doc.integrity) {
      return { ok: false, error: `SHA-256 integrity mismatch on .webmcp "${doc.id}" (file modified on disk)` };
    }
  }
  return { ok: true };
}

function parseAndValidateEd25519PublicKey(pemText, sourcePath) {
  if (!pemText || !pemText.trim()) {
    throw new Error(`--trusted-webmcp-keys file is empty: "${sourcePath}" (expected Ed25519 SPKI PEM public key).`);
  }
  let keyObj;
  try {
    keyObj = crypto.createPublicKey(pemText);
  } catch {
    throw new Error(`--trusted-webmcp-keys invalid PEM public key in "${sourcePath}" (expected Ed25519 SPKI PEM, e.g. cyclade-ed25519.pub).`);
  }
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`--trusted-webmcp-keys unsupported key type "${keyObj.asymmetricKeyType || 'unknown'}" in "${sourcePath}" (expected Ed25519).`);
  }
  return pemText;
}

function loadTrustedPublicKeysFromSpec(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return undefined;
  if (raw.startsWith('-----BEGIN')) {
    throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
  }
  const keys = [];
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!fs.existsSync(part)) {
      throw new Error(`--trusted-webmcp-keys path not found: "${part}".`);
    }
    const st = fs.statSync(part);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(part).sort()) {
        if (!f.endsWith('.pem') && !f.endsWith('.pub')) continue;
        const fp = path.join(part, f);
        keys.push(parseAndValidateEd25519PublicKey(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''), fp));
      }
    } else {
      keys.push(parseAndValidateEd25519PublicKey(fs.readFileSync(part, 'utf8').replace(/^\uFEFF/, ''), part));
    }
  }
  if (keys.length === 0) {
    throw new Error('--trusted-webmcp-keys contained no .pem/.pub files.');
  }
  return keys;
}

function isLoopbackUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function isTruthyEnv(val) {
  return /^(?:1|true|yes|on)$/i.test(String(val ?? '').trim());
}

function parsePrivateOriginsList(raw) {
  if (Array.isArray(raw)) {
    const out = raw.map((s) => String(s || '').trim()).filter(Boolean);
    return out.length > 0 ? out : undefined;
  }
  const str = String(raw || '').trim();
  if (!str) return undefined;
  const out = str.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  return out.length > 0 ? out : undefined;
}

function formatMcpSsrfGuidance(errMsg) {
  const m = String(errMsg || '');
  if (/metadata|imds|169\.254|fe80:|fd00:ec2|100\.100\.100\.200|instance-data|debugger port|9222|9229|pivot/i.test(m)) {
    return 'This destination is permanently blocked by Cyclade Zero-Trust SSRF policy (cloud IMDS, debugger ports, and public-to-private pivots cannot be bypassed).';
  }
  if (/loopback|localhost|127\.|::1/i.test(m)) {
    return 'Loopback URLs are blocked by default; start the host MCP server with --allow-localhost for local development.';
  }
  return 'Private/intranet URLs are blocked by default; start the host MCP server with --allow-private-origins "<origin|*.domain|cidr>" (recommended) or --allow-private-network.';
}

const MAX_LOOPBACK_JSON_BYTES = 1_048_576; // 1 MiB cap for local CDP /json/list

function fetchLoopbackJson(urlStr, timeoutMs = 3_000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    const req = http.get(urlStr, { agent: false, timeout: timeoutMs }, (res) => {
      const code = res.statusCode ?? 0;
      if (code < 200 || code >= 300) {
        res.resume();
        done(new Error(`HTTP ${code}`));
        return;
      }
      const chunks = [];
      let totalBytes = 0;
      res.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_LOOPBACK_JSON_BYTES) {
          req.destroy();
          res.destroy();
          done(new Error('Loopback JSON response exceeded 1 MiB cap'));
          return;
        }
        chunks.push(buf);
      });
      res.on('error', (err) => done(err));
      res.on('end', () => {
        try {
          done(null, JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          done(err);
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => done(err));
  });
}

function clampNumber(raw, min, max) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return Math.min(max, Math.max(min, raw));
}

function sanitizeString(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  const cleaned = val.trim().slice(0, maxLen);
  if (!cleaned) return '';
  if (FORBIDDEN_CODE_RE.test(cleaned)) {
    throw new Error('Forbidden executable code pattern in argument');
  }
  if (typeof detectLiteralSecret === 'function') {
    const sec = detectLiteralSecret(cleaned);
    if (sec) throw new Error(`Forbidden literal secret (${sec}) in declarative field`);
  }
  return cleaned;
}

function normalizeExtractRegion(rawRegion, fieldKey) {
  const r = sanitizeString(rawRegion, 64).toUpperCase();
  if (!VALID_EXTRACT_REGIONS.has(r)) {
    throw new Error(
      `Invalid extract_filters.${fieldKey}.region "${rawRegion}" — valid regions: ${[...VALID_EXTRACT_REGIONS].join(', ')}`,
    );
  }
  return r === 'MAIN' ? 'MAIN_CONTENT' : r;
}

function validateExtractRoleName(rawRole, fieldLabel) {
  const r = sanitizeString(rawRole, 64).toUpperCase();
  if (!VALID_ROLE40_SET.has(r) && !VALID_ROLE_GROUPS.has(r)) {
    const commonExamples = 'CARD_LINK, PRICE_VALUE, METRIC_VALUE, RATING_BADGE, HEADING_MAIN, HEADING_SECTION, NAV_LINK, INLINE_LINK, ENTITY_METRIC, FORM_FIELD';
    const allGroups = [...VALID_ROLE_GROUPS].join(', ');
    throw new Error(
      `Invalid role "${rawRole}" for ${fieldLabel}. Common roles: ${commonExamples}. Valid roleGroups: ${allGroups} (or any Cyclade-1 role40 name).`,
    );
  }
  return r;
}

function sanitizeExtractFilters(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { filters: undefined, promotedRoles: {} };
  const out = {};
  const promotedRoles = {};
  for (const [key, spec] of Object.entries(raw)) {
    const k = String(key || '').trim();
    if (!k || FORBIDDEN_PATCH_KEYS.has(k) || !spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
    const unknownKeys = Object.keys(spec).filter((sk) => !VALID_EXTRACT_FILTER_KEYS.has(sk));
    if (unknownKeys.length > 0) {
      throw new Error(
        `Unknown extract_filters.${k} key(s): ${unknownKeys.join(', ')}. Valid keys: ${[...VALID_EXTRACT_FILTER_KEYS].join(', ')}`,
      );
    }
    const clean = {};
    if (typeof spec.role40 === 'string' && spec.role40.trim()) {
      promotedRoles[k] = validateExtractRoleName(spec.role40, `extract_filters.${k}.role40`);
    }
    if (typeof spec.roleGroup === 'string' && spec.roleGroup.trim()) {
      promotedRoles[k] = validateExtractRoleName(spec.roleGroup, `extract_filters.${k}.roleGroup`);
    }
    if (typeof spec.region === 'string' && spec.region.trim()) {
      clean.region = normalizeExtractRegion(spec.region, k);
    } else if (Array.isArray(spec.region)) {
      const regs = spec.region.filter((r) => typeof r === 'string' && r.trim()).map((r) => normalizeExtractRegion(r, k));
      if (regs.length > 0) clean.region = regs;
    }
    if (Array.isArray(spec.excludeRegions)) {
      const ex = spec.excludeRegions.filter((r) => typeof r === 'string' && r.trim()).map((r) => normalizeExtractRegion(r, k));
      if (ex.length > 0) clean.excludeRegions = ex;
    }
    if (typeof spec.textContains === 'string' && spec.textContains.trim()) clean.textContains = sanitizeString(spec.textContains, 160);
    if (typeof spec.textPattern === 'string' && spec.textPattern.trim()) clean.textPattern = sanitizeString(spec.textPattern, 128);
    if (typeof spec.excludeTextContains === 'string' && spec.excludeTextContains.trim()) {
      clean.excludeTextContains = sanitizeString(spec.excludeTextContains, 160);
    } else if (Array.isArray(spec.excludeTextContains)) {
      const exTxt = spec.excludeTextContains
        .filter((s) => typeof s === 'string' && s.trim())
        .map((s) => sanitizeString(s, 160));
      if (exTxt.length > 0) clean.excludeTextContains = exTxt.length === 1 ? exTxt[0] : exTxt;
    }
    if (typeof spec.hrefContains === 'string' && spec.hrefContains.trim()) clean.hrefContains = sanitizeString(spec.hrefContains, 160);
    if (typeof spec.hrefPattern === 'string' && spec.hrefPattern.trim()) clean.hrefPattern = sanitizeString(spec.hrefPattern, 128);
    if (typeof spec.extract === 'string' && ['text', 'href', 'value', 'entity'].includes(spec.extract)) clean.extract = spec.extract;
    const minTextLen = clampNumber(spec.minTextLength, 0, 500);
    if (minTextLen !== undefined) clean.minTextLength = Math.round(minTextLen);
    const limit = clampNumber(spec.limit ?? spec.maxItems, 1, 200);
    if (limit !== undefined) clean.limit = Math.round(limit);
    const minItems = clampNumber(spec.minItems, 0, 200);
    if (minItems !== undefined) clean.minItems = Math.round(minItems);
    if (typeof spec.required === 'boolean') clean.required = spec.required;
    if (Object.keys(clean).length > 0) out[k] = clean;
  }
  return { filters: Object.keys(out).length > 0 ? out : undefined, promotedRoles };
}

function summarizeAnchorForInspect(anchor) {
  if (!anchor || typeof anchor !== 'object') return undefined;
  const out = {};
  for (const [k, v] of Object.entries(anchor)) {
    if (k === 'anchor128') {
      out.hasAnchor128 = Array.isArray(v) && v.length === 128;
    } else if (k === 'iconAlign256') {
      out.hasIconAlign256 = Array.isArray(v) && v.length === 256;
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function summarizeStepForInspect(step) {
  if (!step || typeof step !== 'object') return step;
  const copy = { ...step };
  if (copy.anchor) copy.anchor = summarizeAnchorForInspect(copy.anchor);
  if (copy.submitAnchor) copy.submitAnchor = summarizeAnchorForInspect(copy.submitAnchor);
  if (Array.isArray(copy.fields)) {
    copy.fields = copy.fields.map((f) => ({
      ...f,
      ...(f?.anchor ? { anchor: summarizeAnchorForInspect(f.anchor) } : {}),
    }));
  }
  return copy;
}

function buildCompactStepsPreview(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map((st) => {
    if (st.kind === 'act') {
      const opt = st.optional ? ' [optional]' : '';
      const target = st.anchor?.label ? ` "${st.anchor.label}"` : '';
      const val = st.value !== undefined ? ` = ${JSON.stringify(st.value)}` : '';
      return `${st.id}: ${st.action}${target}${val}${opt}`;
    }
    if (st.kind === 'fill_form') {
      const flds = (st.fields || []).map((f) => `${f.anchor?.label || 'field'}=${JSON.stringify(f.value)}`).join(', ');
      return `${st.id}: fill_form(${flds})${st.submit ? ' + submit' : ''}`;
    }
    if (st.kind === 'extract') {
      return `${st.id}: extract(${Object.keys(st.fields || {}).join(', ')})`;
    }
    if (st.kind === 'dismiss_obstacles') {
      return `${st.id}: dismiss_obstacles(${st.prefer || 'reject'})`;
    }
    if (st.kind === 'wait') {
      return `${st.id}: wait(${st.ms}ms)`;
    }
    return `${st.id || '?'}: ${st.kind || 'step'}`;
  });
}

function findStepCommitFlag(siteDoc, patchKey) {
  const parts = String(patchKey || '').split(':');
  const toolName = parts[0];
  const stepId = parts[1];
  const tool = siteDoc?.tools?.find((t) => t.name === toolName);
  const step = tool?.steps?.find((s) => s.id === stepId);
  return { found: Boolean(step), commit: Boolean(step?.commit) };
}

function isOriginAllowedForSite(urlStr, origins) {
  if (!urlStr || !Array.isArray(origins) || origins.length === 0) return false;
  try {
    const actual = new URL(urlStr).origin.toLowerCase();
    return origins.some((o) => {
      try { return new URL(o).origin.toLowerCase() === actual; } catch { return String(o).toLowerCase() === actual; }
    });
  } catch {
    return false;
  }
}

function loadRegisteredFlow(registry, nameOrId, requireIntegrity = true, trustedPublicKeys = undefined) {
  const safeId = String(nameOrId || '').trim();
  if (!safeId || safeId.includes('/') || safeId.includes('\\') || safeId.includes('..') || safeId.includes('\0')) return null;
  if (typeof registry.getFlow === 'function') {
    const fromReg = registry.getFlow(safeId);
    if (fromReg && verifyDocumentIntegrity(fromReg, requireIntegrity, trustedPublicKeys).ok) return fromReg;
  }
  if (!fs.existsSync(registry.webmcpDir)) return null;
  const candidates = [
    path.join(registry.webmcpDir, `${safeId}.webmcp`),
    path.join(registry.webmcpDir, `${safeId}.webmcp.json`),
    path.join(registry.webmcpDir, safeId),
  ];
  for (const fp of candidates) {
    if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed?.kind === 'flow') {
        const check = verifyDocumentIntegrity(parsed, requireIntegrity, trustedPublicKeys);
        if (check.ok) return parsed;
      }
    } catch {}
  }
  return null;
}

function parseProxyFlag(raw, bypass = '') {
  const s = String(raw || '').trim();
  if (!s) return undefined;
  try {
    const u = new URL(s.includes('://') ? s : `http://${s}`);
    const server = `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}`;
    const username = u.username ? decodeURIComponent(u.username) : undefined;
    const password = u.password ? decodeURIComponent(u.password) : undefined;
    return {
      server,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
      ...(bypass ? { bypass } : {}),
    };
  } catch {
    return { server: s, ...(bypass ? { bypass } : {}) };
  }
}

function abortableSleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Create a self-contained Cyclade MCP controller (usable both over stdio JSON-RPC
 * and programmatically with a host-side `onCommitGate` callback).
 */
export function createCycladeMcpController(options = {}) {
  const cdpEndpoint = String(options.cdpEndpoint || '').replace(/\/$/, '');
  const allowLocalhost = Boolean(options.allowLocalhost);
  const allowPrivateNetwork = Boolean(options.allowPrivateNetwork);
  const allowedPrivateOrigins = parsePrivateOriginsList(options.allowedPrivateOrigins);
  const ignoreHTTPSErrors = Boolean(options.ignoreHTTPSErrors);
  const captureCrops = options.captureCrops !== false;
  // HOST-SIDE ONLY: never controlled by LLM tool arguments.
  const allowCommit = Boolean(options.allowCommit);
  const allowCommitLocalhost = Boolean(options.allowCommitLocalhost);
  const allowUnsignedWebMcp = Boolean(options.allowUnsignedWebMcp);
  const trustedPublicKeys = Array.isArray(options.trustedPublicKeys) && options.trustedPublicKeys.length > 0
    ? options.trustedPublicKeys
    : undefined;
  const commitGateUi = Boolean(options.commitGateUi);
  const allowWebMcpWrite = Boolean(options.allowWebMcpWrite);
  const locale = typeof options.locale === 'string' && options.locale.trim() ? options.locale.trim() : undefined;
  const timezoneId = typeof options.timezoneId === 'string' && options.timezoneId.trim() ? options.timezoneId.trim() : undefined;
  const geolocation = options.geolocation && typeof options.geolocation === 'object' ? options.geolocation : undefined;
  const proxy = typeof options.proxy === 'string' ? parseProxyFlag(options.proxy) : (options.proxy && typeof options.proxy === 'object' ? options.proxy : undefined);
  const hostOnCommitGate = typeof options.onCommitGate === 'function' ? options.onCommitGate : undefined;
  const notify = typeof options.notify === 'function' ? options.notify : () => {};

  const sessionTrace = new CausalTraceBuffer(200);
  const registry = new WebMcpRegistry({
    ...(options.webmcpDir ? { webmcpDir: options.webmcpDir } : {}),
    ...(options.overlaysDir ? { overlaysDir: options.overlaysDir } : {}),
    allowUnsigned: allowUnsignedWebMcp,
    ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
  });

  let browser = null;
  let page = null;
  let pageInitPromise = null;
  let disposed = false;
  let knownTargetIds = new Set();
  let lastFindState = { url: '', query: '', occurrence: 0 };
  let callMutex = Promise.resolve();
  let activeCallSignal = null;
  let activeGateWaitHook = null;

  function buildEffectiveCommitGateHandler() {
    if (hostOnCommitGate) {
      return async (req) => {
        if (allowCommitLocalhost && isLoopbackUrl(req?.url || page?.world?.url || '')) return true;
        activeGateWaitHook?.(true);
        try {
          return await hostOnCommitGate(req);
        } finally {
          activeGateWaitHook?.(false);
        }
      };
    }
    if (allowCommitLocalhost && !commitGateUi) {
      return (req) => isLoopbackUrl(req?.url || page?.world?.url || '');
    }
    if (!commitGateUi) return undefined;
    return async (req) => {
      if (allowCommitLocalhost && isLoopbackUrl(req?.url || page?.world?.url || '')) return true;
      if (!page?.cdp || activeCallSignal?.aborted) return false;
      let chromeBinary = '';
      try { chromeBinary = findChromiumBinary() || ''; } catch {}
      activeGateWaitHook?.(true);
      try {
        const res = await openPeekSession(page.cdp, {
          mode: 'commit_gate',
          reason: `Commit Gate: ${req.target || 'irreversible action'}`,
          detail: `${req.url || ''} (${req.verdict?.reason || 'commit_action'})`,
          chromeBinary,
          waitForDone: true,
          timeoutMs: 120_000,
          signal: activeCallSignal || undefined,
        });
        return Boolean(res.approved && !activeCallSignal?.aborted);
      } finally {
        activeGateWaitHook?.(false);
      }
    };
  }

  function pageOptions() {
    const onCommitGate = buildEffectiveCommitGateHandler();
    return {
      allowLocalhost,
      ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
      ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
      captureCrops,
      confirmCommit: allowCommit,
      trace: sessionTrace,
      ...(locale ? { locale } : {}),
      ...(timezoneId ? { timezoneId } : {}),
      ...(geolocation ? { geolocation } : {}),
      ...(onCommitGate ? { onCommitGate } : {}),
    };
  }

  async function listRemotePageTargets() {
    if (!cdpEndpoint || !/^https?:\/\//i.test(cdpEndpoint)) return [];
    const listUrl = `${cdpEndpoint}/json/list`;
    try {
      // Bypass corporate HTTP_PROXY/NODE_USE_ENV_PROXY for loopback CDP inspection endpoints
      const arr = listUrl.startsWith('http://') && isLoopbackUrl(listUrl)
        ? await fetchLoopbackJson(listUrl, 3_000)
        : await (await fetch(listUrl)).json();
      return Array.isArray(arr) ? arr.filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl) : [];
    } catch {
      return [];
    }
  }

  async function snapshotLocalPageTargets(pg) {
    try {
      const r = await pg.cdp.send('Target.getTargets', {}, 2000);
      const infos = Array.isArray(r?.targetInfos) ? r.targetInfos : [];
      return infos.filter((t) => t && t.type === 'page' && t.targetId);
    } catch {
      return [];
    }
  }

  async function ensurePage() {
    if (disposed) throw new Error('Cyclade MCP controller is closed.');
    if (page) return page;
    if (!pageInitPromise) {
      pageInitPromise = (async () => {
        const pOpts = pageOptions();
        if (cdpEndpoint) {
          const targets = await listRemotePageTargets();
          knownTargetIds = new Set(targets.map((t) => String(t.id || '')));
          const conn = await CycladeBrowser.connectPage(cdpEndpoint, pOpts);
          if (disposed) {
            await conn.browser.close().catch(() => {});
            throw new Error('Cyclade MCP controller closed during connect.');
          }
          browser = conn.browser;
          page = conn.page;
          if (locale) await page.cdp.send('Emulation.setLocaleOverride', { locale }, 2000).catch(() => {});
          if (timezoneId) await page.cdp.send('Emulation.setTimezoneOverride', { timezoneId }, 2000).catch(() => {});
          if (geolocation) await page.cdp.send('Emulation.setGeolocationOverride', { accuracy: 100, ...geolocation }, 2000).catch(() => {});
        } else {
          const launched = await CycladeBrowser.launch({
            headless: true,
            allowLocalhost,
            ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
            ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
            ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
            captureCrops,
            confirmCommit: allowCommit,
            ...(locale ? { locale } : {}),
            ...(timezoneId ? { timezoneId } : {}),
            ...(geolocation ? { geolocation } : {}),
            ...(proxy ? { proxy } : {}),
          });
          if (disposed) {
            await launched.close().catch(() => {});
            throw new Error('Cyclade MCP controller closed during launch.');
          }
          browser = launched;
          page = await browser.newPage(pOpts);
          if (disposed) {
            await browser.close().catch(() => {});
            browser = null;
            page = null;
            throw new Error('Cyclade MCP controller closed during newPage.');
          }
          const localTargets = await snapshotLocalPageTargets(page);
          knownTargetIds = new Set(localTargets.map((t) => String(t.targetId)));
        }
        return page;
      })().catch((err) => {
        pageInitPromise = null;
        throw err;
      });
    }
    return pageInitPromise;
  }

  /** Eagerly pre-warm ONNX, Potion-101 vocab, and CDP attachment without blocking MCP handshake. */
  function prewarm() {
    if (disposed || page || pageInitPromise) return;
    ensurePage().catch(() => {});
  }

  /** Validate live CDP frame URLs (main + child frames) & runtime location.href against Anti-SSRF with DNS resolution. */
  async function assertLivePopupTargetSafe(targetPage, openerUrl, navPolicy) {
    const urlsToCheck = new Set();
    if (typeof targetPage?.cdp?.lastUrl === 'string' && targetPage.cdp.lastUrl) {
      urlsToCheck.add(targetPage.cdp.lastUrl);
    }
    try {
      const ev = await targetPage.cdp.send('Runtime.evaluate', { expression: 'String(location.href || "")', returnByValue: true }, 1500);
      const href = ev?.result?.value;
      if (typeof href === 'string' && href) urlsToCheck.add(href);
    } catch { /* ignore if runtime unavailable */ }
    try {
      const ft = await targetPage.cdp.send('Page.getFrameTree', {}, 1500);
      const walkFrames = (node) => {
        if (!node || typeof node !== 'object') return;
        const fUrl = node.frame?.url;
        if (typeof fUrl === 'string' && fUrl) urlsToCheck.add(fUrl);
        if (Array.isArray(node.childFrames)) {
          for (const ch of node.childFrames) walkFrames(ch);
        }
      };
      walkFrames(ft?.frameTree);
    } catch { /* ignore if Page domain unavailable */ }
    const validateUrl = typeof assertSafeNavigationUrlWithDns === 'function' ? assertSafeNavigationUrlWithDns : assertSafeNavigationUrl;
    for (const u of urlsToCheck) {
      if (!u || u === 'about:blank' || u === 'about:srcdoc') continue;
      await validateUrl(u, openerUrl, allowLocalhost, navPolicy);
    }
  }

  /** Follow a newly opened tab (`target="_blank"`) with mandatory Anti-SSRF + DNS gating (both remote & launched Chrome). */
  async function followNewTabIfOpened(pg) {
    const curUrl = pg?.world?.url || '';
    const navPolicy =
      typeof pg?.getNavigationSecurityPolicy === 'function'
        ? pg.getNavigationSecurityPolicy()
        : (allowPrivateNetwork || allowedPrivateOrigins
            ? {
                ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
                ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
              }
            : undefined);
    const validateUrl = typeof assertSafeNavigationUrlWithDns === 'function' ? assertSafeNavigationUrlWithDns : assertSafeNavigationUrl;
    if (cdpEndpoint && /^https?:\/\//i.test(cdpEndpoint)) {
      const targets = await listRemotePageTargets();
      const opened = targets.find((t) => t.id && !knownTargetIds.has(String(t.id)) && /^https?:\/\//i.test(String(t.url || '')));
      for (const t of targets) if (t.id) knownTargetIds.add(String(t.id));
      if (!opened) return null;
      try {
        await validateUrl(String(opened.url), curUrl, allowLocalhost, navPolicy);
      } catch {
        // SSRF blocked: never attach or leak contents of an unsafe popup target!
        await pg?.cdp?.send('Target.closeTarget', { targetId: String(opened.id) }, 1500).catch(() => {});
        return null;
      }
      const priorTainted = typeof pg?.getTaintedSecrets === 'function' ? [...pg.getTaintedSecrets()] : [];
      let conn = null;
      try {
        conn = await CycladeBrowser.connectPage(opened.webSocketDebuggerUrl, pageOptions());
        if (typeof conn.page?.registerTaintedSecret === 'function') {
          for (const sec of priorTainted) conn.page.registerTaintedSecret(sec);
        }
        // Re-validate live popup URL + child frames immediately after connecting (closes TOCTOU redirects)
        await assertLivePopupTargetSafe(conn.page, curUrl, navPolicy);
        await conn.page.cdp.send('Target.activateTarget', { targetId: String(opened.id) }, 1500).catch(() => {});
        await conn.page.cdp.send('Page.bringToFront', {}, 1500).catch(() => {});
        if (locale) await conn.page.cdp.send('Emulation.setLocaleOverride', { locale }, 2000).catch(() => {});
        if (timezoneId) await conn.page.cdp.send('Emulation.setTimezoneOverride', { timezoneId }, 2000).catch(() => {});
        if (geolocation) await conn.page.cdp.send('Emulation.setGeolocationOverride', { accuracy: 100, ...geolocation }, 2000).catch(() => {});
        await conn.page.wait(600);
        await assertLivePopupTargetSafe(conn.page, curUrl, navPolicy);
        if (browser) await browser.close().catch(() => {});
        browser = conn.browser;
        page = conn.page;
        conn = null;
        return await page.observe();
      } catch {
        if (conn) {
          await conn.page?.cdp?.send('Target.closeTarget', { targetId: String(opened.id) }, 1500).catch(() => {});
          await conn.browser?.close?.().catch(() => {});
        }
        return null;
      }
    }

    // Default launched Chrome mode: check Target.getTargets for newly spawned `target="_blank"` tab
    if (!pg?.cdp) return null;
    const localTargets = await snapshotLocalPageTargets(pg);
    const opened = localTargets.find(
      (t) => t.targetId && !knownTargetIds.has(String(t.targetId)) && t.url && t.url !== 'about:blank',
    );
    for (const t of localTargets) if (t.targetId) knownTargetIds.add(String(t.targetId));
    if (!opened) return null;

    const popupUrl = String(opened.url || '');
    // Always close the stray popup target after verifying & navigating (or rejecting on SSRF)
    await pg.cdp.send('Target.closeTarget', { targetId: String(opened.targetId) }, 1500).catch(() => {});
    if (!/^https?:\/\//i.test(popupUrl)) return null;
    try {
      await validateUrl(popupUrl, curUrl, allowLocalhost, navPolicy);
    } catch {
      return null;
    }
    try {
      await pg.cdp.send('Page.bringToFront', {}, 1500).catch(() => {});
      return await pg.goto(popupUrl);
    } catch {
      return null;
    }
  }

  async function callToolUnlocked(name, args = {}, callOpts = {}) {
    activeCallSignal = callOpts.signal || null;
    activeGateWaitHook = typeof callOpts.onGateWait === 'function' ? callOpts.onGateWait : null;
    try {
      // Registry-only `.webmcp` queries do not require launching Chromium!
      if (name === 'webmcp_list') {
        const loaded = registry.reload();
        const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(100, Math.max(1, Math.round(args.limit))) : 25;
        const items = registry
          .listTools({
            origin: typeof args.origin === 'string' && args.origin.trim() ? args.origin.trim() : undefined,
            query: typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined,
            limit,
          })
          .filter((t) => verifyDocumentIntegrity(t.doc, !allowUnsignedWebMcp, trustedPublicKeys).ok);
        const flows = (typeof registry.listFlows === 'function'
          ? registry.listFlows({
              query: typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined,
              limit,
            })
          : []
        ).filter((f) => verifyDocumentIntegrity(f.doc, !allowUnsignedWebMcp, trustedPublicKeys).ok);
        const payload = {
          webmcpDir: registry.webmcpDir,
          loadedSites: loaded.loadedSites,
          loadedTools: items.length,
          loadedFlows: flows.length,
          tools: items.map((t) => {
            const patch = registry.getPatch(t.siteId);
            return {
              ref: t.ref,
              mcpName: t.mcpName,
              siteId: t.siteId,
              toolName: t.tool.name,
              version: t.doc.version,
              description: t.tool.description,
              origins: t.origins,
              stepsCount: Array.isArray(t.tool.steps) ? t.tool.steps.length : 0,
              signed: Boolean(t.doc.signature?.sig),
              ...(t.doc.signature?.publisher ? { publisher: t.doc.signature.publisher } : {}),
              hasPatch: Boolean(patch && Object.keys(patch.anchorPatches || {}).length > 0),
              requiresAuth: Boolean(t.tool.requiresAuth),
              readOnlyHint: Boolean(t.tool.annotations?.readOnlyHint),
              destructiveHint: Boolean(t.tool.annotations?.destructiveHint),
              inputSchema: t.tool.inputSchema,
            };
          }),
          flows: flows.map((f) => ({
            id: f.id,
            name: f.name,
            version: f.doc.version,
            description: f.description,
            signed: Boolean(f.doc.signature?.sig),
            ...(f.doc.signature?.publisher ? { publisher: f.doc.signature.publisher } : {}),
            inputSchema: f.doc.inputSchema,
          })),
        };
        return { isError: false, content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
      }

      if (name === 'webmcp_inspect') {
        if (args.clear_trace === true) {
          sessionTrace.clear();
          return {
            isError: false,
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: true,
                traceCleared: true,
                traceLength: 0,
                nextStep: 'Navigate your target workflow cleanly, then call webmcp_compile.',
              }, null, 2),
            }],
          };
        }

        const ref = typeof args.tool === 'string' ? args.tool.trim() : '';
        if (args.trace === true || !ref) {
          const entries = sessionTrace.list();
          const tainted = page && typeof page.getTaintedSecrets === 'function' ? page.getTaintedSecrets() : undefined;
          const hasTainted = Boolean(tainted && tainted.size > 0 && typeof redactTaintedText === 'function');
          const safeText = (v) => (hasTainted && typeof v === 'string' ? redactTaintedText(v, tainted) : v);
          const summary = {
            ok: true,
            traceLength: entries.length,
            entries: entries.map((e, idx) => ({
              index: idx,
              kind: e.kind,
              succeeded: e.succeeded,
              origin: safeText(e.origin),
              url: safeText(e.url),
              ...(e.anchor?.label ? { label: safeText(e.anchor.label) } : {}),
              ...(e.anchor?.role40 ? { role40: e.anchor.role40 } : {}),
              ...(e.key ? { key: e.key } : {}),
              ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
              ...(e.value !== undefined ? { value: typeof e.value === 'string' ? safeText(e.value) : e.value } : {}),
              ...(e.commit ? { commit: true } : {}),
              ...(e.openedOverlay ? { openedOverlay: true } : {}),
            })),
            nextStep: entries.length === 0
              ? 'No browser actions recorded yet. Pass tool="<site/tool>" to inspect a saved skill, or navigate first before calling webmcp_compile.'
              : 'Call webmcp_compile with sample_inputs/output_keys/extract_roles/extract_filters, or webmcp_inspect({ clear_trace: true }) to start fresh.',
          };
          let outText = JSON.stringify(summary, null, 2);
          if (hasTainted) {
            outText = redactTaintedText(outText, tainted);
          }
          return { isError: false, content: [{ type: 'text', text: outText }] };
        }

        registry.reload();
        const foundTool = registry.findTool(ref);
        if (foundTool) {
          const doc = foundTool.doc;
          const patch = registry.getPatch(foundTool.siteId);
          const signatureStatus = doc.signature?.sig
            ? (trustedPublicKeys?.length ? 'verified' : 'unverified_no_trusted_key')
            : 'unsigned';
          const out = {
            ok: true,
            kind: 'site',
            ref: foundTool.ref,
            mcpName: foundTool.mcpName,
            siteId: doc.id,
            version: doc.version,
            title: doc.title,
            origins: doc.origins,
            integrity: doc.integrity || null,
            signatureStatus,
            ...(doc.signature?.publisher ? { publisher: doc.signature.publisher } : {}),
            obstacles: doc.obstacles || null,
            auth: doc.auth || null,
            hasPatchOverlay: Boolean(patch),
            ...(patch ? { patchOverlay: { targetIntegrity: patch.targetIntegrity, updatedAt: patch.updatedAt, patchKeys: Object.keys(patch.anchorPatches || {}), signed: Boolean(patch.signature?.sig) } } : {}),
            tool: {
              name: foundTool.tool.name,
              description: foundTool.tool.description,
              annotations: foundTool.tool.annotations,
              inputSchema: foundTool.tool.inputSchema,
              fastPaths: foundTool.tool.fastPaths || null,
              entry: foundTool.tool.entry,
              stepsPreview: buildCompactStepsPreview(foundTool.tool.steps),
              steps: (foundTool.tool.steps || []).map(summarizeStepForInspect),
            },
          };
          return { isError: false, content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
        }

        const siteDoc = registry.getSite(ref);
        if (siteDoc) {
          const patch = registry.getPatch(siteDoc.id);
          const signatureStatus = siteDoc.signature?.sig
            ? (trustedPublicKeys?.length ? 'verified' : 'unverified_no_trusted_key')
            : 'unsigned';
          const out = {
            ok: true,
            kind: 'site',
            siteId: siteDoc.id,
            version: siteDoc.version,
            title: siteDoc.title,
            origins: siteDoc.origins,
            integrity: siteDoc.integrity || null,
            signatureStatus,
            hasPatchOverlay: Boolean(patch),
            ...(patch ? { patchKeys: Object.keys(patch.anchorPatches || {}) } : {}),
            tools: siteDoc.tools.map((t) => ({
              ref: `${siteDoc.id}/${t.name}`,
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              entry: t.entry,
              stepsPreview: buildCompactStepsPreview(t.steps),
            })),
          };
          return { isError: false, content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
        }

        const flowDoc = loadRegisteredFlow(registry, ref, !allowUnsignedWebMcp, trustedPublicKeys);
        if (flowDoc) {
          const signatureStatus = flowDoc.signature?.sig
            ? (trustedPublicKeys?.length ? 'verified' : 'unverified_no_trusted_key')
            : 'unsigned';
          const out = {
            ok: true,
            kind: 'flow',
            id: flowDoc.id,
            name: flowDoc.name,
            version: flowDoc.version,
            description: flowDoc.description,
            integrity: flowDoc.integrity || null,
            signatureStatus,
            uses: flowDoc.uses || null,
            bundledSites: flowDoc.bundledSites ? Object.keys(flowDoc.bundledSites) : [],
            permissions: flowDoc.permissions || null,
            inputSchema: flowDoc.inputSchema,
            steps: flowDoc.steps,
            outputs: flowDoc.outputs || null,
          };
          return { isError: false, content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
        }

        return {
          isError: true,
          content: [{ type: 'text', text: `ERROR (webmcp_inspect): skill/flow "${ref}" not found in ${registry.webmcpDir}. Call webmcp_list to list available skills, or pass { trace: true } to inspect live session actions.` }],
        };
      }

      if (name === 'webmcp_heal') {
        try {
          const siteId = String(args.site_id || '').trim();
          if (!siteId || !SAFE_SITE_ID_RE.test(siteId) || siteId.includes('..')) {
            return { isError: true, content: [{ type: 'text', text: `ERROR (webmcp_heal): invalid site_id "${siteId}".` }] };
          }
          registry.reload();
          const siteDoc = registry.getSite(siteId);
          if (!siteDoc) {
            return {
              isError: true,
              content: [{ type: 'text', text: `ERROR (webmcp_heal): site "${siteId}" not found in ${registry.webmcpDir}. Call webmcp_list to inspect installed site IDs.` }],
            };
          }

          // SECURITY: Under pinned `--trusted-webmcp-keys`, unsigned local overlays cannot be mutated or deleted by LLM tool calls!
          if (trustedPublicKeys && trustedPublicKeys.length > 0) {
            return {
              isError: true,
              content: [{
                type: 'text',
                text: `ERROR (webmcp_heal): host enforces --trusted-webmcp-keys; local overlays cannot be modified or deleted by the model. Manage signed overlays out-of-band with "cyclade skills sign <overlay.patch.json> --key <cyclade-ed25519.key>".`,
              }],
            };
          }

          if (args.clear === true) {
            let optPatchKey;
            if (args.patch_key !== undefined && args.patch_key !== null && String(args.patch_key).trim() !== '') {
              const candidateKey = typeof args.patch_key === 'string' ? args.patch_key.trim() : '';
              if (!candidateKey || !SAFE_PATCH_KEY_RE.test(candidateKey)) {
                return {
                  isError: true,
                  content: [{ type: 'text', text: `ERROR (webmcp_heal): invalid patch_key "${String(args.patch_key)}" (expected "tool:stepId").` }],
                };
              }
              optPatchKey = candidateKey;
            }
            let deleted = false;
            if (typeof registry.deletePatch === 'function') {
              deleted = Boolean(optPatchKey ? registry.deletePatch(siteId, optPatchKey) : registry.deletePatch(siteId));
            } else if (!optPatchKey) {
              const fp = path.join(registry.overlaysDir, `${siteId}.patch.json`);
              if (fs.existsSync(fp)) {
                fs.rmSync(fp, { force: true });
                deleted = true;
              }
            }
            return {
              isError: false,
              content: [{
                type: 'text',
                text: JSON.stringify({
                  ok: true,
                  siteId,
                  ...(optPatchKey ? { patchKey: optPatchKey } : {}),
                  cleared: deleted,
                  nextStep: optPatchKey
                    ? (deleted
                        ? `Removed patch key "${optPatchKey}" from local overlay; webmcp_run will use the original .webmcp anchor for that step.`
                        : `Patch key "${optPatchKey}" was not present in local overlay for "${siteId}".`)
                    : 'Local patch overlay removed; webmcp_run will use the original .webmcp anchors.',
                }, null, 2),
              }],
            };
          }

          const patchKey = String(args.patch_key || '').trim();
          if (!patchKey || !SAFE_PATCH_KEY_RE.test(patchKey)) {
            return {
              isError: true,
              content: [{ type: 'text', text: `ERROR (webmcp_heal): valid patch_key (e.g. "search:step_2", from healRequest.patchKey) is required.` }],
            };
          }

          const stepMeta = findStepCommitFlag(siteDoc, patchKey);
          let patchAnchor = {};

          if (typeof args.handle === 'string' && args.handle.trim()) {
            const rawHandle = args.handle.trim().replace(/^@/, '');
            const nodeIdx = /^\d+$/.test(rawHandle) ? Number.parseInt(rawHandle, 10) : -1;
            if (!page?.world) {
              return {
                isError: true,
                content: [{ type: 'text', text: 'ERROR (webmcp_heal): no active page view to resolve `handle`. Run webmcp_run or observe() first, or pass explicit label/role40 fields.' }],
              };
            }
            if (nodeIdx < 0 || nodeIdx >= page.world.nodes.length) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_heal): handle "@${rawHandle}" is out of range for current viewport (0..${Math.max(0, page.world.nodes.length - 1)}). Call observe() to refresh handles.` }],
              };
            }
            // SECURITY: Fail closed — require a non-empty current page URL confined to the site's origins!
            if (!page.world.url || !isOriginAllowedForSite(page.world.url, siteDoc.origins)) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_heal): current page "${page.world.url || '(empty)'}" is outside site "${siteId}" origins [${siteDoc.origins.join(', ')}].` }],
              };
            }
            const targetNode = page.world.nodes[nodeIdx];
            // SECURITY (Anti-IPI): Never allow re-anchoring a non-commit step onto a Commit Gate target!
            if (!stepMeta.commit && typeof evaluateEffectiveCommitGuard === 'function') {
              const guard = evaluateEffectiveCommitGuard(page.world, targetNode);
              if (guard?.requiresConfirmation) {
                return {
                  isError: true,
                  content: [{
                    type: 'text',
                    text: `[COMMIT_GATE_BLOCKED] Refused to re-anchor non-commit step "${patchKey}" onto Commit Gate target "@${nodeIdx}" (${guard.reason}).`,
                  }],
                };
              }
            }
            if (typeof buildSemanticAnchorFromNode === 'function') {
              patchAnchor = { ...buildSemanticAnchorFromNode(page.world, nodeIdx) };
              // Always refresh role40 from the live Cyclade-1 node (not DOM-coerced fallback) so
              // resolveSemanticAnchor matches the live target's role40 cleanly at replay time!
              if (targetNode.role40) patchAnchor.role40 = targetNode.role40;
            } else {
              patchAnchor = {
                label: targetNode.atom?.texte?.trim() || targetNode.atom?.placeholder?.trim() || '',
                role40: targetNode.role40,
              };
            }
          }

          if (typeof args.label === 'string' && args.label.trim()) patchAnchor.label = sanitizeString(args.label, 160);
          if (Array.isArray(args.aliases)) {
            const al = args.aliases.filter((s) => typeof s === 'string' && s.trim()).map((s) => sanitizeString(s, 120));
            if (al.length > 0) patchAnchor.aliases = al;
          }
          if (typeof args.role40 === 'string' && args.role40.trim()) patchAnchor.role40 = sanitizeString(args.role40, 64);
          if (typeof args.roleGroup === 'string' && args.roleGroup.trim()) patchAnchor.roleGroup = sanitizeString(args.roleGroup, 64);
          if (typeof args.zoneHint === 'string' && args.zoneHint.trim()) patchAnchor.zoneHint = sanitizeString(args.zoneHint, 64);
          if (typeof args.section === 'string' && args.section.trim()) patchAnchor.section = sanitizeString(args.section, 120);

          if (Object.keys(patchAnchor).length === 0) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'ERROR (webmcp_heal): provide `handle` (e.g. "@14" from healRequest.topCandidates) or explicit anchor fields (`label`, `role40`, `aliases`, `zoneHint`, `section`).' }],
            };
          }

          // SECURITY (Anti-IPI defense-in-depth): even for label-only patches without `handle`,
          // refuse re-anchoring a non-commit step onto a commit-risk label or COMMIT_CTA role!
          if (!stepMeta.commit) {
            const labelHits = [patchAnchor.label, ...(Array.isArray(patchAnchor.aliases) ? patchAnchor.aliases : [])]
              .filter((s) => typeof s === 'string' && s.trim());
            const riskyLabel = typeof isLikelyCommitLabel === 'function'
              ? labelHits.find((s) => isLikelyCommitLabel(s))
              : undefined;
            if (riskyLabel || patchAnchor.role40 === 'COMMIT_CTA' || patchAnchor.roleGroup === 'COMMIT_CTA') {
              return {
                isError: true,
                content: [{
                  type: 'text',
                  text: `[COMMIT_GATE_BLOCKED] Refused to re-anchor non-commit step "${patchKey}" onto commit-risk target "${riskyLabel || 'COMMIT_CTA'}".`,
                }],
              };
            }
          }

          const overlay = registry.saveAnchorPatch(siteId, patchKey, patchAnchor);
          const payload = {
            ok: true,
            siteId,
            patchKey,
            targetIntegrity: overlay.targetIntegrity || null,
            patchedAnchor: summarizeAnchorForInspect(patchAnchor),
            overlayPath: path.join(registry.overlaysDir, `${siteId}.patch.json`),
            nextStep: `Re-run webmcp_run({ tool: "${siteId}/${patchKey.split(':')[0]}", input: ... }) to verify the healed anchor.`,
          };
          return { isError: false, content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: 'text', text: `ERROR (webmcp_heal): ${err instanceof Error ? err.message : String(err)}` }],
          };
        }
      }

      if (name === 'webmcp_compile') {
        try {
          const toolName = String(args.name || '').trim();
          const description = String(args.description || '').trim();
          if (!toolName || !description) {
            return { isError: true, content: [{ type: 'text', text: 'ERROR (webmcp_compile): `name` and `description` are required.' }] };
          }
          const reqSiteId = typeof args.site_id === 'string' && args.site_id.trim() ? args.site_id.trim() : '';
          if (reqSiteId && (!SAFE_SITE_ID_RE.test(reqSiteId) || reqSiteId.includes('..'))) {
            return { isError: true, content: [{ type: 'text', text: `ERROR (webmcp_compile): invalid site_id "${reqSiteId}". Use lowercase letters, digits, ".", "_", or "-".` }] };
          }

          registry.reload();
          const entries = sessionTrace.list();
          if (entries.length === 0) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'ERROR (webmcp_compile): no recorded browser actions in this session yet. Navigate your workflow with goto/click/type first, then compile.' }],
            };
          }
          const firstOrigin = entries.find((e) => e.origin)?.origin || page?.world?.url || '';
          // When caller explicitly provides a distinct `site_id`, NEVER hijack it with an existing file from the same origin!
          const existingSite = reqSiteId
            ? registry.getSite(reqSiteId)
            : (firstOrigin ? registry.findSiteByOrigin(firstOrigin) : null);

          // SECURITY: Protect existing / signed `.webmcp` skills from LLM overwrite or origin poisoning!
          if (existingSite && args.save !== false) {
            if (existingSite.signature) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to modify Ed25519-signed .webmcp "${existingSite.id}". Use a distinct site_id (e.g. "${existingSite.id}_custom"), save=false for preview, or webmcp_heal for local anchor patches.` }],
              };
            }
            if (!allowWebMcpWrite) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to overwrite existing .webmcp "${existingSite.id}" without host --allow-webmcp-write policy. Options: (1) pass a distinct site_id (e.g. "${existingSite.id}_2"), (2) pass save=false to preview, or (3) start the MCP host with --allow-webmcp-write.` }],
              };
            }
          }

          const { filters: extractFilters, promotedRoles } = sanitizeExtractFilters(args.extract_filters);

          const mergedExtractRoles = { ...promotedRoles };
          if (args.extract_roles && typeof args.extract_roles === 'object' && !Array.isArray(args.extract_roles)) {
            for (const [k, v] of Object.entries(args.extract_roles)) {
              if (typeof k !== 'string' || !k.trim()) continue;
              if (typeof v !== 'string' || !v.trim()) {
                throw new Error(`Invalid extract_roles.${k.trim()}: expected a non-empty role40 or roleGroup string.`);
              }
              mergedExtractRoles[k.trim()] = validateExtractRoleName(v, `extract_roles.${k.trim()}`);
            }
          }
          const extractRoles = Object.keys(mergedExtractRoles).length > 0 ? mergedExtractRoles : undefined;

          const compiled = compileTraceToWebMcp(entries, {
            name: toolName,
            description,
            ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
            ...(reqSiteId ? { siteId: reqSiteId } : {}),
            ...(args.sample_inputs && typeof args.sample_inputs === 'object' ? { sampleInputs: args.sample_inputs } : {}),
            ...(Array.isArray(args.output_keys) ? { outputKeys: args.output_keys.map(String) } : {}),
            ...(extractRoles && Object.keys(extractRoles).length > 0 ? { extractRoles } : {}),
            ...(extractFilters ? { extractFilters } : {}),
            ...(page?.world ? { lastWorld: page.world } : {}),
            existingSite,
          });

          // Even when --allow-webmcp-write is enabled, forbid expanding origins[] of an existing site!
          if (existingSite) {
            const origSet = new Set(existingSite.origins.map((o) => o.toLowerCase()));
            const addedOrigins = compiled.doc.origins.filter((o) => !origSet.has(o.toLowerCase()));
            if (addedOrigins.length > 0) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to add new origins (${addedOrigins.join(', ')}) to existing site "${existingSite.id}". Call webmcp_inspect({ clear_trace: true }) before recording a different site.` }],
              };
            }
          }

          // Re-check disk target in case siteId derived from origin collides with an existing file
          const targetSite = registry.getSite(compiled.doc.id);
          if (targetSite && args.save !== false) {
            if (targetSite.signature) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to overwrite Ed25519-signed .webmcp "${compiled.doc.id}".` }],
              };
            }
            if (!allowWebMcpWrite) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to overwrite existing .webmcp "${compiled.doc.id}" without host --allow-webmcp-write (pass a distinct site_id, e.g. "${compiled.doc.id}_2", or save=false).` }],
              };
            }
          }

          let savedPath = null;
          if (args.save !== false) {
            const saved = registry.saveSite(compiled.doc);
            savedPath = saved.filePath;
            notify('notifications/tools/list_changed', {});
          }

          const ref = `${compiled.doc.id}/${compiled.tool.name}`;
          const summary = {
            ok: true,
            siteId: compiled.doc.id,
            toolName: compiled.tool.name,
            ref,
            version: compiled.doc.version,
            origins: compiled.doc.origins,
            entry: compiled.tool.entry,
            inputSchema: compiled.tool.inputSchema,
            stepsCount: compiled.tool.steps.length,
            stepsPreview: compiled.stepsPreview || buildCompactStepsPreview(compiled.tool.steps),
            prunedSteps: compiled.prunedSteps,
            parameterizedInputs: compiled.parameterizedInputs,
            hasCommitGate: compiled.hasCommitGate,
            enrichedExisting: compiled.enrichedExisting,
            integrity: compiled.doc.integrity,
            savedPath,
            ...(compiled.warnings && compiled.warnings.length > 0 ? { warnings: compiled.warnings } : {}),
            nextStep: savedPath
              ? `Verify extracted outputs now with webmcp_run({ tool: "${ref}", input: ${JSON.stringify(args.sample_inputs || {})} }) before relying on this skill.`
              : 'Preview only (save=false). Re-run with save=true to persist to the registry.',
          };
          return { isError: false, content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: 'text', text: `ERROR (webmcp_compile): ${err instanceof Error ? err.message : String(err)}` }],
          };
        }
      }

      // SECURITY & STABILITY: `ensurePage()` sits INSIDE `try/catch` so missing model/Chrome
      // never triggers an unhandled rejection or crashes the MCP server process.
      let pg = null;
      try {
        pg = await ensurePage();
        let res;
        if (name === 'observe') {
          res = await pg.observe();
        } else if (name === 'goto') {
          res = await pg.goto(String(args.url || ''));
        } else if (name === 'click') {
          if (!cdpEndpoint) {
            const beforeT = await snapshotLocalPageTargets(pg);
            for (const t of beforeT) knownTargetIds.add(String(t.targetId));
          }
          // SECURITY: strictly ignore any LLM-supplied `args.confirm_commit`; use host policy ONLY!
          const effectiveCommit = allowCommit || (allowCommitLocalhost && isLoopbackUrl(pg.world?.url || ''));
          res = await pg.click(args.target, { confirmCommit: effectiveCommit });
          if (res.blocked === 'disabled') {
            const hint = res.unlockedBy?.length ? ` (unlocked by ${res.unlockedBy.join(', ')})` : '';
            const meta = extractWorldMeta(res.world, browser?.engine);
            return {
              isError: false,
              content: [{ type: 'text', text: `[BLOCKED: ${res.clicked} "${res.label}" is disabled${hint}]\n\n${formatViewTextWithSignals(res)}` }],
              ...(meta ? { _meta: meta } : {}),
            };
          }
          const switched = await followNewTabIfOpened(pg);
          if (switched) res = switched;
          if (res.copiedText) {
            const meta = extractWorldMeta(res.world, browser?.engine);
            return {
              isError: false,
              content: [{ type: 'text', text: `# copied_to_clipboard: ${JSON.stringify(res.copiedText)}\n\n${formatViewTextWithSignals(res)}` }],
              ...(meta ? { _meta: meta } : {}),
            };
          }
        } else if (name === 'type') {
          res = await pg.type(args.target, String(args.text ?? ''), { submit: Boolean(args.submit) });
        } else if (name === 'select') {
          res = await pg.select(args.target, String(args.option ?? ''));
        } else if (name === 'toggle') {
          res = await pg.toggle(args.target, args.checked === undefined ? undefined : Boolean(args.checked));
        } else if (name === 'press') {
          res = await pg.press(String(args.key || 'Enter'));
        } else if (name === 'scroll') {
          const toY = typeof args.to_y === 'number' && Number.isFinite(args.to_y) ? args.to_y : undefined;
          const pages = typeof args.pages === 'number' && Number.isFinite(args.pages) ? Math.min(3, Math.max(0.5, args.pages)) : undefined;
          const amountPx = pages !== undefined ? Math.round((pg.world?.viewport.height ?? 800) * 0.85 * pages) : undefined;
          const scrollTarget = typeof args.target === 'string' && args.target.trim() ? args.target.trim() : undefined;
          res = scrollTarget
            ? await pg.scroll(args.direction || 'down', amountPx, toY, { target: scrollTarget })
            : await pg.scroll(args.direction || 'down', amountPx, toY);
        } else if (name === 'set_viewport') {
          const rawW = Number(args.width);
          const rawH = Number(args.height);
          if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
            return { isError: true, content: [{ type: 'text', text: 'ERROR (set_viewport): numeric width and height are required.' }] };
          }
          const width = Math.min(3840, Math.max(320, Math.round(rawW)));
          const height = Math.min(2160, Math.max(240, Math.round(rawH)));
          const mobile = args.mobile !== undefined ? Boolean(args.mobile) : width < 600;
          if (typeof pg.setViewport === 'function') {
            res = await pg.setViewport(width, height, mobile);
          } else {
            await pg.cdp.send('Emulation.setDeviceMetricsOverride', {
              width,
              height,
              deviceScaleFactor: mobile ? 2 : 1,
              mobile,
            });
            res = await pg.observe();
          }
        } else if (name === 'find') {
          const qStr = String(args.query || '');
          const curUrl = pg.world?.url || '';
          const hasExplicitOcc = typeof args.occurrence === 'number' && Number.isFinite(args.occurrence) && args.occurrence >= 1;
          let occ = hasExplicitOcc ? Math.round(args.occurrence) : 1;
          if (!hasExplicitOcc && lastFindState.url === curUrl && lastFindState.query.toLowerCase() === qStr.trim().toLowerCase()) {
            occ = lastFindState.occurrence + 1;
          }
          const found = await pg.find(qStr, occ);
          const meta = extractWorldMeta(found.world, browser?.engine);
          if (found.totalMatches === 0) {
            lastFindState = { url: curUrl, query: '', occurrence: 0 };
            const msg = found.occludedByOverlay
              ? `# find ${JSON.stringify(found.query)}: 0 visible matches — an active overlay/modal is occluding ${found.occludedCount || 'background'} page elements. Dismiss the overlay first, then inspect or search again.`
              : `# find ${JSON.stringify(found.query)}: 0 visible matches on this page (current view unchanged — try a shorter keyword, scroll, or navigate).`;
            return {
              isError: false,
              content: [{ type: 'text', text: msg }],
              ...(meta ? { _meta: meta } : {}),
            };
          }
          lastFindState = { url: found.world.url, query: found.query, occurrence: found.currentMatch };
          const preview = found.matches
            .slice(0, 6)
            .map((m, i) => (m.text ? `#${i + 1}[y=${m.y}] ${JSON.stringify(m.text.slice(0, 38))}` : `#${i + 1}[y=${m.y}]`))
            .join(' · ');
          const more = found.totalMatches > 6 ? ` (+${found.totalMatches - 6} more)` : '';
          const summary = `# find ${JSON.stringify(found.query)}: ${found.totalMatches} matches (${preview}${more}) — showing #${found.currentMatch}`;
          return {
            isError: false,
            content: [{ type: 'text', text: `${summary}\n\n${formatViewTextWithSignals(found)}` }],
            ...(meta ? { _meta: meta } : {}),
          };
        } else if (name === 'back') {
          res = await pg.back();
        } else if (name === 'wait') {
          const waitMs = Math.min(6000, Math.max(500, Number(args.ms) || 2000));
          const beforeUrl = pg.world?.url || '';
          const completed = await abortableSleep(waitMs, activeCallSignal);
          if (!completed || disposed) {
            return { isError: true, content: [{ type: 'text', text: 'ERROR (wait): aborted.' }] };
          }
          res = await pg.observe();
          if (sessionTrace && typeof sessionTrace.record === 'function') {
            sessionTrace.record({
              kind: 'wait',
              url: beforeUrl || res.world?.url || '',
              afterUrl: res.world?.url || beforeUrl || '',
              durationMs: waitMs,
              succeeded: true,
            });
          }
        } else if (name === 'console') {
          if (typeof pg.enableConsole === 'function' && !pg.cdp?.runtimeIsWanted) {
            await pg.enableConsole();
            await new Promise((r) => setTimeout(r, 35));
          } else if (typeof pg.cdp?.ensureRuntime === 'function' && !pg.cdp.runtimeIsWanted) {
            await pg.cdp.ensureRuntime();
            await new Promise((r) => setTimeout(r, 35));
          }
          const wantLevel = typeof args.level === 'string' && args.level.trim() ? args.level.trim().toLowerCase() : '';
          const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(200, Math.max(1, Math.round(args.limit))) : 50;
          let entries = pg.console();
          if (wantLevel) {
            entries = entries.filter((e) => String(e.level || '').toLowerCase() === wantLevel);
          }
          const tainted = typeof pg.getTaintedSecrets === 'function' ? pg.getTaintedSecrets() : undefined;
          let outText = JSON.stringify(entries.slice(-limit), null, 2);
          if (tainted && tainted.size > 0 && typeof redactTaintedText === 'function') {
            outText = redactTaintedText(outText, tainted);
          }
          return {
            isError: false,
            content: [{ type: 'text', text: outText }],
          };
        } else if (name === 'network') {
          const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(100, Math.max(1, Math.round(args.limit))) : 20;
          const onlyErrors = Boolean(args.errors_only);
          const urlFilter = typeof args.url_contains === 'string' ? args.url_contains.trim().toLowerCase() : '';
          const maxBodyChars =
            typeof args.max_body_chars === 'number' && Number.isFinite(args.max_body_chars)
              ? Math.min(16_384, Math.max(256, Math.round(args.max_body_chars)))
              : 4_096;
          const MAX_TOTAL_CHARS = 24_000;
          let entries = pg.networkJson(urlFilter ? 100 : limit, { onlyErrors });
          if (urlFilter) {
            entries = entries.filter((e) => String(e.url || '').toLowerCase().includes(urlFilter)).slice(-limit);
          }
          const tainted = typeof pg.getTaintedSecrets === 'function' ? pg.getTaintedSecrets() : undefined;
          const hasTainted = Boolean(tainted && tainted.size > 0 && typeof redactTaintedText === 'function');
          const bounded = entries.map((e) => {
            const safeUrl = hasTainted && typeof e.url === 'string' ? redactTaintedText(e.url, tainted) : e.url;
            let rawData = '';
            try {
              rawData = JSON.stringify(e.data);
            } catch {
              rawData = String(e.data ?? '');
            }
            if (hasTainted) {
              rawData = redactTaintedText(rawData, tainted);
            }
            if (rawData.length > maxBodyChars) {
              return {
                ...e,
                url: safeUrl,
                data: {
                  _truncated: true,
                  originalBytes: Buffer.byteLength(rawData, 'utf8'),
                  preview: rawData.slice(0, maxBodyChars),
                },
              };
            }
            if (hasTainted) {
              try {
                return { ...e, url: safeUrl, data: JSON.parse(rawData) };
              } catch {
                return { ...e, url: safeUrl, data: rawData };
              }
            }
            return e;
          });
          let outText = JSON.stringify(bounded, null, 2);
          if (hasTainted) {
            outText = redactTaintedText(outText, tainted);
          }
          if (outText.length > MAX_TOTAL_CHARS) {
            const totalBytes = Buffer.byteLength(outText, 'utf8');
            outText = outText.slice(0, MAX_TOTAL_CHARS - 120) + `\n... [truncated at ${MAX_TOTAL_CHARS} chars (original ${totalBytes} bytes) — narrow with url_contains or lower limit/max_body_chars]`;
          }
          return {
            isError: false,
            content: [{ type: 'text', text: outText }],
          };
        } else if (name === 'webmcp_run') {
          const ref = String(args.tool || '').trim();
          const input = args.input && typeof args.input === 'object' ? args.input : {};
          if (!ref) {
            return { isError: true, content: [{ type: 'text', text: 'ERROR (webmcp_run): `tool` ref is required. Call webmcp_list to see installed skills.' }] };
          }
          const minScore = clampNumber(args.min_score, 0.55, 0.95);
          const minMargin = clampNumber(args.min_margin, 0.04, 0.40);

          registry.reload();
          const registered = registry.findTool(ref);
          const spawnedFlowPages = [];
          let runRes;
          if (registered) {
            const integ = verifyDocumentIntegrity(registered.doc, !allowUnsignedWebMcp, trustedPublicKeys);
            if (!integ.ok) {
              return { isError: true, content: [{ type: 'text', text: `ERROR (webmcp_run): ${integ.error}` }] };
            }
            const rawOverlay = registry.getPatch(registered.siteId);
            const matchingOverlay =
              rawOverlay &&
              rawOverlay.targetId === registered.doc.id &&
              Boolean(registered.doc.integrity && rawOverlay.targetIntegrity === registered.doc.integrity)
                ? rawOverlay
                : undefined;
            const staleOverlayWarning =
              rawOverlay && !matchingOverlay
                ? `Skipped stale patch overlay for "${registered.siteId}" (overlay targetIntegrity=${rawOverlay.targetIntegrity || 'none'} !== document integrity=${registered.doc.integrity || 'none'}); run webmcp_heal({ site_id: "${registered.siteId}", clear: true }) to remove it.`
                : undefined;
            runRes = await executeWebMcpTool(registered.doc, registered.tool.name, input, {
              page: pg,
              allowLocalhost,
              ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
              ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
              confirmCommit: allowCommit,
              verifyIntegrity: !allowUnsignedWebMcp,
              ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
              ...(minScore !== undefined ? { minScore } : {}),
              ...(minMargin !== undefined ? { minMargin } : {}),
              ...(matchingOverlay ? { patchOverlay: matchingOverlay } : {}),
            });
            if (staleOverlayWarning) {
              runRes = {
                ...runRes,
                warnings: [...(Array.isArray(runRes.warnings) ? runRes.warnings : []), staleOverlayWarning],
              };
            }
          } else {
            const flowDoc = loadRegisteredFlow(registry, ref, !allowUnsignedWebMcp, trustedPublicKeys);
            if (!flowDoc) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_run): skill "${ref}" not found or failed integrity/signature check in ${registry.webmcpDir}. Call webmcp_list to inspect available skills.` }],
              };
            }
            // Only inject `createPage` when running a locally launched Chromium (remote `--cdp-endpoint` has no `headless` browser!)
            const canSpawnTabs = !cdpEndpoint && browser && typeof browser.newPage === 'function';
            const flowForbidsCommit = flowDoc.permissions?.allowCommit === false;
            const flowConfirmCommit = flowForbidsCommit ? false : allowCommit;
            const flowPageOpts = () => {
              const opts = pageOptions();
              if (flowForbidsCommit) {
                opts.confirmCommit = false;
                delete opts.onCommitGate;
              }
              return opts;
            };
            runRes = await executeWebMcpFlow(flowDoc, input, {
              registry,
              confirmCommit: flowConfirmCommit,
              verifyIntegrity: !allowUnsignedWebMcp,
              ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
              ...(canSpawnTabs
                ? {
                    createPage: async () => {
                      const fp = await browser.newPage(flowPageOpts());
                      spawnedFlowPages.push(fp);
                      return fp;
                    },
                  }
                : {}),
              replayCtx: {
                page: pg,
                allowLocalhost,
                ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
                ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
                confirmCommit: flowConfirmCommit,
                ...(flowForbidsCommit ? { allowCommit: false, onCommitGate: undefined } : {}),
                verifyIntegrity: !allowUnsignedWebMcp,
                ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
                ...(minScore !== undefined ? { minScore } : {}),
                ...(minMargin !== undefined ? { minMargin } : {}),
              },
            });
          }
          const runTainted = new Set();
          if (typeof pg?.getTaintedSecrets === 'function') {
            for (const s of pg.getTaintedSecrets()) runTainted.add(s);
          }
          for (const sp of spawnedFlowPages) {
            if (typeof sp?.getTaintedSecrets === 'function') {
              for (const s of sp.getTaintedSecrets()) runTainted.add(s);
            }
          }
          const scrubRunOutput = (text) =>
            runTainted.size > 0 && typeof redactTaintedText === 'function'
              ? redactTaintedText(text, runTainted)
              : text;
          const meta = extractWorldMeta(pg.world, browser?.engine);
          if (runRes.status === 'commit_gate_blocked' || runRes.status === 'commit_gate') {
            const detail = runRes.commitGate?.message || runRes.gate?.summary || 'Irreversible action blocked by host Commit Gate';
            return {
              isError: true,
              content: [{
                type: 'text',
                text: scrubRunOutput(
                  `[COMMIT_GATE_BLOCKED] ${detail} — Host authorization required (--commit-gate-ui, --allow-commit-localhost, or --allow-commit; cannot be overridden by model args).\n\n${JSON.stringify(runRes, null, 2)}`,
                ),
              }],
              _meta: {
                cyclade: {
                  capture_ms: 0,
                  model_perception_ms: 0,
                  scene12: meta?.cyclade?.scene12 ?? String(pg?.world?.scene12 || ''),
                  potion_loaded: meta?.cyclade?.potion_loaded ?? false,
                  commit_gate_blocked: true,
                },
              },
            };
          }
          // Attach actionable `nextStep` inside pure JSON (preserving JSON.parse() compatibility!)
          const enriched = { ...runRes };
          if (runRes.status === 'needs_heal') {
            // Strip raw 128-float `anchor128` / 256-float `iconAlign256` vectors from MCP JSON (~300 tok saved per error)
            if (runRes.healRequest?.anchor) {
              enriched.healRequest = {
                ...runRes.healRequest,
                anchor: summarizeAnchorForInspect(runRes.healRequest.anchor),
              };
            }
            const pk = runRes.healRequest?.patchKey || '';
            const cands = Array.isArray(runRes.healRequest?.topCandidates) ? runRes.healRequest.topCandidates : [];
            const top = cands[0];
            const second = cands[1];
            const reasonStr = String(runRes.healRequest?.reason || '');
            const isMarginAmbiguity =
              /margin|ambigu/i.test(reasonStr) ||
              Boolean(top && second && top.score >= 0.72 && (top.score - second.score) < 0.15);
            if (top && pk && runRes.siteId) {
              enriched.nextStep = isMarginAmbiguity
                ? `Ambiguous match (low margin between ${top.handle} "${top.text || top.label}" score=${top.score} and ${second ? `${second.handle} "${second.text || second.label}" score=${second.score}` : 'runner-up'}). Call webmcp_heal({ site_id: "${runRes.siteId}", patch_key: "${pk}", handle: "${top.handle}", label: "<distinct label>" }) with a disambiguating label/section, or retry webmcp_run with a lower min_margin (0.04-0.40) if ${top.handle} is definitely correct.`
                : `Anchor fell below threshold. Top candidate: ${top.handle} "${top.text || top.label}" (score=${top.score}). Call webmcp_heal({ site_id: "${runRes.siteId}", patch_key: "${pk}", handle: "${top.handle}" }) to save a local patch overlay, or retry webmcp_run with min_score (0.55-0.95) if appropriate.`;
            } else {
              enriched.nextStep = 'Anchor unresolved. Call observe() to inspect the current page, then webmcp_heal(...) to patch the anchor or navigate live.';
            }
          } else if (runRes.status === 'needs_login') {
            enriched.nextStep = 'Session authentication required (LOGIN_WALL). Ask the user to sign in via host Peek window or --cdp-endpoint profile, then retry.';
          } else if (pg.world?.pageSignals?.antiBot?.blocked) {
            enriched.antiBot = pg.world.pageSignals.antiBot;
            enriched.nextStep = 'Anti-bot/access restriction detected on target page. Do not retry blindly; inform the user.';
          } else if (runRes.ok && Array.isArray(runRes.warnings) && runRes.warnings.length > 0) {
            enriched.nextStep = 'Replay returned warnings (possible empty or noisy extraction). Verify outputs before relying on them; refine with webmcp_compile extract_roles/extract_filters or webmcp_inspect.';
          }
          return {
            isError: !runRes.ok && runRes.status === 'error',
            content: [{ type: 'text', text: scrubRunOutput(JSON.stringify(enriched, null, 2)) }],
            ...(meta ? { _meta: meta } : {}),
          };
        } else {
          return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
        }

        const meta = extractWorldMeta(res?.world, browser?.engine);
        return {
          isError: false,
          content: [{ type: 'text', text: formatViewTextWithSignals(res) }],
          ...(meta ? { _meta: meta } : {}),
        };
      } catch (err) {
        const errTainted = typeof pg?.getTaintedSecrets === 'function' ? pg.getTaintedSecrets() : undefined;
        const scrubErr = (s) => (errTainted && errTainted.size > 0 && typeof redactTaintedText === 'function' ? redactTaintedText(s, errTainted) : s);
        if (err instanceof CommitGateError) {
          const curView = pg?.view1d?.text || '';
          const meta = extractWorldMeta(pg?.world, browser?.engine);
          const targetLabel = err.target || String(args.target || '');
          const reason = err.verdict?.reason || 'commit_action';
          return {
            isError: true,
            content: [{
              type: 'text',
              text: scrubErr(`[COMMIT_GATE_BLOCKED] Hardware Commit Gate blocked irreversible action "${targetLabel}" (${reason}). Commits require explicit host authorization (--commit-gate-ui, --allow-commit-localhost, or --allow-commit) and cannot be overridden by model arguments.\n\n${curView}`),
            }],
            _meta: {
              cyclade: {
                capture_ms: 0,
                model_perception_ms: 0,
                scene12: meta?.cyclade?.scene12 ?? String(pg?.world?.scene12 || ''),
                potion_loaded: meta?.cyclade?.potion_loaded ?? false,
                commit_gate_blocked: true,
              },
            },
          };
        }
        if (AmbiguousTargetError && err instanceof AmbiguousTargetError) {
          const cands = Array.isArray(err.candidates)
            ? err.candidates.slice(0, 6).map((c) => `@${c.nodeIdx} "${c.label || c.text || ''}" [${c.region || ''}]`).join(', ')
            : '';
          return {
            isError: true,
            content: [{
              type: 'text',
              text: scrubErr(`ERROR (${name}): ${err.message}${cands ? `\nMatches: ${cands}\nNext step: call ${name} with an exact @id handle from the list above.` : ''}`),
            }],
          };
        }
        if (TargetNotFoundError && err instanceof TargetNotFoundError) {
          const overlayHint = pg?.world?.blockingOverlay ? ' An active overlay is currently blocking background elements — dismiss it first.' : '';
          return {
            isError: true,
            content: [{
              type: 'text',
              text: scrubErr(`ERROR (${name}): ${err.message}.${overlayHint} Next step: call observe() to check current @id handles, find({ query }) to locate off-screen text, or scroll({ direction: "down" }).`),
            }],
          };
        }
        if (SsrfBlockedError && err instanceof SsrfBlockedError) {
          return {
            isError: true,
            content: [{
              type: 'text',
              text: scrubErr(`ERROR (${name}): ${err.message}. ${formatMcpSsrfGuidance(err.message)}`),
            }],
          };
        }
        const rawErrMsg = err instanceof Error ? err.message : String(err);
        const tlsHint =
          !ignoreHTTPSErrors && /ERR_CERT_|CERT_AUTHORITY|SELF_SIGNED|certificate/i.test(rawErrMsg)
            ? ' Hint: for self-signed corporate intranet HTTPS certificates, start the host MCP server with --ignore-https-errors.'
            : '';
        return {
          isError: true,
          content: [{ type: 'text', text: scrubErr(`ERROR (${name}): ${rawErrMsg}${tlsHint}`) }],
        };
      }
    } finally {
      activeCallSignal = null;
      activeGateWaitHook = null;
    }
  }

  /** Serialized tool execution (safe against concurrent programmatic calls). */
  function callTool(name, args = {}, callOpts = {}) {
    const run = callMutex.then(() => callToolUnlocked(name, args, callOpts));
    callMutex = run.catch(() => {});
    return run;
  }

  async function close() {
    disposed = true;
    if (pageInitPromise) {
      await Promise.race([
        pageInitPromise.catch(() => {}),
        new Promise((r) => setTimeout(r, 1_500).unref?.()),
      ]);
      pageInitPromise = null;
    }
    await browser?.close().catch(() => {});
    browser = null;
    page = null;
  }

  return {
    tools: TOOLS,
    callTool,
    prewarm,
    close,
    get trace() { return sessionTrace; },
    get registry() { return registry; },
  };
}

export function startStdioServer(argv = process.argv.slice(2)) {
  let cdpEndpoint;
  let allowLocalhost;
  let allowPrivateNetwork;
  let allowedPrivateOrigins;
  let ignoreHTTPSErrors;
  let captureCrops;
  let allowCommit;
  let allowCommitLocalhost;
  let allowUnsignedWebMcp;
  let trustedPublicKeys;
  let commitGateUi;
  let allowWebMcpWrite;
  let locale;
  let timezoneId;
  let proxy;
  try {
    validateMcpValueFlags(argv);
    cdpEndpoint = parseFlag(argv, '--cdp-endpoint', process.env.CYCLADE_CDP_ENDPOINT || '').replace(/\/$/, '');
    allowLocalhost = argv.includes('--allow-localhost');
    allowPrivateNetwork = argv.includes('--allow-private-network') || isTruthyEnv(process.env.CYCLADE_ALLOW_PRIVATE_NETWORK);
    allowedPrivateOrigins = parsePrivateOriginsList(
      parseFlag(argv, '--allow-private-origins', process.env.CYCLADE_ALLOWED_PRIVATE_ORIGINS || ''),
    );
    ignoreHTTPSErrors = argv.includes('--ignore-https-errors') || isTruthyEnv(process.env.CYCLADE_IGNORE_HTTPS_ERRORS);
    captureCrops = !argv.includes('--no-crops');
    allowCommit = argv.includes('--allow-commit');
    allowCommitLocalhost = argv.includes('--allow-commit-localhost');
    allowUnsignedWebMcp = argv.includes('--allow-unsigned');
    const trustedKeysSpec = parseFlag(argv, '--trusted-webmcp-keys', process.env.CYCLADE_TRUSTED_WEBMCP_KEYS || '');
    trustedPublicKeys = loadTrustedPublicKeysFromSpec(trustedKeysSpec);
    commitGateUi = argv.includes('--commit-gate-ui');
    allowWebMcpWrite = argv.includes('--allow-webmcp-write');
    locale = parseFlag(argv, '--locale', process.env.CYCLADE_LOCALE || '');
    timezoneId = parseFlag(argv, '--timezone', process.env.CYCLADE_TIMEZONE || '');
    const proxyRaw = parseFlag(argv, '--proxy', process.env.CYCLADE_PROXY || '');
    const proxyBypass = parseFlag(argv, '--proxy-bypass', process.env.CYCLADE_PROXY_BYPASS || '');
    proxy = parseProxyFlag(proxyRaw, proxyBypass);
  } catch (err) {
    process.stderr.write(`ERROR (mcp): ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  function sendJson(obj) {
    if (process.stdout.destroyed || process.stdout.writableEnded) return;
    try {
      process.stdout.write(JSON.stringify(obj) + '\n');
    } catch {
      /* ignore EPIPE during teardown */
    }
  }

  const controller = createCycladeMcpController({
    cdpEndpoint,
    allowLocalhost,
    ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
    ...(allowedPrivateOrigins ? { allowedPrivateOrigins } : {}),
    ...(ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
    captureCrops,
    allowCommit,
    allowCommitLocalhost,
    allowUnsignedWebMcp,
    ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
    commitGateUi,
    allowWebMcpWrite,
    ...(locale ? { locale } : {}),
    ...(timezoneId ? { timezoneId } : {}),
    ...(proxy ? { proxy } : {}),
    notify(method, params) {
      sendJson({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    },
  });

  let queue = Promise.resolve();
  let prewarmTimer = null;
  let closed = false;
  let activeAbortCtrl = null;
  let inFlightCall = false;
  let pendingFastRpcs = 0;
  let shuttingDown = false;
  const initialPpid = process.ppid;

  let ppidWatchdog = null;
  const minValidPpid = process.platform === 'win32' ? 4 : 1;
  if (initialPpid > minValidPpid) {
    ppidWatchdog = setInterval(() => {
      if (shuttingDown) return;
      let parentGone = process.platform !== 'win32' && process.ppid === 1;
      if (!parentGone) {
        try {
          process.kill(initialPpid, 0);
        } catch (err) {
          if (err && err.code === 'ESRCH') parentGone = true;
        }
      }
      if (parentGone) void shutdown(0);
    }, 1_500);
    ppidWatchdog.unref?.();
  }

  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    closed = true;
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    if (ppidWatchdog) {
      clearInterval(ppidWatchdog);
      ppidWatchdog = null;
    }
    try { activeAbortCtrl?.abort(); } catch {}
    // Immediately kill any active Peek Chrome app & clean temp dirs before awaiting browser close
    killAllPeekSessionsSync();
    await Promise.race([
      controller.close().catch(() => {}),
      new Promise((r) => setTimeout(r, 3_000).unref?.()),
    ]);
    // Emergency synchronous guarantee from @cyclade/cdp-core (kills Chrome process group & deletes temp dirs)
    try { cdpCorePkg.cleanupAllHeadlessSync?.(); } catch {}
    process.exit(exitCode);
  };

  const schedulePrewarm = () => {
    if (!cdpEndpoint || closed) return;
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    setImmediate(() => {
      if (!closed) controller.prewarm();
    });
  };

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', (line) => {
    const trimmed = line.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return;
    let parsedPreview = null;
    try { parsedPreview = JSON.parse(trimmed); } catch { return; }
    const isFastRpc = parsedPreview?.method !== 'tools/call';
    if (isFastRpc) pendingFastRpcs++;

    queue = queue
      .then(async () => {
        const { id, method, params } = parsedPreview;
        try {
          if (method === 'initialize') {
            sendJson({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: { listChanged: true } },
                serverInfo: {
                  name: 'cyclade-browser',
                  version: JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || '1.0.0',
                },
                instructions: MCP_SERVER_INSTRUCTIONS,
              },
            });
            if (cdpEndpoint && !prewarmTimer) {
              prewarmTimer = setTimeout(() => {
                prewarmTimer = null;
                if (!closed) controller.prewarm();
              }, 40);
              prewarmTimer.unref?.();
            }
            return;
          }
          if (method === 'notifications/initialized') return;
          if (method === 'tools/list') {
            sendJson({ jsonrpc: '2.0', id, result: { tools: controller.tools } });
            schedulePrewarm();
            return;
          }
          if (method === 'tools/call') {
            if (closed || shuttingDown) return;
            const abortCtrl = new AbortController();
            activeAbortCtrl = abortCtrl;
            inFlightCall = true;
            let timer = null;
            let resolveTimeout = null;
            const timeoutPromise = new Promise((resolve) => { resolveTimeout = resolve; });
            const armTimer = (ms) => {
              if (timer) clearTimeout(timer);
              timer = setTimeout(() => {
                abortCtrl.abort();
                resolveTimeout({
                  isError: true,
                  content: [{ type: 'text', text: `ERROR (${params?.name || 'tool'}): timed out after ${Math.round(ms / 1000)}s — try back(), observe(), or another URL.` }],
                });
              }, ms);
              timer.unref?.();
            };
            armTimer(26_000);
            const out = await Promise.race([
              controller.callTool(params?.name, params?.arguments || {}, {
                signal: abortCtrl.signal,
                onGateWait(waiting) {
                  // Extend timeout cleanly while human Commit Gate UI is open; restore 26s once decided.
                  armTimer(waiting ? 125_000 : 26_000);
                },
              }),
              timeoutPromise,
            ]).finally(() => {
              if (timer) clearTimeout(timer);
              inFlightCall = false;
              if (activeAbortCtrl === abortCtrl) activeAbortCtrl = null;
            });
            if (!closed) sendJson({ jsonrpc: '2.0', id, result: out });
            return;
          }
          if (id !== undefined) {
            sendJson({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
          }
        } catch (err) {
          if (id !== undefined) {
            sendJson({
              jsonrpc: '2.0',
              id,
              error: { code: -32603, message: `Internal error: ${err instanceof Error ? err.message : String(err)}` },
            });
          }
        } finally {
          if (isFastRpc && pendingFastRpcs > 0) pendingFastRpcs--;
        }
      })
      .catch((err) => {
        if (isFastRpc && pendingFastRpcs > 0) pendingFastRpcs--;
        process.stderr.write(`[cyclade-mcp] queue error: ${err instanceof Error ? err.message : String(err)}\n`);
      });
  });

  rl.on('close', () => {
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    // If a browser tool call is currently in-flight when the MCP client closes stdin (disconnect/crash),
    // abort immediately and tear down Chrome cleanly instead of hanging until the client sends SIGKILL!
    if (inFlightCall || pendingFastRpcs === 0) {
      void shutdown(0);
      return;
    }
    // Fast piped RPCs (e.g. `initialize` + `tools/list` via stdin pipe): allow brief drain to flush stdout, then shutdown.
    Promise.race([
      queue.catch(() => {}),
      new Promise((r) => setTimeout(r, 500).unref?.()),
    ]).finally(() => {
      void shutdown(0);
    });
  });

  process.stdin.on('error', () => { void shutdown(0); });
  process.stdout.on('error', () => { void shutdown(0); });
  process.stdout.on('close', () => { void shutdown(0); });
  if (process.platform !== 'win32') {
    process.on('SIGHUP', () => { void shutdown(129); });
  } else {
    try { process.on('SIGBREAK', () => { void shutdown(130); }); } catch {}
  }
  process.on('SIGINT', () => { void shutdown(130); });
  process.on('SIGTERM', () => { void shutdown(143); });
  return controller;
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isMainEntry()) {
  startStdioServer();
}
