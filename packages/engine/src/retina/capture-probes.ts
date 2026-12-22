import type { ChampPhysique, VisualViewportRect } from "./physics-types";
import type { GrapheGestalt, TenseursGraphe } from "./gestalt-types";
import type { LiveFovealCropBatch } from "./crop-types";
import type { LiveDomPageProbeLite } from "./live-probe";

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
  /** Browser frame and committed document. Null when navigation interrupted capture. */
  documentKey?: string | null;
  /** Includes same-document history changes, even when the final URL is unchanged. */
  navigationEpoch?: number | null;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  deviceViewport: { width: number; height: number };
  visualViewport?: VisualViewportRect;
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

export interface ViewportProbe {
  vw: number;
  vh: number;
  dpr: number;
  sx: number;
  sy: number;
  title: string;
  url: string;
  devW: number;
  devH: number;
  vvOx?: number;
  vvOy?: number;
  vvW?: number;
  vvH?: number;
  vvScale?: number;
  nativeTools: NativeWebMcpTool[];
  verifiedLoadedVideos?: Array<{ r: [number, number, number, number]; lbl: string }>;
  hiddenSlottedRects?: Array<[number, number, number, number]>;
  hiddenPlaceholderRects?: Array<[number, number, number, number]>;
  modalRects?: Array<[number, number, number, number]>;
}

const viewportProbe = (discoverTools: boolean) => `(async () => {
  const vv = window.visualViewport;
  const nativeTools = [];
  const SAFE_TOOL_NAME_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;
  try {
    // W3C WebMCP Dec 2026 (Chrome 149-162): prioritize document.modelContext, keep deprecated navigator.modelContext strictly as fallback
    const mc = ${discoverTools ? 'document.modelContext || navigator.modelContext' : 'null'};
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
  const modalRects = [];
  try {
    const sx0 = window.scrollX || 0;
    const sy0 = window.scrollY || 0;
    let _colorCtx = null;
    const parseCssRgba = (s) => {
      if (!s || s === 'transparent') return [0, 0, 0, 0];
      const str = String(s).trim();
      const m = str.match(/^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,\\s/]+([\\d.]+%?))?\\s*\\)$/i);
      if (m) {
        let a = 1;
        if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1];
      }
      // CSS Color 4 fallback (oklch, lab, lch, color(srgb ...), hsl, hwb, color-mix) via 1x1 canvas
      try {
        if (!_colorCtx) {
          const cv = document.createElement('canvas');
          cv.width = 1; cv.height = 1;
          _colorCtx = cv.getContext('2d', { willReadFrequently: true });
        }
        if (_colorCtx) {
          // Two-sentinel probe: per HTML Canvas 2D spec, assigning an invalid/unsupported CSS
          // color string is a silent no-op. Return null rather than falsely treating it as alpha=0.
          _colorCtx.fillStyle = '#010203';
          _colorCtx.fillStyle = str;
          const c1 = _colorCtx.fillStyle;
          _colorCtx.fillStyle = '#040506';
          _colorCtx.fillStyle = str;
          const c2 = _colorCtx.fillStyle;
          if (c1 === '#010203' && c2 === '#040506') return null;
          _colorCtx.clearRect(0, 0, 1, 1);
          _colorCtx.fillRect(0, 0, 1, 1);
          const d = _colorCtx.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2], d[3] / 255];
        }
      } catch {}
      return null;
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
        if (el.tagName === 'DIALOG' && el.ownerDocument === document && el.open && modalRects.length <= 16) {
          try {
            if (el.matches(':modal')) {
              const r = el.getBoundingClientRect();
              modalRects.push([r.left, r.top, r.width, r.height]);
            }
          } catch {}
        }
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
    vvOx: vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0,
    vvOy: vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0,
    vvW: vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : Math.max(1, window.innerWidth || 1280),
    vvH: vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : Math.max(1, window.innerHeight || 800),
    vvScale: vv && Number.isFinite(vv.scale) && vv.scale > 0 ? vv.scale : 1,
    nativeTools,
    verifiedLoadedVideos,
    hiddenSlottedRects,
    hiddenPlaceholderRects,
    modalRects,
  };
})()`;

export const VIEWPORT_AND_WEBMCP_EXPR = viewportProbe(true);
export const PREVIEW_VIEWPORT_EXPR = viewportProbe(false);

export const STILL_FORM = `(() => {
  if (document.readyState !== 'complete' || document.fonts?.status !== 'loaded' ||
      document.getAnimations().length || document.adoptedStyleSheets.length ||
      document.querySelector('iframe,frame,canvas,embed,object,img,picture,svg,video,audio,marquee,[contenteditable]')) return false;
  const all = document.getElementsByTagName('*');
  if (all.length > 200) return false;
  for (const el of all) {
    if (el.shadowRoot || getComputedStyle(el).backgroundImage !== 'none') return false;
  }
  return true;
})()`;
