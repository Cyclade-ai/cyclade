import type {
  ChampPhysique,
  OopifSnapshotInput,
  OptionsPhysique,
  PerceptualSecurityStats,
  Rgba,
} from "../physics-types";
import { BLANC, parseCssColorOrNull } from "./css-optics";
import { collectDocumentElements } from "./collect-element";
import { attachDocControlHelpers } from "./doc-helpers";
import { initDocState } from "./doc-state";
import { finalizeDocCandidates } from "./post-doc";
import type { FrameExtractCtx, SharedExtractState } from "./raw-types";
import { selectAndBuildAtoms } from "./select-atoms";
import { attachSubtreeAndDomHelpers } from "./subtree-text";

/**
 * Extrait le champ physique 2D complet d'un résultat brut `DOMSnapshot.captureSnapshot`
 * (y compris récursivement les `<iframe>` same-origin via `contentDocumentIndex`, les
 * OOPIFs cross-origine via `opts.oopifSnapshots`, et le Shadow DOM ouvert & fermé via `shadowRootType`).
 * Pur et déterministe (zéro Electron, testable directement en Node).
 */
export function extraireChampPhysique(snap: unknown, opts: OptionsPhysique = {}): ChampPhysique {
  const t0 = Date.now();
  const vw = opts.vw ?? 1280;
  const vh = opts.vh ?? 800;
  const dpr = opts.dpr && opts.dpr > 0 ? opts.dpr : 1;
  const scrollX = opts.scrollX ?? 0;
  const scrollY = opts.scrollY ?? 0;
  const maxAtomes = opts.maxAtomes ?? 512;

  const s = snap as { strings?: unknown[]; documents?: unknown[] };
  const mainStrings: string[] = Array.isArray(s?.strings) ? s.strings.map((x) => (typeof x === "string" ? x : "")) : [];
  const mainDocs = Array.isArray(s?.documents) ? s.documents : [];
  const doc0 = mainDocs[0] as Record<string, unknown> | undefined;

  if (!doc0) {
    return {
      vw,
      vh,
      ...(opts.visualViewport ? { visualViewport: opts.visualViewport } : {}),
      scrollX,
      scrollY,
      docWidth: vw,
      docHeight: vh,
      pageBg: BLANC,
      atomes: [],
      boites: [],
      scrim: null,
      plansZ: [0],
      dureeMs: Date.now() - t0,
    };
  }

  const security: PerceptualSecurityStats = {
    strippedHiddenNodes: 0,
    unicodeStrippedNodes: 0,
    pixelAuditedNodes: 0,
    lowOpacityBelowFold: 0,
    reasons: {},
  };
  const countedHiddenNodes = new Set<string>();
  const recordHidden = (docKeyLocal: string, niLocal: number, reason: string): void => {
    const k = `${docKeyLocal}:${niLocal}`;
    if (countedHiddenNodes.has(k)) return;
    countedHiddenNodes.add(k);
    security.strippedHiddenNodes += 1;
    security.reasons[reason] = (security.reasons[reason] ?? 0) + 1;
  };
  const recordUnicodeStrip = (docKeyLocal: string, niLocal: number): void => {
    const k = `u:${docKeyLocal}:${niLocal}`;
    if (countedHiddenNodes.has(k)) return;
    countedHiddenNodes.add(k);
    security.unicodeStrippedNodes += 1;
    security.reasons.unicode_stego = (security.reasons.unicode_stego ?? 0) + 1;
  };

  const oopifByOwner = new Map<string, OopifSnapshotInput>();
  if (Array.isArray(opts.oopifSnapshots)) {
    for (const o of opts.oopifSnapshots) {
      if (o && o.sessionId && o.ownerBackendId > 0 && o.snap) {
        oopifByOwner.set(`${o.ownerSessionId ?? ""}:${o.ownerBackendId}`, o);
      }
    }
  }

  const palette = new Map<string, Rgba | null>();
  const snapshotColor = (raw: string): Rgba | null => {
    const cached = palette.get(raw);
    if (cached !== undefined) return cached;
    const value = parseCssColorOrNull(raw);
    if (palette.size < 256 && raw.length <= 256) palette.set(raw, value);
    return value;
  };
  const snapshotRgba = (raw: string): Rgba => snapshotColor(raw) ?? [0, 0, 0, 0];

  const state: SharedExtractState = {
    t0,
    vw,
    vh,
    dpr,
    scrollX,
    scrollY,
    maxAtomes,
    vpArea: Math.max(1, vw * vh),
    listeners: opts.listenerBackendIds,
    opts,
    mainDocs,
    toolButtonId: 0,
    boites: [],
    scrim: null,
    preCandidates: [],
    anchors: new Map(),
    unrendered: new Map(),
    simpleTargets: new Set(),
    hasSticky: false,
    foreignNavigation: undefined,
    registerMainCaption: undefined,
    indexCardLinks: undefined,
    indexNavigation: undefined,
    docWidth: vw,
    docHeight: vh,
    rootPageBg: BLANC,
    nextFrameUid: 1,
    nbDocuments: 0,
    nbIframesSameOrigin: 0,
    nbIframesCrossOrigin: 0,
    security,
    oopifByOwner,
    visitedDocs: new Set(),
    visitedOopifs: new Set(),
    recordHidden,
    recordUnicodeStrip,
    snapshotColor,
    snapshotRgba,
    extractDoc: (docsArr: unknown[], docIdx: number, strings: string[], ctx: FrameExtractCtx): void => {
      const base = initDocState(state, docsArr, docIdx, strings, ctx);
      if (!base) return;
      const mid = attachSubtreeAndDomHelpers(base);
      const full = attachDocControlHelpers(mid);
      collectDocumentElements(full);
      finalizeDocCandidates(full);
    },
  };

  state.extractDoc(mainDocs, 0, mainStrings, {
    depth: 0,
    originX: 0,
    originY: 0,
    clipRect: null,
    hostOpacity: 1,
    hostBg: BLANC,
    hostFixedRootId: 0,
    hostPaintOrder: 0,
    sessionId: null,
    frameOrigin: "main",
    ownerBackendId: 0,
    dpr,
    frameUid: 0,
  });

  return selectAndBuildAtoms(state);
}
