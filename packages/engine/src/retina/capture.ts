/**
 * CYCLADE RETINA — Couche 1 : Capture Physique Pure du Viewport Humain.
 *
 * En une seule passe CDP parallèle (~40–80 ms), capture exactement ce qu'un œil humain
 * voit dans le navigateur (Light DOM, Shadow DOM ouvert & fermé, iframes same-origin & OOPIFs)
 * et produit les tenseurs exacts alignés bit-pour-bit avec l'entraînement de `Cyclade-1` :
 *   - `ChampPhysique` (géométrie 2D, plans Z, occlusion, CSS Color Level 4, Parité Perceptuelle) ;
 *   - `GrapheGestalt` + `TenseursGraphe` (`160-D` nœuds × `24-D` arêtes) ;
 *   - Sondes live `[160..191]` (document principal + tous les OOPIFs cross-origin) ;
 *   - Micro-crops fovéaux `32×32` (`RepFoveal-32`) + audit pixels RGB Chromium 1:1.
 */

import { performance } from 'node:perf_hooks';
import type { CdpSession } from '@cyclade/cdp-core';
import {
  KERNEL_COMPUTED_STYLES,
  extraireChampPhysique,
  sanitizePerceptualText,
  type ChampPhysique,
  type OopifSnapshotInput,
} from './physics';
import {
  construireGrapheGestalt,
  extraireTenseursGraphe,
  type GrapheGestalt,
  type TenseursGraphe,
} from './gestalt';
import {
  extractLiveFovealCropsFromPng,
  type LiveFovealCropBatch,
} from './foveal-crops';
import {
  LIVE_DOM_PROBE_LITE_EXPR,
  buildCropPrioritySetsFromProbe,
  type LiveDomPageProbeLite,
} from '../brain/cyclade1';

/** W3C WebMCP Dec 2026 / MCP tool annotations (`document.modelContext`). */
export interface NativeWebMcpAnnotations {
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
  destructiveHint?: boolean;
  untrustedContentHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface NativeWebMcpTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: NativeWebMcpAnnotations;
}

export interface RetinaFrame {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  deviceViewport: { width: number; height: number };
  scroll: { x: number; y: number; docWidth: number; docHeight: number };
  dpr: number;
  champ: ChampPhysique;
  graphe: GrapheGestalt;
  tensors: TenseursGraphe;
  liveProbe: LiveDomPageProbeLite | null;
  oopifProbes: Map<string, LiveDomPageProbeLite> | null;
  cropBatch: LiveFovealCropBatch | null;
  nativeWebMcp: NativeWebMcpTool[];
  captureMs: number;
}

export const VIEWPORT_AND_WEBMCP_EXPR = `(async () => {
  const vv = window.visualViewport;
  const nativeTools = [];
  const SAFE_TOOL_NAME_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;
  try {
    // W3C WebMCP Dec 2026 (Chrome 149-162): prioritize document.modelContext, keep deprecated navigator.modelContext strictly as fallback
    const mc = document.modelContext || navigator.modelContext;
    if (mc) {
      const rawList = typeof mc.getTools === 'function' ? mc.getTools()
        : typeof mc.listTools === 'function' ? await mc.listTools()
        : Array.isArray(mc.tools) ? mc.tools : [];
      if (Array.isArray(rawList)) {
        const ANN_KEYS = ['readOnlyHint', 'consequentialHint', 'destructiveHint', 'untrustedContentHint', 'idempotentHint', 'openWorldHint'];
        for (const t of rawList) {
          if (nativeTools.length >= 8) break;
          if (t && typeof t.name === 'string') {
            const cleanName = t.name.replace(/[\\r\\n]+/g, '').trim();
            if (!SAFE_TOOL_NAME_RE.test(cleanName)) continue;
            const rawAnn = (t.annotations && typeof t.annotations === 'object') ? t.annotations : {};
            const ann = {};
            let hasAnn = false;
            for (const k of ANN_KEYS) {
              if (typeof rawAnn[k] === 'boolean') { ann[k] = rawAnn[k]; hasAnn = true; }
              else if (typeof t[k] === 'boolean') { ann[k] = t[k]; hasAnn = true; }
            }
            nativeTools.push({
              name: cleanName,
              description: String(t.description || '').replace(/[\\r\\n]+/g, ' ').trim().slice(0, 160),
              ...(t.inputSchema && typeof t.inputSchema === 'object' ? { inputSchema: t.inputSchema } : {}),
              ...(hasAnn ? { annotations: ann } : {}),
            });
          }
        }
      }
    }
  } catch {}
  const hiddenSlottedRects = [];
  try {
    const sxSlot = window.scrollX || 0;
    const sySlot = window.scrollY || 0;
    const allEls = document.querySelectorAll('*');
    for (let i = 0; i < allEls.length && hiddenSlottedRects.length < 128; i++) {
      const el = allEls[i];
      if (!el.assignedSlot) continue;
      let cur = el.assignedSlot;
      let isHidden = false;
      for (let d = 0; cur && d < 16; d++) {
        if (cur.nodeType === 1) {
          const cs = getComputedStyle(cur);
          if (
            cs.display === 'none' ||
            cs.visibility === 'hidden' ||
            cs.visibility === 'collapse' ||
            parseFloat(cs.opacity || '1') < 0.08 ||
            cs.contentVisibility === 'hidden' ||
            /opacity\\(\\s*0(?:\\.0+)?%?\\s*\\)|contrast\\(\\s*0(?:\\.0+)?%?\\s*\\)/i.test(cs.filter || '') ||
            /inset\\(\\s*(?:50%|(?:[5-9]\\d|100)%)|circle\\(\\s*0(?:px|%)?\\b/i.test(cs.clipPath || '')
          ) {
            isHidden = true;
            break;
          }
          if ((cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden' || cs.overflow === 'clip') && cur.tagName !== 'BODY' && cur.tagName !== 'HTML') {
            const cr = cur.getBoundingClientRect();
            if (cr.width <= 2 || cr.height <= 2) {
              isHidden = true;
              break;
            }
          }
        }
        cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
      }
      if (isHidden) {
        const pushRect = (nodeEl) => {
          if (hiddenSlottedRects.length >= 128) return;
          const r = nodeEl.getBoundingClientRect();
          if (r.width >= 1 && r.height >= 1) {
            hiddenSlottedRects.push([Math.round(r.left + sxSlot), Math.round(r.top + sySlot), Math.round(r.width), Math.round(r.height)]);
          }
        };
        pushRect(el);
        const desc = el.querySelectorAll('*');
        for (let k = 0; k < desc.length && hiddenSlottedRects.length < 128; k++) pushRect(desc[k]);
      }
    }
  } catch {}
  const verifiedLoadedVideos = [];
  const hiddenPlaceholderRects = [];
  try {
    const sx0 = window.scrollX || 0;
    const sy0 = window.scrollY || 0;
    const parseCssRgba = (s) => {
      if (!s || s === 'transparent') return [0, 0, 0, 0];
      const m = String(s).match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+%?))?\\s*\\)/i);
      if (!m) return null;
      let a = 1;
      if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1];
    };
    const relLum = (c) => {
      const lin = (v) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4); };
      return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    };
    const effElBg = (el) => {
      const stack = [];
      let cur = el;
      for (let d = 0; cur && d < 12; d++) {
        if (cur.nodeType === 1) {
          const c = parseCssRgba(getComputedStyle(cur).backgroundColor);
          if (c && c[3] > 0.01) {
            stack.push(c);
            if (c[3] >= 0.99) break;
          }
        }
        cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
      }
      let bg = [255, 255, 255, 1];
      for (let i = stack.length - 1; i >= 0; i--) {
        const c = stack[i];
        const a = c[3];
        bg = [c[0] * a + bg[0] * (1 - a), c[1] * a + bg[1] * (1 - a), c[2] * a + bg[2] * (1 - a), 1];
      }
      return bg;
    };
    const walkRoot = (root, offX, offY, depth) => {
      if (!root || depth > 6) return;
      const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (el.tagName === 'VIDEO' && verifiedLoadedVideos.length < 128) {
          const lbl = (el.getAttribute('aria-label') || '').trim();
          if (lbl.length >= 2 && el.readyState >= 2 && el.videoWidth >= 64 && el.videoHeight >= 64) {
            const cs = getComputedStyle(el);
            if (cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') >= 0.2) {
              const r = el.getBoundingClientRect();
              if (r.width >= 64 && r.height >= 64) {
                verifiedLoadedVideos.push({
                  r: [Math.round(r.left + offX), Math.round(r.top + offY), Math.round(r.width), Math.round(r.height)],
                  lbl: lbl.slice(0, 400),
                });
              }
            }
          }
        } else if (
          (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
          hiddenPlaceholderRects.length < 128 &&
          el.hasAttribute('placeholder') &&
          String(el.getAttribute('placeholder') || '').trim().length > 0
        ) {
          try {
            const ecs = getComputedStyle(el);
            const pcs = getComputedStyle(el, '::placeholder');
            const elOp = parseFloat(ecs.opacity || '1');
            const phOp = parseFloat(pcs.opacity || '1');
            const phFs = parseFloat(pcs.fontSize || ecs.fontSize || '14');
            const phCol = parseCssRgba(pcs.webkitTextFillColor && pcs.webkitTextFillColor !== pcs.color ? pcs.webkitTextFillColor : pcs.color);
            const phAlpha = phCol ? phCol[3] : 1;
            const effPhAlpha = (Number.isFinite(elOp) ? elOp : 1) * (Number.isFinite(phOp) ? phOp : 1) * phAlpha;
            let phHidden =
              pcs.display === 'none' ||
              pcs.visibility === 'hidden' ||
              pcs.visibility === 'collapse' ||
              (Number.isFinite(phFs) && phFs < 6) ||
              effPhAlpha < 0.20;
            if (!phHidden && phCol && (!ecs.backgroundImage || ecs.backgroundImage === 'none')) {
              const bg = effElBg(el);
              const fgComp = [
                phCol[0] * effPhAlpha + bg[0] * (1 - effPhAlpha),
                phCol[1] * effPhAlpha + bg[1] * (1 - effPhAlpha),
                phCol[2] * effPhAlpha + bg[2] * (1 - effPhAlpha),
                1,
              ];
              const l1 = relLum(fgComp), l2 = relLum(bg);
              const cr = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
              const cd = Math.hypot(fgComp[0] - bg[0], fgComp[1] - bg[1], fgComp[2] - bg[2]) / 441.673;
              if (cr < 1.35 && cd < 0.08) phHidden = true;
            }
            if (phHidden) {
              const r = el.getBoundingClientRect();
              if (r.width >= 1 && r.height >= 1) {
                hiddenPlaceholderRects.push([Math.round(r.left + offX), Math.round(r.top + offY), Math.round(r.width), Math.round(r.height)]);
              }
            }
          } catch {}
        }
        if (el.shadowRoot) {
          walkRoot(el.shadowRoot, offX, offY, depth + 1);
        }
        if (el.tagName === 'IFRAME') {
          try {
            const idoc = el.contentDocument;
            if (idoc) {
              const ir = el.getBoundingClientRect();
              const ics = getComputedStyle(el);
              const bl = parseFloat(ics.borderLeftWidth || '0') || 0;
              const bt = parseFloat(ics.borderTopWidth || '0') || 0;
              const pl = parseFloat(ics.paddingLeft || '0') || 0;
              const pt = parseFloat(ics.paddingTop || '0') || 0;
              walkRoot(idoc, offX + ir.left + bl + pl, offY + ir.top + bt + pt, depth + 1);
            }
          } catch {}
        }
      }
    };
    walkRoot(document, sx0, sy0, 0);
  } catch {}
  return {
    vw: Math.max(1, window.innerWidth || 1280),
    vh: Math.max(1, window.innerHeight || 800),
    dpr: Number(window.devicePixelRatio) || 1,
    sx: Math.max(0, window.scrollX || 0),
    sy: Math.max(0, window.scrollY || 0),
    title: String(document.title || '').trim(),
    url: String(location.href || ''),
    devW: Math.max(1, Math.round((vv ? vv.width * vv.scale : window.innerWidth) || window.innerWidth || 1280)),
    devH: Math.max(1, Math.round((vv ? vv.height * vv.scale : window.innerHeight) || window.innerHeight || 800)),
    nativeTools,
    verifiedLoadedVideos,
    hiddenSlottedRects,
    hiddenPlaceholderRects,
  };
})()`;

interface MainIframeGeom {
  visible: boolean;
  inVp: boolean;
  fixed: boolean;
  area: number;
}

/**
 * Extrait en O(N) (< 0.2 ms) la géométrie visible de tous les `<iframe>` présents dans
 * le `DOMSnapshot` principal pour filtrer immédiatement les trackers `0×0` / cachés
 * et prioriser les modales `position: fixed` + iframes visibles dans le viewport.
 */
function indexMainIframeGeoms(
  mainSnap: unknown,
  vw: number,
  vh: number,
  scrollX: number,
  scrollY: number,
  dpr: number,
): Map<number, MainIframeGeom> {
  const out = new Map<number, MainIframeGeom>();
  if (!mainSnap || typeof mainSnap !== 'object') return out;
  const s = mainSnap as { documents?: Array<Record<string, unknown>>; strings?: string[] };
  const docs = Array.isArray(s.documents) ? s.documents : [];
  const strings = Array.isArray(s.strings) ? s.strings : [];
  if (docs.length === 0) return out;
  const strAt = (idx: unknown): string => (typeof idx === 'number' && idx >= 0 && idx < strings.length ? strings[idx] : '');

  for (let di = 0; di < docs.length; di++) {
    const doc = docs[di];
    const nodes = (doc.nodes ?? {}) as Record<string, unknown>;
    const layout = (doc.layout ?? {}) as Record<string, unknown>;
    const nodeName = Array.isArray(nodes.nodeName) ? nodes.nodeName : [];
    const parentIndex = Array.isArray(nodes.parentIndex) ? nodes.parentIndex : [];
    const backendIds = Array.isArray(nodes.backendNodeId) ? nodes.backendNodeId : [];
    const lNodeIndex = Array.isArray(layout.nodeIndex) ? layout.nodeIndex : [];
    const lBounds = Array.isArray(layout.bounds) ? layout.bounds : [];
    const lStyles = Array.isArray(layout.styles) ? layout.styles : [];

    const iframeNis: number[] = [];
    for (let ni = 0; ni < nodeName.length; ni++) {
      if (strAt(nodeName[ni]).toUpperCase() === 'IFRAME') iframeNis.push(ni);
    }
    if (iframeNis.length === 0) continue;

    let docDpr = dpr > 0 ? dpr : 1;
    if (di === 0 && lBounds.length > 0 && lNodeIndex.length > 0) {
      const n0 = typeof lNodeIndex[0] === 'number' ? (lNodeIndex[0] as number) : -1;
      const b0 = lBounds[0];
      if (n0 >= 0 && strAt(nodeName[n0]).toUpperCase() === '#DOCUMENT' && Array.isArray(b0) && b0.length >= 4) {
        const bw = Number(b0[2]) || 0;
        const bh = Number(b0[3]) || 0;
        if (bw > 0 && bh > 0 && vw > 0 && vh > 0) {
          const rx = bw / vw;
          const ry = bh / vh;
          if (rx >= 0.85 && ry >= 0.85 && rx <= 4.0 && ry <= 4.0 && Math.abs(rx - ry) < 0.08) docDpr = (rx + ry) * 0.5;
        }
      }
    }

    const niToBox = new Map<number, number>();
    for (let bi = 0; bi < lNodeIndex.length; bi++) {
      const ni = typeof lNodeIndex[bi] === 'number' ? (lNodeIndex[bi] as number) : -1;
      if (ni >= 0 && !niToBox.has(ni)) niToBox.set(ni, bi);
    }
    const styleOf = (ni: number, si: number): string => {
      const bi = niToBox.get(ni);
      if (bi === undefined) return '';
      const row = lStyles[bi];
      return Array.isArray(row) ? strAt(row[si]) : '';
    };

    for (const ni of iframeNis) {
      const bid = typeof backendIds[ni] === 'number' ? (backendIds[ni] as number) : 0;
      if (bid <= 0) continue;
      const bi = niToBox.get(ni);
      if (bi === undefined) {
        out.set(bid, { visible: false, inVp: false, fixed: false, area: 0 });
        continue;
      }
      const bb = lBounds[bi];
      if (!Array.isArray(bb) || bb.length < 4) {
        out.set(bid, { visible: false, inVp: false, fixed: false, area: 0 });
        continue;
      }
      const x = (Number(bb[0]) || 0) / docDpr;
      const y = (Number(bb[1]) || 0) / docDpr;
      const w = Math.max(0, (Number(bb[2]) || 0) / docDpr);
      const h = Math.max(0, (Number(bb[3]) || 0) / docDpr);
      const disp = styleOf(ni, 0);
      const vis = styleOf(ni, 1);
      const op = Number.parseFloat(styleOf(ni, 2) || '1');
      const visible = disp !== 'none' && vis !== 'hidden' && vis !== 'collapse' && (Number.isNaN(op) || op >= 0.05) && w >= 6 && h >= 6;
      let fixed = false;
      let cur = ni;
      for (let hop = 0; hop < 12 && cur >= 0; hop++) {
        const pos = styleOf(cur, 4);
        if (pos === 'fixed' || pos === 'sticky') { fixed = true; break; }
        const p = parentIndex[cur];
        cur = typeof p === 'number' ? p : -1;
      }
      const vx = x - scrollX;
      const vy = y - scrollY;
      const inVp = di === 0 ? vx + w > 0 && vy + h > 0 && vx < vw && vy < vh : visible;
      out.set(bid, { visible, inVp, fixed, area: w * h });
    }
  }
  return out;
}

interface TopLevelOopifOwner {
  sessionId: string;
  frameId: string;
  ownerBackendId: number;
}

async function resolveTopLevelOopifOwners(
  cdp: CdpSession,
  attached: Array<{ sessionId: string; frameId: string }>,
): Promise<Map<string, TopLevelOopifOwner>> {
  const out = new Map<string, TopLevelOopifOwner>();
  if (attached.length === 0) return out;
  const targets = attached.slice(0, 48);
  const res = await Promise.all(
    targets.map(async (o) => {
      const r = (await cdp.send('DOM.getFrameOwner', { frameId: o.frameId }, 900).catch(() => null)) as {
        backendNodeId?: number;
      } | null;
      if (r && typeof r.backendNodeId === 'number' && r.backendNodeId > 0) {
        return { sessionId: o.sessionId, frameId: o.frameId, ownerBackendId: r.backendNodeId };
      }
      return null;
    }),
  );
  for (const hit of res) {
    if (hit) out.set(hit.sessionId, hit);
  }
  return out;
}

async function captureVisibleOopifSnapshots(
  cdp: CdpSession,
  attached: Array<{ sessionId: string; frameId: string }>,
  topOwners: Map<string, TopLevelOopifOwner>,
  iframeGeoms: Map<number, MainIframeGeom>,
): Promise<OopifSnapshotInput[]> {
  if (attached.length === 0) return [];
  const targets = attached.slice(0, 48);

  type Candidate = {
    sessionId: string;
    frameId: string;
    ownerBackendId: number;
    parentSessionId: string | null;
    tier: number;
    area: number;
  };
  const visibleTop: Candidate[] = [];
  const unresolved: Array<{ sessionId: string; frameId: string }> = [];

  for (const o of targets) {
    const hit = topOwners.get(o.sessionId);
    if (!hit) {
      unresolved.push(o);
      continue;
    }
    const geom = iframeGeoms.get(hit.ownerBackendId);
    // Ignorer immédiatement tout tracker / pixel `0×0` ou `display: none` connu du snapshot principal !
    if (geom && !geom.visible) continue;
    const tier = geom ? (geom.fixed && geom.inVp ? 3 : geom.inVp ? 2 : 1) : 1;
    visibleTop.push({
      sessionId: hit.sessionId,
      frameId: hit.frameId,
      ownerBackendId: hit.ownerBackendId,
      parentSessionId: null,
      tier,
      area: geom?.area ?? 0,
    });
  }

  // Trier par priorité perceptuelle : modale `fixed` dans le viewport > iframe dans le viewport > plus grande surface
  visibleTop.sort((a, b) => b.tier - a.tier || b.area - a.area);
  const selectedTop = visibleTop.slice(0, 12);

  // Résoudre d'éventuels OOPIFs imbriqués (profondeur 1..2) uniquement sous les parents OOPIF visibles retenus
  const selectedAll: Candidate[] = [...selectedTop];
  let remaining = unresolved;
  let frontier = selectedTop.map((x) => x.sessionId);
  const resolvedSids = new Set(selectedAll.map((x) => x.sessionId));

  for (let depth = 1; depth < 3 && remaining.length > 0 && frontier.length > 0 && selectedAll.length < 12; depth++) {
    const stillPending: typeof remaining = [];
    const nextFrontier: string[] = [];
    const checks = await Promise.all(
      remaining.map(async (o) => {
        for (const parentSid of frontier) {
          if (parentSid === o.sessionId) continue;
          const r = (await cdp.sendTo(parentSid, 'DOM.getFrameOwner', { frameId: o.frameId }, 900).catch(() => null)) as {
            backendNodeId?: number;
          } | null;
          if (r && typeof r.backendNodeId === 'number' && r.backendNodeId > 0) {
            return { o, ownerBackendId: r.backendNodeId, parentSessionId: parentSid };
          }
        }
        return null;
      }),
    );
    for (let i = 0; i < remaining.length; i++) {
      const hit = checks[i];
      if (hit && !resolvedSids.has(hit.o.sessionId) && selectedAll.length < 12) {
        resolvedSids.add(hit.o.sessionId);
        selectedAll.push({
          sessionId: hit.o.sessionId,
          frameId: hit.o.frameId,
          ownerBackendId: hit.ownerBackendId,
          parentSessionId: hit.parentSessionId,
          tier: 1,
          area: 0,
        });
        nextFrontier.push(hit.o.sessionId);
      } else {
        stillPending.push(remaining[i]);
      }
    }
    remaining = stillPending;
    frontier = nextFrontier;
  }

  if (selectedAll.length === 0) return [];
  const snaps = await Promise.all(
    selectedAll.map(async (r) => {
      const osnap = await cdp
        .sendTo(
          r.sessionId,
          'DOMSnapshot.captureSnapshot',
          {
            computedStyles: [...KERNEL_COMPUTED_STYLES],
            includeDOMRects: true,
            includePaintOrder: true,
          },
          1200,
        )
        .catch(() => null);
      if (!osnap) return null;
      return {
        sessionId: r.sessionId,
        frameId: r.frameId,
        ownerBackendId: r.ownerBackendId,
        ownerSessionId: r.parentSessionId,
        snap: osnap,
      } as OopifSnapshotInput;
    }),
  );
  return snaps.filter((x): x is OopifSnapshotInput => x !== null);
}

/** Capture complète d'une frame physique + micro-crops 32×32 + sondes live alignées Cyclade-1. */
export async function captureRetinaFrame(
  cdp: CdpSession,
  opts: { captureCrops?: boolean; maxAtomes?: number } = {},
): Promise<RetinaFrame> {
  const t0 = performance.now();
  const wantCrops = opts.captureCrops !== false;
  const attachedOopifs = cdp.oopifSessions();

  // Vague 1 unifiée : viewport/WebMCP, DOMSnapshot principal, sonde DOM live, screenshot optimisé
  // (`optimizeForSpeed: true`, sans `clip` lent) et résolution des `DOM.getFrameOwner` OOPIF en parallèle !
  const vpPromise = cdp
    .send('Runtime.evaluate', { expression: VIEWPORT_AND_WEBMCP_EXPR, awaitPromise: true, returnByValue: true })
    .catch(() => null) as Promise<{
    result?: {
      value?: {
        vw: number;
        vh: number;
        dpr: number;
        sx: number;
        sy: number;
        title: string;
        url: string;
        devW: number;
        devH: number;
        nativeTools: NativeWebMcpTool[];
        verifiedLoadedVideos?: Array<{ r: [number, number, number, number]; lbl: string }>;
        hiddenSlottedRects?: Array<[number, number, number, number]>;
        hiddenPlaceholderRects?: Array<[number, number, number, number]>;
      };
    };
  } | null>;
  const snapPromise = cdp.send('DOMSnapshot.captureSnapshot', {
    computedStyles: [...KERNEL_COMPUTED_STYLES],
    includeDOMRects: true,
    includePaintOrder: true,
  });
  const liveProbePromise = cdp
    .send('Runtime.evaluate', { expression: LIVE_DOM_PROBE_LITE_EXPR, returnByValue: true })
    .catch(() => null);
  const shotPromise = wantCrops
    ? cdp
        .send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          optimizeForSpeed: true,
        })
        .catch(() => null)
    : Promise.resolve(null);
  const topOwnersPromise =
    attachedOopifs.length > 0
      ? resolveTopLevelOopifOwners(cdp, attachedOopifs).catch(() => new Map<string, TopLevelOopifOwner>())
      : Promise.resolve(new Map<string, TopLevelOopifOwner>());

  const [vpEval, snap, topOwners] = await Promise.all([vpPromise, snapPromise, topOwnersPromise]);

  const vp = vpEval?.result?.value;
  const vw = Math.max(1, vp?.vw || 1280);
  const vh = Math.max(1, vp?.vh || 800);
  const dpr = vp?.dpr || 1;
  const sx = Math.max(0, vp?.sx || 0);
  const sy = Math.max(0, vp?.sy || 0);
  const devW = Math.max(1, vp?.devW || vw);
  const devH = Math.max(1, vp?.devH || vh);
  const title = sanitizePerceptualText(vp?.title || '').clean.replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
  const SAFE_NATIVE_TOOL_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;
  const nativeWebMcp = (Array.isArray(vp?.nativeTools) ? vp.nativeTools : [])
    .map((t) => {
      const cleanName = sanitizePerceptualText(String(t?.name || '')).clean.replace(/[\r\n]+/g, '').trim();
      if (!SAFE_NATIVE_TOOL_RE.test(cleanName)) return null;
      const rawAnn = t?.annotations && typeof t.annotations === 'object' ? t.annotations : null;
      const annotations: NativeWebMcpAnnotations = {};
      let hasAnn = false;
      if (rawAnn) {
        for (const k of [
          'readOnlyHint',
          'consequentialHint',
          'destructiveHint',
          'untrustedContentHint',
          'idempotentHint',
          'openWorldHint',
        ] as const) {
          if (typeof rawAnn[k] === 'boolean') {
            annotations[k] = rawAnn[k];
            hasAnn = true;
          }
        }
      }
      return {
        name: cleanName,
        description: sanitizePerceptualText(String(t?.description || '')).clean.replace(/[\r\n]+/g, ' ').trim().slice(0, 160),
        ...(t?.inputSchema && typeof t.inputSchema === 'object' ? { inputSchema: t.inputSchema } : {}),
        ...(hasAnn ? { annotations } : {}),
      };
    })
    .filter((t): t is NativeWebMcpTool => t !== null)
    .slice(0, 8);

  // Capturer les OOPIFs visibles (triés par modale fixe > viewport > aire) EN PARALLÈLE avec le screenshot en vol !
  const oopifSnapsPromise =
    attachedOopifs.length > 0
      ? captureVisibleOopifSnapshots(
          cdp,
          attachedOopifs,
          topOwners,
          indexMainIframeGeoms(snap, vw, vh, sx, sy, dpr),
        ).catch(() => [] as OopifSnapshotInput[])
      : Promise.resolve([] as OopifSnapshotInput[]);

  const [oopifSnapsRaw, liveProbeRaw, shotRaw] = await Promise.all([
    oopifSnapsPromise,
    liveProbePromise,
    shotPromise,
  ]);

  const oopifSnapshots: OopifSnapshotInput[] = oopifSnapsRaw;
  const champ = extraireChampPhysique(snap, {
    vw,
    vh,
    dpr,
    scrollX: sx,
    scrollY: sy,
    ...(opts.maxAtomes !== undefined ? { maxAtomes: opts.maxAtomes } : {}),
    ...(oopifSnapshots.length > 0 ? { oopifSnapshots } : {}),
  });

  // Sonde rapide (< 2 ms) des listeners React/Vue/onclick sur contrôles non-natifs dans le viewport
  const divCands: Array<[number, number, number]> = [];
  const activeOopifSids = new Set<string>();
  for (let i = 0; i < champ.atomes.length; i++) {
    const a = champ.atomes[i];
    if (a.frameSessionId) activeOopifSids.add(a.frameSessionId);
    if (divCands.length >= 40) continue;
    if (!a.inViewport || a.occluded || a.hasListener) continue;
    if ((a.frameDepth ?? 0) > 0 || a.inShadowDom === 'closed') continue;
    if (a.isNativeLink || a.isNativeButton || a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio) continue;
    if (a.cursorPointer || a.roleAttr || a.boiteParente >= 0) {
      divCands.push([i, Math.round(a.vpRect[0] + a.vpRect[2] * 0.5), Math.round(a.vpRect[1] + a.vpRect[3] * 0.5)]);
    }
  }
  const probeableOopifs = oopifSnapshots.filter((o) => activeOopifSids.has(o.sessionId)).slice(0, 8);
  const [listenerRes, oopifProbeResults] = await Promise.all([
    divCands.length > 0
      ? cdp
          .send('Runtime.evaluate', {
            expression: `(() => {
              const pts = ${JSON.stringify(divCands)};
              const hits = [];
              for (const [idx, x, y] of pts) {
                let el = document.elementFromPoint(x, y);
                for (let sd = 0; el && el.shadowRoot && sd < 4; sd++) {
                  const inner = el.shadowRoot.elementFromPoint(x, y);
                  if (!inner || inner === el) break;
                  el = inner;
                }
                for (let hop = 0; el && hop < 3; hop++, el = el.parentElement) {
                  if (typeof el.onclick === 'function' || typeof el.onmousedown === 'function') { hits.push(idx); break; }
                  const rk = Object.keys(el).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
                  if (rk) {
                    const pr = el[rk];
                    if (pr && (typeof pr.onClick === 'function' || typeof pr.onMouseDown === 'function' || typeof pr.onPointerDown === 'function' || typeof pr.onChange === 'function')) {
                      hits.push(idx); break;
                    }
                  }
                  if (el._vei && Object.keys(el._vei).some((k) => /click|down|change/i.test(k))) { hits.push(idx); break; }
                }
              }
              return hits;
            })()`,
            returnByValue: true,
          })
          .catch(() => null)
      : Promise.resolve(null),
    probeableOopifs.length > 0
      ? Promise.all(
          probeableOopifs.map(async (o) => {
            const r = await cdp
              .sendTo(o.sessionId, 'Runtime.evaluate', { expression: LIVE_DOM_PROBE_LITE_EXPR, returnByValue: true }, 900)
              .catch(() => null);
            const val = (r as { result?: { value?: LiveDomPageProbeLite } } | null)?.result?.value ?? null;
            return val && Array.isArray(val.elements) ? ([o.sessionId, val] as const) : null;
          }),
        )
      : Promise.resolve([]),
  ]);

  const hitIds = (listenerRes as { result?: { value?: unknown } } | null)?.result?.value;
  if (Array.isArray(hitIds)) {
    for (const hi of hitIds) {
      const at = typeof hi === 'number' ? champ.atomes[hi] : undefined;
      if (at) {
        at.hasListener = true;
        at.isClickable = true;
      }
    }
  }

  let oopifProbes: Map<string, LiveDomPageProbeLite> | null = null;
  if (oopifProbeResults.length > 0) {
    const map = new Map<string, LiveDomPageProbeLite>();
    for (const item of oopifProbeResults) if (item) map.set(item[0], item[1]);
    if (map.size > 0) oopifProbes = map;
  }

  // Anti-IPI vidéo (LISTE BLANCHE STRICTE, refus par défaut) : tout `<video>` (Light DOM, Shadow DOM,
  // iframe same-origin ou OOPIF) dont la géométrie + le libellé ne correspondent PAS à un `<video>`
  // effectivement décodé (`readyState >= 2 && videoWidth >= 64 && videoHeight >= 64`) dans `verifiedLoadedVideos`
  // est systématiquement neutralisé avant `Cyclade-1` et `view1d` !
  const verifiedLoadedVideos = Array.isArray(vp?.verifiedLoadedVideos) ? vp.verifiedLoadedVideos : [];
  const normVidLbl = (s: string): string => s.replace(/\s+/g, ' ').trim();
  for (const a of champ.atomes) {
    if (a.tag !== 'VIDEO' || !a.texte.trim()) continue;
    const [ax, ay, aw, ah] = a.docRect;
    const aLbl = normVidLbl(a.texte);
    const isVerified =
      !a.frameSessionId &&
      verifiedLoadedVideos.some((v) => {
        if (!v || !Array.isArray(v.r) || v.r.length < 4) return false;
        const [vx, vy, vw0, vh0] = v.r;
        if (Math.abs(ax - vx) > 12 || Math.abs(ay - vy) > 12 || Math.abs(aw - vw0) > 12 || Math.abs(ah - vh0) > 12) {
          return false;
        }
        const vLbl = normVidLbl(sanitizePerceptualText(v.lbl || '').clean);
        return vLbl.length >= 2 && vLbl === aLbl;
      });
    if (!isVerified) {
      if (!champ.security) {
        champ.security = { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} };
      }
      a.opticallyInvisible = true;
      a.texte = '';
      champ.security.strippedHiddenNodes += 1;
      champ.security.reasons['unloaded_video_media'] = (champ.security.reasons['unloaded_video_media'] ?? 0) + 1;
    }
  }

  // Anti-IPI Shadow DOM `<slot>` flat-tree : masquer tout atome Light DOM distribué dans un ancêtre Shadow caché
  const hiddenSlottedRects = Array.isArray(vp?.hiddenSlottedRects) ? vp.hiddenSlottedRects : [];
  if (hiddenSlottedRects.length > 0) {
    if (!champ.security) {
      champ.security = { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} };
    }
    for (const a of champ.atomes) {
      if (a.frameSessionId || a.opticallyInvisible) continue;
      const [ax, ay, aw, ah] = a.docRect;
      const inHiddenSlot = hiddenSlottedRects.some(
        ([hx, hy, hw, hh]) =>
          Math.abs(ax - hx) <= 6 && Math.abs(ay - hy) <= 6 && Math.abs(aw - hw) <= 6 && Math.abs(ah - hh) <= 6,
      );
      if (inHiddenSlot) {
        a.opticallyInvisible = true;
        a.texte = '';
        champ.security.strippedHiddenNodes += 1;
        champ.security.reasons['shadow_slot_hidden'] = (champ.security.reasons['shadow_slot_hidden'] ?? 0) + 1;
      }
    }
  }

  // Anti-IPI Couche 1A `::placeholder` : neutralise tout placeholder CSS masqué (`opacity: 0`, `color: transparent`,
  // `font-size < 6px`, ou blanc-sur-blanc) AVANT la Couche 1B pixels (résistant aux fonds `<input>` rayés/bruités) !
  const hiddenPlaceholderRects = Array.isArray(vp?.hiddenPlaceholderRects) ? vp.hiddenPlaceholderRects : [];
  if (hiddenPlaceholderRects.length > 0) {
    if (!champ.security) {
      champ.security = { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} };
    }
    for (const a of champ.atomes) {
      if (a.frameSessionId || !a.isNativeInput || !a.placeholder) continue;
      const [ax, ay, aw, ah] = a.docRect;
      const matchesHiddenPh = hiddenPlaceholderRects.some(
        ([hx, hy, hw, hh]) =>
          Math.abs(ax - hx) <= 6 && Math.abs(ay - hy) <= 6 && Math.abs(aw - hw) <= 6 && Math.abs(ah - hh) <= 6,
      );
      if (matchesHiddenPh) {
        const origPh = a.placeholder;
        a.placeholder = '';
        if (a.texte && origPh && a.texte.trim() === origPh.trim()) {
          a.texte = '';
        }
        champ.security.strippedHiddenNodes += 1;
        champ.security.reasons['hidden_input_placeholder'] = (champ.security.reasons['hidden_input_placeholder'] ?? 0) + 1;
      }
    }
  }

  // PIPELINE ORDERING FIX : exécuter l'audit pixels RGB Couche 1B (`extractLiveFovealCropsFromPng`) AVANT
  // `construireGrapheGestalt` / `extraireTenseursGraphe`, afin qu'aucun texte caché ne puisse contaminer
  // les embeddings texte 32-D (`nodeFeatures[64..95]`) ni les prédictions `Cyclade-1` !
  const liveProbe = ((liveProbeRaw as { result?: { value?: LiveDomPageProbeLite } } | null)?.result?.value) ?? null;
  const shotB64 = (shotRaw as { data?: string } | null)?.data;
  const cropPriority = buildCropPrioritySetsFromProbe(champ, liveProbe);
  const cropBatch = shotB64
    ? extractLiveFovealCropsFromPng(shotB64, champ, { maxCrops: 64, ...cropPriority })
    : null;
  if (!shotB64) {
    // Sans screenshot RGB Couche 1B (ex. `wantCrops: false`), refuser par défaut les `aria-label` vidéo non audités
    for (const a of champ.atomes) {
      if (a.tag === 'VIDEO' && a.texte.trim()) {
        a.opticallyInvisible = true;
        a.texte = '';
      }
    }
  }

  const graphe = construireGrapheGestalt(champ);
  const tensors = extraireTenseursGraphe(graphe);

  const url =
    (typeof vp?.url === 'string' && vp.url) ||
    (typeof liveProbe?.url === 'string' && liveProbe.url) ||
    cdp.lastUrl ||
    '';

  return {
    url,
    title,
    viewport: { width: champ.vw, height: champ.vh },
    deviceViewport: { width: devW, height: devH },
    scroll: { x: champ.scrollX, y: champ.scrollY, docWidth: champ.docWidth, docHeight: champ.docHeight },
    dpr,
    champ,
    graphe,
    tensors,
    liveProbe,
    oopifProbes,
    cropBatch,
    nativeWebMcp,
    captureMs: Math.round((performance.now() - t0) * 10) / 10,
  };
}
