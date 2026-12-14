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
 *   2. `followNewTabIfOpened()` strictly enforces `assertSafeNavigationUrl()` in both remote CDP
 *      and launched Chromium modes (preventing `target="_blank"` SSRF escapes).
 *   3. `webmcp_compile` NEVER overwrites signed `.webmcp` documents, NEVER adds foreign origins to
 *      an existing site, and refuses overwriting existing site files unless host `--allow-webmcp-write`
 *      is explicitly enabled. `webmcp_run` verifies SHA-256 `integrity` before replay.
 *   4. Outer MCP timeouts abort any pending `--commit-gate-ui` Peek session (`AbortSignal`),
 *      preventing late approvals from executing commits in the background.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { openPeekSession, killAllPeekSessionsSync } from './peek-window.mjs';

const require = createRequire(import.meta.url);
const {
  CycladeBrowser,
  CommitGateError,
  CausalTraceBuffer,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  WebMcpRegistry,
  executeWebMcpTool,
  executeWebMcpFlow,
  validateWebMcpDocument,
  assertSafeNavigationUrl,
  redactTaintedText,
} = require('@cyclade/engine');
const { findChromiumBinary } = require('@cyclade/cdp-core');

const SAFE_SITE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function parseFlag(argv, name, fallback = '') {
  const idx = argv.indexOf(name);
  if (idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) {
    return argv[idx + 1];
  }
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : fallback;
}

export const TOOLS = [
  {
    name: 'observe',
    description: 'Read viewport (1D).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'goto',
    description: 'Go to http(s) URL.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    name: 'click',
    description: 'Click @id or label/icon.',
    inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
  },
  {
    name: 'type',
    description: 'Type into @id/slider.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } },
      required: ['target', 'text'],
    },
  },
  {
    name: 'select',
    description: 'Select option in @id.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, option: { type: 'string' } },
      required: ['target', 'option'],
    },
  },
  {
    name: 'toggle',
    description: 'Toggle check/radio/switch.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, checked: { type: 'boolean' } },
      required: ['target'],
    },
  },
  {
    name: 'press',
    description: 'Press key (Enter/Esc/Tab).',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  },
  {
    name: 'scroll',
    description: 'Scroll dir, pages, or to_y.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
        to_y: { type: 'number' },
        pages: { type: 'number' },
      },
    },
  },
  {
    name: 'find',
    description: 'Find text, jump #occ.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, occurrence: { type: 'number' } },
      required: ['query'],
    },
  },
  {
    name: 'set_viewport',
    description: 'Resize viewport.',
    inputSchema: {
      type: 'object',
      properties: { width: { type: 'number' }, height: { type: 'number' }, mobile: { type: 'boolean' } },
      required: ['width', 'height'],
    },
  },
  {
    name: 'back',
    description: 'Go back.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'wait',
    description: 'Wait 500-6000ms.',
    inputSchema: { type: 'object', properties: { ms: { type: 'number' } } },
  },
  {
    name: 'console',
    description: 'Read console logs.',
    inputSchema: {
      type: 'object',
      properties: { level: { type: 'string' }, limit: { type: 'number' } },
    },
  },
  {
    name: 'network',
    description: 'Read JSON API responses.',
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
    description: 'List .webmcp skills.',
    inputSchema: {
      type: 'object',
      properties: { origin: { type: 'string' }, query: { type: 'string' }, limit: { type: 'number' } },
    },
  },
  {
    name: 'webmcp_run',
    description: 'Run .webmcp skill.',
    inputSchema: {
      type: 'object',
      properties: { tool: { type: 'string' }, input: { type: 'object' } },
      required: ['tool'],
    },
  },
  {
    name: 'webmcp_compile',
    description: 'Compile trace to .webmcp.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        title: { type: 'string' },
        site_id: { type: 'string' },
        sample_inputs: { type: 'object' },
        output_keys: { type: 'array', items: { type: 'string' } },
        extract_roles: { type: 'object' },
        save: { type: 'boolean' },
      },
      required: ['name', 'description'],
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
  return {
    cyclade: {
      capture_ms: Number.isFinite(captureMs) ? Math.round(captureMs * 100) / 100 : 0,
      model_perception_ms: Number.isFinite(inferMs) ? Math.round(inferMs * 100) / 100 : 0,
      scene12: String(world.scene12 || ''),
      potion_loaded: potionLoaded,
    },
  };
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

function loadTrustedPublicKeysFromSpec(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return undefined;
  const keys = [];
  for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!fs.existsSync(part)) {
      throw new Error('--trusted-webmcp-keys path not found.');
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
  return keys.length > 0 ? keys : undefined;
}

function isLoopbackUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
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
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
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

/**
 * Create a self-contained Cyclade MCP controller (usable both over stdio JSON-RPC
 * and programmatically with a host-side `onCommitGate` callback).
 */
export function createCycladeMcpController(options = {}) {
  const cdpEndpoint = String(options.cdpEndpoint || '').replace(/\/$/, '');
  const allowLocalhost = Boolean(options.allowLocalhost);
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
    try {
      const r = await fetch(`${cdpEndpoint}/json/list`);
      const arr = await r.json();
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
    if (page) return page;
    if (!pageInitPromise) {
      pageInitPromise = (async () => {
        const pOpts = pageOptions();
        if (cdpEndpoint) {
          const targets = await listRemotePageTargets();
          knownTargetIds = new Set(targets.map((t) => String(t.id || '')));
          const conn = await CycladeBrowser.connectPage(cdpEndpoint, pOpts);
          browser = conn.browser;
          page = conn.page;
          if (locale) await page.cdp.send('Emulation.setLocaleOverride', { locale }, 2000).catch(() => {});
          if (timezoneId) await page.cdp.send('Emulation.setTimezoneOverride', { timezoneId }, 2000).catch(() => {});
          if (geolocation) await page.cdp.send('Emulation.setGeolocationOverride', { accuracy: 100, ...geolocation }, 2000).catch(() => {});
        } else {
          browser = await CycladeBrowser.launch({
            headless: true,
            allowLocalhost,
            captureCrops,
            confirmCommit: allowCommit,
            ...(locale ? { locale } : {}),
            ...(timezoneId ? { timezoneId } : {}),
            ...(geolocation ? { geolocation } : {}),
            ...(proxy ? { proxy } : {}),
          });
          page = await browser.newPage(pOpts);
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
    if (page || pageInitPromise) return;
    ensurePage().catch(() => {});
  }

  /** Follow a newly opened tab (`target="_blank"`) with mandatory Anti-SSRF gating (both remote & launched Chrome). */
  async function followNewTabIfOpened(pg) {
    const curUrl = pg?.world?.url || '';
    if (cdpEndpoint && /^https?:\/\//i.test(cdpEndpoint)) {
      const targets = await listRemotePageTargets();
      const opened = targets.find((t) => t.id && !knownTargetIds.has(String(t.id)) && /^https?:\/\//i.test(String(t.url || '')));
      for (const t of targets) if (t.id) knownTargetIds.add(String(t.id));
      if (!opened) return null;
      try {
        assertSafeNavigationUrl(String(opened.url), curUrl, allowLocalhost);
      } catch {
        // SSRF blocked: never attach or leak contents of an unsafe popup target!
        await pg?.cdp?.send('Target.closeTarget', { targetId: String(opened.id) }, 1500).catch(() => {});
        return null;
      }
      try {
        const conn = await CycladeBrowser.connectPage(opened.webSocketDebuggerUrl, pageOptions());
        if (browser) await browser.close().catch(() => {});
        browser = conn.browser;
        page = conn.page;
        await page.cdp.send('Target.activateTarget', { targetId: String(opened.id) }, 1500).catch(() => {});
        await page.cdp.send('Page.bringToFront', {}, 1500).catch(() => {});
        if (locale) await page.cdp.send('Emulation.setLocaleOverride', { locale }, 2000).catch(() => {});
        if (timezoneId) await page.cdp.send('Emulation.setTimezoneOverride', { timezoneId }, 2000).catch(() => {});
        if (geolocation) await page.cdp.send('Emulation.setGeolocationOverride', { accuracy: 100, ...geolocation }, 2000).catch(() => {});
        await page.wait(600);
        return await page.observe();
      } catch {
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
      assertSafeNavigationUrl(popupUrl, curUrl, allowLocalhost);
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
          tools: items.map((t) => ({
            ref: t.ref,
            mcpName: t.mcpName,
            siteId: t.siteId,
            toolName: t.tool.name,
            description: t.tool.description,
            origins: t.origins,
            requiresAuth: Boolean(t.tool.requiresAuth),
            readOnlyHint: Boolean(t.tool.annotations?.readOnlyHint),
            destructiveHint: Boolean(t.tool.annotations?.destructiveHint),
            inputSchema: t.tool.inputSchema,
          })),
          flows: flows.map((f) => ({
            id: f.id,
            name: f.name,
            description: f.description,
            inputSchema: f.doc.inputSchema,
          })),
        };
        return { isError: false, content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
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
            return { isError: true, content: [{ type: 'text', text: `ERROR (webmcp_compile): invalid site_id "${reqSiteId}".` }] };
          }

          registry.reload();
          const entries = sessionTrace.list();
          if (entries.length === 0) {
            return { isError: true, content: [{ type: 'text', text: 'ERROR (webmcp_compile): no recorded browser actions in this session yet.' }] };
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
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to modify signed .webmcp "${existingSite.id}". Use save=false or a distinct site_id.` }],
              };
            }
            if (!allowWebMcpWrite) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to overwrite existing .webmcp "${existingSite.id}" without host --allow-webmcp-write policy (pass a distinct site_id, e.g. "${existingSite.id}_2", or save=false).` }],
              };
            }
          }

          const extractRoles =
            args.extract_roles && typeof args.extract_roles === 'object' && !Array.isArray(args.extract_roles)
              ? Object.fromEntries(
                  Object.entries(args.extract_roles)
                    .filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim())
                    .map(([k, v]) => [k.trim(), v.trim()]),
                )
              : undefined;

          const compiled = compileTraceToWebMcp(entries, {
            name: toolName,
            description,
            ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
            ...(reqSiteId ? { siteId: reqSiteId } : {}),
            ...(args.sample_inputs && typeof args.sample_inputs === 'object' ? { sampleInputs: args.sample_inputs } : {}),
            ...(Array.isArray(args.output_keys) ? { outputKeys: args.output_keys.map(String) } : {}),
            ...(extractRoles && Object.keys(extractRoles).length > 0 ? { extractRoles } : {}),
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
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to add new origins (${addedOrigins.join(', ')}) to existing site "${existingSite.id}".` }],
              };
            }
          }

          // Re-check disk target in case siteId derived from origin collides with an existing file
          const targetSite = registry.getSite(compiled.doc.id);
          if (targetSite && args.save !== false) {
            if (targetSite.signature) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to overwrite signed .webmcp "${compiled.doc.id}".` }],
              };
            }
            if (!allowWebMcpWrite) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_compile): refused to overwrite existing .webmcp "${compiled.doc.id}" without host --allow-webmcp-write.` }],
              };
            }
          }

          let savedPath = null;
          if (args.save !== false) {
            const saved = registry.saveSite(compiled.doc);
            savedPath = saved.filePath;
            notify('notifications/tools/list_changed', {});
          }

          const summary = {
            ok: true,
            siteId: compiled.doc.id,
            toolName: compiled.tool.name,
            ref: `${compiled.doc.id}/${compiled.tool.name}`,
            version: compiled.doc.version,
            origins: compiled.doc.origins,
            stepsCount: compiled.tool.steps.length,
            prunedSteps: compiled.prunedSteps,
            parameterizedInputs: compiled.parameterizedInputs,
            hasCommitGate: compiled.hasCommitGate,
            enrichedExisting: compiled.enrichedExisting,
            integrity: compiled.doc.integrity,
            savedPath,
            ...(compiled.warnings && compiled.warnings.length > 0 ? { warnings: compiled.warnings } : {}),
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
              content: [{ type: 'text', text: `[BLOCKED: ${res.clicked} "${res.label}" is disabled${hint}]\n\n${res.view1d.text}` }],
              ...(meta ? { _meta: meta } : {}),
            };
          }
          const switched = await followNewTabIfOpened(pg);
          if (switched) res = switched;
          if (res.copiedText) {
            const meta = extractWorldMeta(res.world, browser?.engine);
            return {
              isError: false,
              content: [{ type: 'text', text: `# copied_to_clipboard: ${JSON.stringify(res.copiedText)}\n\n${res.view1d.text}` }],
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
          res = await pg.scroll(args.direction || 'down', amountPx, toY);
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
            content: [{ type: 'text', text: `${summary}\n\n${found.view1d.text}` }],
            ...(meta ? { _meta: meta } : {}),
          };
        } else if (name === 'back') {
          res = await pg.back();
        } else if (name === 'wait') {
          res = await pg.wait(Math.min(6000, Math.max(500, Number(args.ms) || 2000)));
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
            return { isError: true, content: [{ type: 'text', text: 'ERROR (webmcp_run): `tool` ref is required.' }] };
          }
          registry.reload();
          const registered = registry.findTool(ref);
          let runRes;
          if (registered) {
            const integ = verifyDocumentIntegrity(registered.doc, !allowUnsignedWebMcp, trustedPublicKeys);
            if (!integ.ok) {
              return { isError: true, content: [{ type: 'text', text: `ERROR (webmcp_run): ${integ.error}` }] };
            }
            runRes = await executeWebMcpTool(registered.doc, registered.tool.name, input, {
              page: pg,
              allowLocalhost,
              confirmCommit: allowCommit,
              verifyIntegrity: !allowUnsignedWebMcp,
              ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
              patchOverlay: registry.getPatch(registered.siteId),
            });
          } else {
            const flowDoc = loadRegisteredFlow(registry, ref, !allowUnsignedWebMcp, trustedPublicKeys);
            if (!flowDoc) {
              return {
                isError: true,
                content: [{ type: 'text', text: `ERROR (webmcp_run): skill "${ref}" not found or failed integrity/signature check in ${registry.webmcpDir}. Call webmcp_list to inspect available skills.` }],
              };
            }
            runRes = await executeWebMcpFlow(flowDoc, input, {
              registry,
              confirmCommit: allowCommit,
              verifyIntegrity: !allowUnsignedWebMcp,
              ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
              ...(browser && typeof browser.newPage === 'function' ? { createPage: () => browser.newPage(pageOptions()) } : {}),
              replayCtx: {
                page: pg,
                allowLocalhost,
                confirmCommit: allowCommit,
                verifyIntegrity: !allowUnsignedWebMcp,
                ...(trustedPublicKeys ? { trustedPublicKeys } : {}),
              },
            });
          }
          const meta = extractWorldMeta(pg.world, browser?.engine);
          if (runRes.status === 'commit_gate_blocked' || runRes.status === 'commit_gate') {
            const detail = runRes.commitGate?.message || runRes.gate?.summary || 'Irreversible action blocked by host Commit Gate';
            return {
              isError: true,
              content: [{ type: 'text', text: `[COMMIT_GATE_BLOCKED] ${detail}\n\n${JSON.stringify(runRes, null, 2)}` }],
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
          return {
            isError: !runRes.ok && runRes.status === 'error',
            content: [{ type: 'text', text: JSON.stringify(runRes, null, 2) }],
            ...(meta ? { _meta: meta } : {}),
          };
        } else {
          return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] };
        }

        const meta = extractWorldMeta(res?.world, browser?.engine);
        return {
          isError: false,
          content: [{ type: 'text', text: res.view1d.text }],
          ...(meta ? { _meta: meta } : {}),
        };
      } catch (err) {
        if (err instanceof CommitGateError) {
          const curView = pg?.view1d?.text || '';
          const meta = extractWorldMeta(pg?.world, browser?.engine);
          const targetLabel = err.target || String(args.target || '');
          const reason = err.verdict?.reason || 'commit_action';
          return {
            isError: true,
            content: [{
              type: 'text',
              text: `[COMMIT_GATE_BLOCKED] Hardware Commit Gate blocked irreversible action "${targetLabel}" (${reason}). Commits require explicit host authorization (--allow-commit or host Commit Gate UI) and cannot be overridden by model arguments.\n\n${curView}`,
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
        return {
          isError: true,
          content: [{ type: 'text', text: `ERROR (${name}): ${err instanceof Error ? err.message : String(err)}` }],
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
    if (pageInitPromise) {
      await pageInitPromise.catch(() => {});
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
  const cdpEndpoint = parseFlag(argv, '--cdp-endpoint', process.env.CYCLADE_CDP_ENDPOINT || '').replace(/\/$/, '');
  const allowLocalhost = argv.includes('--allow-localhost');
  const captureCrops = !argv.includes('--no-crops');
  const allowCommit = argv.includes('--allow-commit');
  const allowCommitLocalhost = argv.includes('--allow-commit-localhost');
  const allowUnsignedWebMcp = argv.includes('--allow-unsigned');
  const trustedKeysSpec = parseFlag(argv, '--trusted-webmcp-keys', process.env.CYCLADE_TRUSTED_WEBMCP_KEYS || '');
  const trustedPublicKeys = loadTrustedPublicKeysFromSpec(trustedKeysSpec);
  const commitGateUi = argv.includes('--commit-gate-ui');
  const allowWebMcpWrite = argv.includes('--allow-webmcp-write');
  const locale = parseFlag(argv, '--locale', process.env.CYCLADE_LOCALE || '');
  const timezoneId = parseFlag(argv, '--timezone', process.env.CYCLADE_TIMEZONE || '');
  const proxyRaw = parseFlag(argv, '--proxy', process.env.CYCLADE_PROXY || '');
  const proxyBypass = parseFlag(argv, '--proxy-bypass', process.env.CYCLADE_PROXY_BYPASS || '');
  const proxy = parseProxyFlag(proxyRaw, proxyBypass);

  function sendJson(obj) {
    process.stdout.write(JSON.stringify(obj) + '\n');
  }

  const controller = createCycladeMcpController({
    cdpEndpoint,
    allowLocalhost,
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
  let shuttingDown = false;

  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    closed = true;
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    try { activeAbortCtrl?.abort(); } catch {}
    // Immediately kill any active Peek Chrome app & clean temp dirs before awaiting browser close
    killAllPeekSessionsSync();
    await Promise.race([
      controller.close().catch(() => {}),
      new Promise((r) => setTimeout(r, 1_500).unref?.()),
    ]);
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
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue
      .then(async () => {
        let req;
        try { req = JSON.parse(trimmed); } catch { return; }
        const { id, method, params } = req;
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
            const abortCtrl = new AbortController();
            activeAbortCtrl = abortCtrl;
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
        }
      })
      .catch((err) => {
        process.stderr.write(`[cyclade-mcp] queue error: ${err instanceof Error ? err.message : String(err)}\n`);
      });
  });

  rl.on('close', () => {
    closed = true;
    if (prewarmTimer) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    queue = queue.finally(() => shutdown(0));
  });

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
