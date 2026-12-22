/**
 * CYCLADE RETINA — Couche 1 : Capture Physique Pure du Viewport Humain.
 *
 * En une seule passe CDP parallèle (~40–80 ms), capture exactement ce qu'un œil humain
 * voit dans le navigateur (Light DOM, Shadow DOM ouvert & fermé, iframes same-origin & OOPIFs)
 * et produit les tenseurs exacts alignés bit-pour-bit avec l'entraînement de `Cyclade-1`.
 */

import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CdpSession } from "@cyclade/cdp-core";
import { buttonGlyphs, foldVerifiedLabels, isolatedSprites, pendingShadowLabels, toolbarGlyphs } from "./control-identity";
import { restrictModalEvidence } from "./modal-scope";
import { applyNativeModalOcclusion, resolveClippedLinkText } from "./capture-post";
import {
  KERNEL_COMPUTED_STYLES,
  sanitizePerceptualText,
  type ChampPhysique,
  type OopifSnapshotInput,
} from "./physics-types";
import { clippedLinkMeta, extraireChampPhysique } from "./physics";
import {
  construireGrapheGestalt,
  extraireTenseursGraphe,
  type GrapheGestalt,
} from "./gestalt";
import { extractLiveFovealCropsFromPng, type LiveFovealCropBatch } from "./foveal-crops";
import {
  LIVE_DOM_PROBE_LITE_EXPR,
  buildCropPrioritySetsFromProbe,
  type LiveDomPageProbeLite,
} from "./live-probe";
import {
  PREVIEW_VIEWPORT_EXPR,
  STILL_FORM,
  VIEWPORT_AND_WEBMCP_EXPR,
  type NativeWebMcpAnnotations,
  type NativeWebMcpTool,
  type RetinaFrame,
  type ViewportProbe,
} from "./capture-probes";

export {
  VIEWPORT_AND_WEBMCP_EXPR,
  type NativeWebMcpAnnotations,
  type NativeWebMcpTool,
  type RetinaFrame,
} from "./capture-probes";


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

const layoutOptions = () => ({
  computedStyles: [...KERNEL_COMPUTED_STYLES],
  includePaintOrder: true,
});
const pixelOptions = () => ({
  format: 'png', fromSurface: true, optimizeForSpeed: true,
});
const screenshot = (cdp: CdpSession, params = pixelOptions()) =>
  cdp.send('Page.captureScreenshot', params).catch(() => null);


async function stillForm(cdp: CdpSession, contextId: number) {
  if (cdp.oopifSessions().length) return false;
  const res = await cdp.send('Runtime.evaluate', { expression: STILL_FORM, contextId, returnByValue: true })
    .catch(() => null) as { result?: { value?: boolean } } | null;
  return res?.result?.value === true;
}

/** Internal pixels for an opening preflight or a single edit. Never retained on the page. */
export async function prepareFieldPaint(cdp: CdpSession, contextId: number) {
  const epoch = cdp.navEpoch;
  if (!await stillForm(cdp, contextId)) return null;
  const started = performance.now();
  const [layout, pixels] = await Promise.all([
    cdp.send('DOMSnapshot.captureSnapshot', layoutOptions()).catch(() => null), screenshot(cdp),
  ]);
  if (!layout || !pixels) return null;
  let valid = true;
  return async (current: unknown) => {
    valid = valid && epoch === cdp.navEpoch && isDeepStrictEqual(layout, current) &&
      await stillForm(cdp, contextId) && performance.now() - started < 250 && epoch === cdp.navEpoch;
    return valid ? pixels : null;
  };
}

/** Capture complète d'une frame physique + micro-crops 32×32 + sondes live alignées Cyclade-1. */
export async function captureRetinaFrame(
  cdp: CdpSession,
  opts: { captureCrops?: boolean; maxAtomes?: number; previousGraph?: GrapheGestalt | null } = {},
): Promise<RetinaFrame> {
  return captureWithPaint(cdp, opts, null);
}

type CaptureOptions = { captureCrops?: boolean; maxAtomes?: number; previousGraph?: GrapheGestalt | null };
type FieldPaint = Awaited<ReturnType<typeof prepareFieldPaint>>;

export function captureWithPaint(
  cdp: CdpSession,
  opts: CaptureOptions,
  paint: FieldPaint,
  previewContext?: number,
): Promise<RetinaFrame> {
  return captureForNavigation(cdp, opts, paint, previewContext);
}

// One private handoff during the same goto, never a cache of published frames.
// The key is owned by the prediction and consumed before the next CDP read.
type ProbePoint = [number, number, number];
const previews = new WeakMap<object, {
  cdp: CdpSession;
  documentKey: string;
  navEpoch: number;
  layoutDigest: string;
  viewport: Omit<ViewportProbe, 'nativeTools'>;
  points: ProbePoint[];
  hits: unknown;
  pixelDigest: string;
  probeDigest: string;
  champ: ChampPhysique;
  crops: LiveFovealCropBatch;
}>();

/** Internal. Only a private prediction may supply a single-use ticket. */
export async function captureForNavigation(
  cdp: CdpSession,
  opts: CaptureOptions,
  paint: FieldPaint,
  previewContext?: number,
  ticket?: object,
): Promise<RetinaFrame> {
  const t0 = performance.now();
  const wantCrops = opts.captureCrops !== false;
  const { hardNavEpoch, navEpoch } = cdp;
  const mainFrame = cdp.getMainFrameId?.();
  // An optional prediction must not call application getters, discover
  // WebMCP tools twice or evaluate code inside embedded targets.
  const preview = previewContext !== undefined;
  const pending = ticket && previews.get(ticket);
  if (ticket) previews.delete(ticket);
  const attachedOopifs = preview ? [] : cdp.oopifSessions();
  const scope = preview ? { contextId: previewContext } : {};

  // Vague 1 unifiée : viewport/WebMCP, DOMSnapshot principal, sonde DOM live, screenshot optimisé
  // (`optimizeForSpeed: true`, sans `clip` lent) et résolution des `DOM.getFrameOwner` OOPIF en parallèle !
  const vpPromise = cdp
    .send('Runtime.evaluate', {
      expression: preview ? PREVIEW_VIEWPORT_EXPR : VIEWPORT_AND_WEBMCP_EXPR,
      awaitPromise: true, returnByValue: true, ...scope,
    })
    .catch(() => null) as Promise<{
    result?: {
      value?: ViewportProbe;
    };
  } | null>;
  // The ticket retains no raw DOM snapshot, live probe or PNG. Without any
  // one of the three receipts the final audit runs in full.
  const layout = layoutOptions();
  const probe = { expression: LIVE_DOM_PROBE_LITE_EXPR, returnByValue: true, ...scope };
  const pixels = pixelOptions();
  const track = ticket && cdp.transport.trackResponse?.bind(cdp.transport);
  const layoutDigestOf = track?.(layout);
  const probeDigestOf = track?.(probe);
  const pixelDigestOf = track?.(pixels);
  const snapPromise = cdp.send('DOMSnapshot.captureSnapshot', layout);
  const liveProbePromise = cdp.send('Runtime.evaluate', probe).catch(() => null);
  const shotPromise = !wantCrops ? Promise.resolve(null) : !paint ? screenshot(cdp, pixels)
    : snapPromise.then(paint).catch(() => null).then(prior => prior ?? screenshot(cdp, pixels));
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
  const visualViewport = {
    offsetLeft: typeof vp?.vvOx === 'number' && Number.isFinite(vp.vvOx) ? vp.vvOx : 0,
    offsetTop: typeof vp?.vvOy === 'number' && Number.isFinite(vp.vvOy) ? vp.vvOy : 0,
    width: typeof vp?.vvW === 'number' && Number.isFinite(vp.vvW) && vp.vvW > 0 ? vp.vvW : vw,
    height: typeof vp?.vvH === 'number' && Number.isFinite(vp.vvH) && vp.vvH > 0 ? vp.vvH : vh,
    scale: typeof vp?.vvScale === 'number' && Number.isFinite(vp.vvScale) && vp.vvScale > 0 ? vp.vvScale : 1,
  };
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

  // Geometry uses only snapshot bounds and paint order. Reconstruct it while
  // Chromium captures the pixels. No model input is built before the RGB audit.
  const oopifSnapshots = await oopifSnapsPromise;
  const extract = () => extraireChampPhysique(snap, {
    vw,
    vh,
    visualViewport,
    dpr,
    scrollX: sx,
    scrollY: sy,
    ...(opts.maxAtomes !== undefined ? { maxAtomes: opts.maxAtomes } : {}),
    ...(oopifSnapshots.length > 0 ? { oopifSnapshots } : {}),
  });
  const eligible = ticket && mainFrame && vp && snap && wantCrops && !paint &&
    opts.maxAtomes === undefined && !attachedOopifs.length && !cdp.oopifSessions().length;
  // Native tools are discovered only in the final world and never contribute
  // to the geometry or pixels. The rest of the viewport probe must match.
  const viewport = eligible ? { ...vp, nativeTools: undefined } : undefined;
  const layoutDigest = layoutDigestOf?.(snap);
  const prior = eligible && !preview && pending?.cdp === cdp && pending.navEpoch === navEpoch &&
    pending.documentKey === mainFrame + '/' + hardNavEpoch &&
    isDeepStrictEqual(pending.viewport, viewport) && pending.layoutDigest === layoutDigest
    ? pending : undefined;
  let champ = prior?.champ ?? extract();
  // Resolve ambiguous native associations concurrently with the pixels and listener probes;
  // all checks complete before the optical audit (`auditFrame`).
  const pendingLabels = champ.atomes.some(a => pendingShadowLabels.has(a));
  const labels = pendingLabels && !preview ? resolveShadowLabels(cdp, champ) : undefined;
  const pendingClippedLinks = champ.atomes.some(a => clippedLinkMeta.has(a));
  const clippedLinks = pendingClippedLinks && !preview ? resolveClippedLinkText(cdp, champ) : undefined;

  // Sonde rapide (< 2 ms) des listeners React/Vue/onclick sur contrôles non-natifs dans le viewport
  // + sondes OOPIF : lancées EN PARALLÈLE avec liveProbePromise, shotPromise et resolveShadowLabels
  // (élimine un aller-retour CDP séquentiel après la capture PNG, 100 % bit-identique).
  const divCands: ProbePoint[] = prior?.points ?? [];
  const activeOopifSids = new Set<string>();
  for (let i = 0; !prior && i < champ.atomes.length; i++) {
    const a = champ.atomes[i];
    if (a.frameSessionId) activeOopifSids.add(a.frameSessionId);
    if (divCands.length >= 40) continue;
    if (!a.inViewport || a.occluded || a.hasListener) continue;
    if ((a.frameDepth ?? 0) > 0 || a.inShadowDom === "closed") continue;
    if (a.isNativeLink || a.isNativeButton || a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio) continue;
    if (a.cursorPointer || a.roleAttr || a.boiteParente >= 0) {
      divCands.push([i, Math.round(a.vpRect[0] + a.vpRect[2] * 0.5), Math.round(a.vpRect[1] + a.vpRect[3] * 0.5)]);
    }
  }
  const probeableOopifs = oopifSnapshots.filter((o) => activeOopifSids.has(o.sessionId)).slice(0, 8);
  const listenerPromise =
    divCands.length > 0
      ? cdp
          .send("Runtime.evaluate", {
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
                  if (typeof el.onclick === "function" || typeof el.onmousedown === "function") { hits.push(idx); break; }
                  const rk = Object.keys(el).find((k) => k.startsWith("__reactProps$") || k.startsWith("__reactEventHandlers$"));
                  if (rk) {
                    const pr = el[rk];
                    if (pr && (typeof pr.onClick === "function" || typeof pr.onMouseDown === "function" || typeof pr.onPointerDown === "function" || typeof pr.onChange === "function")) {
                      hits.push(idx); break;
                    }
                  }
                  if (el._vei && Object.keys(el._vei).some((k) => /click|down|change/i.test(k))) { hits.push(idx); break; }
                }
              }
              return hits;
            })()`,
            returnByValue: true,
            ...scope,
          })
          .catch(() => null)
      : Promise.resolve(null);
  const oopifProbePromise =
    probeableOopifs.length > 0
      ? Promise.all(
          probeableOopifs.map(async (o) => {
            const r = await cdp
              .sendTo(o.sessionId, "Runtime.evaluate", { expression: LIVE_DOM_PROBE_LITE_EXPR, returnByValue: true }, 900)
              .catch(() => null);
            const val = (r as { result?: { value?: LiveDomPageProbeLite } } | null)?.result?.value ?? null;
            return val && Array.isArray(val.elements) ? ([o.sessionId, val] as const) : null;
          }),
        )
      : Promise.resolve([]);
  const [liveProbeRaw, shotRaw, , , listenerRes, oopifProbeResults] = await Promise.all([
    liveProbePromise,
    shotPromise,
    labels,
    clippedLinks,
    listenerPromise,
    oopifProbePromise,
  ]);

  const hitIds = (listenerRes as { result?: { value?: unknown } } | null)?.result?.value;
  const liveProbe = ((liveProbeRaw as { result?: { value?: LiveDomPageProbeLite } } | null)?.result?.value) ?? null;
  const shotB64 = (shotRaw as { data?: string } | null)?.data;
  // The same layout fixes the points to probe, not the answers. Read the
  // listeners again in the application world, even for an identical PNG.
  const pixelDigest = pixelDigestOf?.(shotRaw);
  const probeDigest = probeDigestOf?.(liveProbeRaw);
  const verified = prior && prior.pixelDigest === pixelDigest && prior.probeDigest === probeDigest &&
    isDeepStrictEqual(prior.hits, hitIds) && hardNavEpoch === cdp.hardNavEpoch &&
    navEpoch === cdp.navEpoch && mainFrame === cdp.getMainFrameId() && !cdp.oopifSessions().length;
  if (prior && !verified) {
    champ = extract();
    if (champ.atomes.some(a => pendingShadowLabels.has(a))) await resolveShadowLabels(cdp, champ);
    if (champ.atomes.some(a => clippedLinkMeta.has(a))) await resolveClippedLinkText(cdp, champ);
  }
  if (!verified && Array.isArray(vp?.modalRects) && vp.modalRects.length) {
    restrictModalEvidence(champ, snap, vp.modalRects);
    applyNativeModalOcclusion(champ, snap, vp.modalRects);
  }
  const cropBatch = verified ? prior.crops : auditFrame(champ, vp, hitIds, liveProbe, shotB64);
  // A flattened layout can stay identical while a component changes its
  // native associations. Do not cache those bindings on a preview ticket.
  if (preview && !pendingLabels && !pendingClippedLinks && eligible && ticket && viewport && shotB64 && cropBatch && liveProbe &&
      layoutDigest && pixelDigest && probeDigest &&
      (!divCands.length || Array.isArray(hitIds)) && (snap as { documents?: unknown[] }).documents?.length === 1) {
    previews.set(ticket, {
      cdp, documentKey: mainFrame + '/' + hardNavEpoch, navEpoch, layoutDigest, viewport, points: divCands,
      hits: hitIds, pixelDigest, probeDigest, champ, crops: cropBatch,
    });
  }
  let oopifProbes: Map<string, LiveDomPageProbeLite> | null = null;
  if (oopifProbeResults.length > 0) {
    const map = new Map<string, LiveDomPageProbeLite>();
    for (const item of oopifProbeResults) if (item) map.set(item[0], item[1]);
    if (map.size > 0) oopifProbes = map;
  }

  const graphe = construireGrapheGestalt(champ, opts.previousGraph);
  const tensors = extraireTenseursGraphe(graphe);

  const url =
    (typeof vp?.url === 'string' && vp.url) ||
    (typeof liveProbe?.url === 'string' && liveProbe.url) ||
    cdp.lastUrl ||
    '';

  return {
    documentKey: mainFrame && hardNavEpoch === cdp.hardNavEpoch && mainFrame === cdp.getMainFrameId()
      ? mainFrame + '/' + hardNavEpoch : null,
    navigationEpoch: navEpoch === cdp.navEpoch ? navEpoch : null,
    url,
    title,
    viewport: { width: champ.vw, height: champ.vh },
    deviceViewport: { width: devW, height: devH },
    visualViewport,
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

// Resolve scoped labels before the usual pixel audit.
// The isolated world returns indexes into the captured identities. No
// live DOM text, attribute, or value can become a new source of evidence.
async function resolveShadowLabels(cdp: CdpSession, champ: ChampPhysique) {
  const fields = champ.atomes.filter(a => pendingShadowLabels.has(a) && a.inViewport && !a.occluded).slice(0, 64);
  if (!fields.length) return;
  const candidates = new Set<number>();
  const requests = fields.map(field => pendingShadowLabels.get(field)!);
  for (const request of requests) for (const id of request.candidates) candidates.add(id);
  const labels = champ.atomes.filter(a => a.inShadowDom === 'open' &&
    !a.frameDepth && !a.frameSessionId && a.inViewport && !a.occluded && !a.opticallyInvisible &&
    !a.ariaLabelOnly && a.texte && candidates.has(a.backendId)).slice(0, 128);
  if (!labels.length) return;
  const objectGroup = 'cyclade-labels-' + randomUUID();
  try {
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
      frameId: cdp.getMainFrameId(), worldName: 'cyclade-labels',
    }, 500) as { executionContextId: number };
    const refs = await Promise.all([...fields, ...labels].map(async ({ backendId }) => {
      const node = await cdp.send('DOM.resolveNode', {
        backendNodeId: backendId, executionContextId, objectGroup,
      }, 500).catch(() => null) as { object?: { objectId?: string } } | null;
      return node?.object?.objectId ? { objectId: node.object.objectId } : { value: null };
    }));
    const reply = await cdp.send('Runtime.callFunctionOn', {
      executionContextId, objectGroup, returnByValue: true,
      arguments: [{ value: requests.map(request => Boolean(request.refs)) }, ...refs],
      functionDeclaration: `function(aria, ...nodes) {
        const count = aria.length;
        const labels = nodes.slice(count);
        return nodes.slice(0, count).map((field, i) => {
          if (!field?.isConnected) return [];
          const root = field.getRootNode();
          if (!(root instanceof ShadowRoot) || root.mode !== 'open') return [];
          if (aria[i]) {
            const attr = field.getAttribute('aria-labelledby');
            if (!attr || attr.length > 120) return [];
            const ids = [...new Set(attr.trim().split(/\\s+/))];
            if (ids.length > 8) return [];
            return ids.map(id => {
              const matches = root.querySelectorAll('#' + CSS.escape(id));
              return matches.length === 1 && matches[0] !== field ? labels.indexOf(matches[0]) : -1;
            });
          }
          if (field.labels?.length !== 1) return [];
          const label = field.labels[0];
          return label.control === field && label.htmlFor === field.id &&
            label.getRootNode() === root ? [labels.indexOf(label)] : [];
        });
      }`,
    }, 500) as { result?: { value?: number[][] } };
    const indexes = reply.result?.value;
    if (!Array.isArray(indexes) || indexes.length !== fields.length) return;
    fields.forEach((field, i) => {
      const request = requests[i];
      if (indexes[i]?.length !== (request.refs?.length ?? 1)) return;
      const sources = indexes[i].map(index => labels[index]);
      if (sources.some((label, j) => !label || !request.candidates.includes(label.backendId) ||
          (request.refs ? request.refs[j] !== label.domId : label.tag !== 'LABEL'))) return;
      field.texte = sources.map(label => label.texte.trim()).join(' ').slice(0, 120);
      field.ariaLabelOnly = true;
      field.externalLabelBids = sources.map(label => label.backendId);
    });
  } catch {
    // A lost context or a detached field leaves the association unknown.
  } finally {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }, 500).catch(() => {});
  }
}

function auditFrame(
  champ: ChampPhysique,
  vp: ViewportProbe | undefined,
  hitIds: unknown,
  liveProbe: LiveDomPageProbeLite | null,
  shotB64: string | undefined,
) {
  if (Array.isArray(hitIds)) {
    for (const hi of hitIds) {
      const at = typeof hi === 'number' ? champ.atomes[hi] : undefined;
      if (at) {
        at.hasListener = true;
        at.isClickable = true;
      }
    }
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
  const cropBatch = shotB64
    ? extractLiveFovealCropsFromPng(shotB64, champ, {
        prepareAfterAudit(verified) {
          foldVerifiedLabels(champ, verified);
          return { maxCrops: 80, ...buildCropPrioritySetsFromProbe(champ, liveProbe) };
        },
      })
    : null;
  if (!cropBatch) {
    // Sans screenshot RGB Couche 1B (ex. `wantCrops: false`), refuser par défaut les `aria-label` vidéo non audités
    for (const a of champ.atomes) {
      if (isolatedSprites.has(a) || buttonGlyphs.has(a) || toolbarGlyphs.has(a) || (a.tag === 'VIDEO' && a.texte.trim())) {
        a.opticallyInvisible = true;
        a.texte = '';
      }
    }
  }

  return cropBatch;
}

