/**
 * CYCLADE-1D — Couche 4 : Façade mince d'orchestration 2D → 1D (Parité Vision Humaine).
 *
 * Modules dédiés :
 *   - `control-format.ts` : tokens interactifs, flags, Anti-IPI médias, `numberHints`, redaction ;
 *   - `fusion.ts`         : Loi 1 (absorption enceinte) + Loi 2 (épissure prose ↔ liens) + `productPairs` ;
 *   - `tables.ts`         : Loi 4 (tableaux HTML/ARIA + grilles alignées X unifiés) ;
 *   - `layout.ts`         : XY-Cut 2D, regroupement de cartes, pins carte structurels, macro-régions.
 */

import type { CycladeWorld } from '../brain/world';
import { sanitizePerceptualText } from '../retina/physics';
import { pickerLabelBids, toolbarGlyphs } from '../retina/control-identity';
import { fitView, type ActionContext, type ViewLine, type ViewSection } from './selection';
import { indexVisibleTables } from './visibleTables';
import { visibleCodeLines } from './code-lines';
import {
  applyNumberHints,
  cleanInline,
  controlKindTag,
  coversRenderedLabelText,
  isFormControl,
  isMeaningfulDelta,
  isMeaningfulVisibleNode,
  normCmp,
  redactTaintedText,
  renderedLabelMaxLen,
  renderNodePiece,
  repeatedControlContext,
  sanitizeDisplayUrl,
  type Cyclade1DView,
  type NumberHints,
  type Project1DOptions,
} from './control-format';
import { apply2DEnclosureAndProseFusion, productPairs } from './fusion';
import { collapseStructuralMapPins, partitionMacroRegions, renderFlowRegion, xyCut2DTo1D } from './layout';
import { renderPdfPageMarkdown } from '../pdf/pdf-layout';

export { redactTaintedText, type Cyclade1DView, type Project1DOptions };

const SAFE_NATIVE_WEBMCP_NAME_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;

export function projectWorldTo1D(
  world: CycladeWorld,
  opts: Project1DOptions = {},
  action?: ActionContext,
): Cyclade1DView {
  const focus = typeof opts.focus === 'string' ? opts.focus.trim().slice(0, 160) : '';
  const requested = Math.floor(opts.maxChars ?? (focus ? 2400 : 12_000));
  const baseMaxChars = Number.isNaN(requested) ? 12_000 : Math.min(28_000, Math.max(1200, requested));
  const reserve =
    typeof opts.reserveChars === 'number' && Number.isFinite(opts.reserveChars) && opts.reserveChars > 0
      ? Math.min(400, Math.floor(opts.reserveChars))
      : 0;
  const maxChars = Math.max(800, baseMaxChars - reserve);

  // Native main-frame PDF projection: clean, token-efficient Cyclade-1D view with Anti-IPI-audited
  // layout (1-3 cols, headings, native Markdown tables, lists, links, fields, outline & pagination).
  if (world.pdf && !world.pdf.embedded) {
    const nowPdf = new Date();
    const todayPdf = `${nowPdf.getFullYear()}-${String(nowPdf.getMonth() + 1).padStart(2, '0')}-${String(nowPdf.getDate()).padStart(2, '0')}`;
    const pdf = world.pdf;
    const safeUrl = sanitizeDisplayUrl(redactTaintedText(world.url || pdf.url, opts.taintedValues));
    const safeTitle = pdf.title ? cleanInline(pdf.title, 72, opts.taintedValues) : '';
    const headerLines: string[] = [];
    headerLines.push(`# [PDF_DOCUMENT] ${safeTitle ? JSON.stringify(safeTitle) : '(untitled)'} | ${safeUrl}`);
    if (pdf.error) {
      headerLines.push(`# viewport: ${world.viewport.width}x${world.viewport.height} | today: ${todayPdf}`);
      headerLines.push(`# [PDF_DOCUMENT] ${cleanInline(pdf.errorMessage || 'PDF could not be read.', 160, opts.taintedValues)}`);
      const errText = redactTaintedText(headerLines.join('\n'), opts.taintedValues);
      return {
        text: errText,
        scene12: world.scene12,
        sceneConf: Math.round(world.sceneConf * 100) / 100,
        visibleNodes: 0,
        totalNodes: world.nodes.length,
        interactiveCount: 0,
        blockingOverlay: false,
        scrollPctStart: 0,
        scrollPctEnd: 100,
        screensBelow: 0,
        screensAbove: 0,
        tokenEstimate: Math.ceil(errText.length / 4),
        ...(world.pageSignals?.httpStatus !== undefined ? { httpStatus: world.pageSignals.httpStatus } : {}),
      };
    }

    const totalPages = Math.max(1, pdf.numPages);
    const curPage = Math.max(1, Math.min(totalPages, pdf.activePage));
    const colDesc = pdf.layout ? `${pdf.layout.columns}-col` : '1-col';
    const linksPart = pdf.layout && pdf.layout.links.length > 0 ? ` | links: ${pdf.layout.links.length}` : '';
    const antiIpiPart = pdf.antiIpiFilteredCount > 0 ? ` | anti_ipi_filtered: ${pdf.antiIpiFilteredCount}` : '';
    headerLines.push(
      `# viewport: ${world.viewport.width}x${world.viewport.height} | pdf: page ${curPage}/${totalPages} (${colDesc})${linksPart}${antiIpiPart} | today: ${todayPdf} | scroll(down/up/top/bottom) · find(query) · observe({pdf_page,pdf_outline})`,
    );
    if (pdf.outline.length > 0 && !pdf.showFullOutline) {
      const preview = pdf.outline
        .slice(0, 6)
        .map((o) => `${cleanInline(o.title, 40, opts.taintedValues)}${o.page !== null ? ` (p.${o.page})` : ''}`)
        .join(' · ');
      const left = (pdf.outlineTotal ?? pdf.outline.length) - Math.min(6, pdf.outline.length);
      const extra = left > 0 ? ` (+${left} more)` : '';
      headerLines.push(`# outline: ${preview}${extra}`);
    }
    const headerBlock = redactTaintedText(headerLines.join('\n'), opts.taintedValues);
    const sectionHeader = `\n\n## PDF PAGE ${curPage}/${totalPages}\n`;
    const bodyBudget = Math.max(200, maxChars - headerBlock.length - sectionHeader.length);
    const bodyMd = pdf.layout
      ? renderPdfPageMarkdown(pdf.layout, totalPages, {
          maxChars: bodyBudget,
          taintedValues: opts.taintedValues,
          embedded: false,
          outline: pdf.outline,
          showFullOutline: pdf.showFullOutline,
        })
      : `(page ${curPage}/${totalPages} unavailable)`;
    const text = `${headerBlock}${sectionHeader}${bodyMd}`.trim();
    const scrollPctStart = Math.round(((curPage - 1) / totalPages) * 100);
    const scrollPctEnd = Math.round((curPage / totalPages) * 100);
    return {
      text,
      scene12: world.scene12,
      sceneConf: Math.round(world.sceneConf * 100) / 100,
      visibleNodes: pdf.layout?.blocks.length ?? 0,
      totalNodes: world.nodes.length,
      interactiveCount: 0,
      blockingOverlay: false,
      scrollPctStart,
      scrollPctEnd,
      screensBelow: Math.max(0, totalPages - curPage),
      screensAbove: Math.max(0, curPage - 1),
      tokenEstimate: Math.ceil(text.length / 4),
      ...(world.pageSignals?.httpStatus !== undefined ? { httpStatus: world.pageSignals.httpStatus } : {}),
    };
  }
  const includeOffscreen = Boolean(opts.includeOffscreen);
  const vw = Math.max(1, world.viewport.width);
  const vh = Math.max(1, world.viewport.height);
  const vv = world.visualViewport;
  const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const vvW = Math.max(1, vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : vw);
  const vvH = Math.max(1, vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : vh);
  const vvX1 = vvOx + vvW;
  const vvY1 = vvOy + vvH;
  const docH = Math.max(vvH, world.scroll.docHeight);
  const scrollY = Math.max(0, world.scroll.y);
  const visTopDoc = Math.max(0, scrollY + vvOy);
  const visBotDoc = visTopDoc + vvH;

  const rawInViewIds: number[] = [];
  const offscreenLandmarks: Array<{ y: number; text: string; priority: number }> = [];
  const offscreenInteractiveBelow: Array<{ y: number; text: string; priority: number }> = [];
  let hasOffscreenBelow = false;
  let hasOffscreenAbove = false;
  let maxBelowDocBottom = docH;

  for (const nd of world.nodes) {
    if (!isMeaningfulVisibleNode(nd, world)) continue;
    if (nd.atom.scrollClippedOut) continue;
    const [vx, vy, vww, vhh] = nd.atom.vpRect;
    const inVp = vy + vhh > vvOy + 4 && vy < vvY1 - 8 && vx + vww > vvOx + 2 && vx < vvX1 - 2;
    const visibleFloating = nd.atom.zPlane >= 1 && vx + vww > vvOx + 2 && vx < vvX1 - 2 && vy + vhh > vvOy + 2 && vy < vvY1 + 240;
    if (inVp || includeOffscreen || visibleFloating) {
      rawInViewIds.push(nd.idx);
    } else {
      const a = nd.atom;
      const hasBgImageFlag = Boolean(a.hasBgImage || a.imgSrc);
      // CSS `background-image` paints ABOVE `background-color`, so even `ownBgAlpha === 1` cannot prove
      // offscreen contrast without Layer 1B pixels. Match `find-in-page.ts` fail-closed policy.
      const unauditedOffscreenBg = hasBgImageFlag || a.optique.contrast < 2.5 || a.optique.opacity < 0.25;
      const inHorizVp = vx + vww > vvOx + 2 && vx < vvX1 - 2;
      if (inHorizVp && !unauditedOffscreenBg && !a.ariaLabelOnly && !a.textMasked) {
        if (vy >= vvY1 - 8) {
          hasOffscreenBelow = true;
          maxBelowDocBottom = Math.max(maxBelowDocBottom, a.docRect[1] + a.docRect[3]);
        } else if (vy + vhh <= vvOy + 4) {
          hasOffscreenAbove = true;
        }
      }
      const isSemanticHeading = /^H[1-3]$/.test(a.tag) || a.roleAttr === 'heading';
      const isSemanticCta =
        (a.isNativeButton || a.isNativeLink) && (nd.role40 === 'COMMIT_CTA' || nd.role40 === 'PRIMARY_CTA');
      const isSemanticTableHead = a.tag === 'TH' || a.roleAttr === 'columnheader';
      const isHighConfPrice = nd.role40 === 'PRICE_VALUE' && nd.roleConf >= 0.70 && /[$€£¥]|\d/.test(a.texte);
      const isLandmark = !unauditedOffscreenBg && (isSemanticHeading || isSemanticCta || isSemanticTableHead || isHighConfPrice);
      // Capped landmark length (36 chars) for compact radar (-70 to -115 tok/view)
      const t = cleanInline(a.texte, 36, opts.taintedValues);
      if (isLandmark && t.length >= 2) {
        const basePrio =
          nd.role40 === 'HEADING_MAIN' || nd.role40 === 'COMMIT_CTA' || a.tag === 'H1'
            ? 3
            : nd.role40 === 'HEADING_SECTION' || nd.role40 === 'PRIMARY_CTA' || /^H[2-3]$/.test(a.tag)
              ? 2
              : 1;
        offscreenLandmarks.push({
          y: Math.round(a.docRect[1]),
          text: t,
          priority: basePrio + Math.max(0, Math.min(10, nd.readingScore)) * 0.15,
        });
      } else if (
        inHorizVp &&
        vy >= vvY1 - 8 &&
        !unauditedOffscreenBg &&
        !a.ariaLabelOnly &&
        !a.textMasked &&
        nd.interactive &&
        (a.isNativeLink || a.isNativeButton || a.isNativeInput || a.isNativeSelect || a.isEditable)
      ) {
        const tCtrl = cleanInline(a.texte || world.labelOf(nd.idx), 36, opts.taintedValues);
        if (tCtrl.length >= 2) {
          offscreenInteractiveBelow.push({
            y: Math.round(a.docRect[1]),
            text: tCtrl,
            priority: 0.5 + Math.max(0, Math.min(10, nd.readingScore)) * 0.1,
          });
        }
      }
    }
  }
  const effectiveDocH = Math.max(docH, Math.ceil(maxBelowDocBottom));
  const scrollPctStart = Math.min(100, Math.round((visTopDoc / effectiveDocH) * 100));
  const rawScrollPctEnd = Math.min(100, Math.round((visBotDoc / effectiveDocH) * 100));
  const scrollPctEnd = hasOffscreenBelow ? Math.min(99, rawScrollPctEnd) : rawScrollPctEnd;
  const screensAbove = Math.round((visTopDoc / vvH) * 10) / 10;
  const screensBelow = Math.round((Math.max(0, effectiveDocH - visBotDoc) / vvH) * 10) / 10;

  // Lois 1 & 2 (absorption d'enceinte interactive + épissure prose ↔ liens + lignes de code)
  const pairs = productPairs(rawInViewIds, world);
  const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion(rawInViewIds, world, pairs, opts.taintedValues);
  const runs = visibleCodeLines(world, opts.taintedBackendIds);
  if (runs.size) {
    const visible = new Set(rawInViewIds);
    for (const [head, { ids, text }] of runs) {
      if (!ids.every((id) => visible.has(id) && !absorbed.has(id))) continue;
      const safe = cleanInline(text, 800, opts.taintedValues).replace(/\[@/g, '[ @');
      splicedProseText.set(head, { text: safe, code: true });
      for (const id of ids.slice(1)) absorbed.add(id);
    }
  }
  const inViewIds = rawInViewIds.filter((id) => !absorbed.has(id));
  const inViewSet = new Set(inViewIds);
  const context = repeatedControlContext(inViewIds, world, opts);
  const numberHints: NumberHints = new Map();

  // Consommation stricte des labels & messages d'erreur effectivement rendus sur leur contrôle
  const sectionHeadIds = new Set<number>();
  for (const dsts of world.edges.textOfSection.values()) {
    for (const h of dsts) sectionHeadIds.add(h);
  }
  const consumed = new Set<number>();
  let interactiveCount = 0;
  for (const id of inViewIds) {
    const nd = world.nodes[id];
    if (nd.interactive) interactiveCount++;
    if (!isFormControl(nd)) continue;
    const rawCtrlLbl = world.labelOf(id);
    const renderedLblNorm = normCmp(rawCtrlLbl);
    if (rawCtrlLbl) {
      const ctrlMaxLen = renderedLabelMaxLen(nd);
      for (const li of world.edges.labeledBy.get(id) ?? []) {
        const lNode = world.nodes[li];
        if (!inViewSet.has(li) || !lNode || sectionHeadIds.has(li)) continue;
        if (lNode.interactive && lNode.atom.tag !== 'LABEL') continue;
        if (/^H[1-6]$/.test(lNode.atom.tag)) continue;
        // The header of a column names the field and still heads its column.
        if (lNode.atom.tag === 'TH' || lNode.atom.tableCell?.columnHeader) continue;
        const lTxt = lNode.atom.texte.trim();
        const lNorm = normCmp(lTxt);
        if (isFormControl(lNode)) {
          const label = lNode.atom;
          const field = nd.atom;
          if (
            label.tag !== 'LABEL' ||
            label.roleAttr ||
            label.isEditable ||
            pickerLabelBids.has(label) ||
            label.frameSessionId !== field.frameSessionId ||
            label.frameId !== field.frameId ||
            !field.externalLabelBids?.includes(label.backendId) ||
            lNorm !== renderedLblNorm
          ) {
            continue;
          }
        }
        if (lTxt.length > 0 && lTxt.length <= 80 && lNorm && coversRenderedLabelText(rawCtrlLbl, ctrlMaxLen, lNorm)) {
          consumed.add(li);
        }
      }
    }
    if (!nd.guard.isInvalid) continue;
    for (const ei of world.edges.errorsOf.get(id) ?? []) {
      const eNode = world.nodes[ei];
      const eTxt = cleanInline(eNode?.atom.texte || '', 72, opts.taintedValues);
      if (inViewSet.has(ei) && eNode && !eNode.interactive && eTxt.length > 0) {
        consumed.add(ei);
        break;
      }
    }
  }

  const visibleTables = indexVisibleTables(inViewIds, world, consumed);
  if (pairs) {
    for (const [id, other] of pairs) {
      if (!inViewSet.has(id) || consumed.has(id) || visibleTables.has(id)) {
        pairs.delete(id);
        pairs.delete(other);
      }
    }
  }

  // Loi 3 : Macro-régions (`OVERLAY`, `TOP_BAR`, `LEFT_RAIL`, `MAIN`, `RIGHT_RAIL`, `BOTTOM_BAR`)
  const { overlayIds, topBarIds, leftRailIds, mainIds, rightRailIds, footerIds } = partitionMacroRegions(
    inViewIds,
    world,
    visibleTables,
    pairs,
    vw,
    scrollY,
  );

  // En-tête + télémétrie + diff temporel `CrossTimeMagno` (avec déduplication `Δ`)
  const today = new Date().toISOString().slice(0, 10);
  const trulyAllVisible =
    effectiveDocH <= vvH + 60 && !hasOffscreenBelow && !hasOffscreenAbove && visTopDoc <= 4;
  const pxBelow = Math.max(1, Math.round(effectiveDocH - visBotDoc));
  const aboveSuffix =
    screensAbove >= 0.4
      ? ` · ${screensAbove} screens above`
      : hasOffscreenAbove && visTopDoc > 0
        ? ` · ${Math.round(visTopDoc)}px above`
        : '';
  const belowSuffix =
    screensBelow >= 0.4
      ? ` · ${screensBelow} screens below`
      : hasOffscreenBelow
        ? ` · ${pxBelow}px below`
        : ' · bottom';
  const scrollSummary = trulyAllVisible
    ? '100% visible'
    : `${scrollPctStart}–${scrollPctEnd}% (${Math.round(visTopDoc)}/${Math.round(effectiveDocH)}px${aboveSuffix}${belowSuffix})`;

  const out: string[] = [];
  const sections: ViewSection[] = [];
  // Strict optical parity: omit unrendered HTML `<title>` from the 1D header so prompt injections
  // placed in `<title>` never reach the LLM (the visible URL and painted `# H1` remain in view).
  const safeUrl = sanitizeDisplayUrl(redactTaintedText(world.url, opts.taintedValues));
  out.push(`# [${world.scene12} ${world.sceneConf.toFixed(2)}] ${safeUrl}`);
  out.push(`# viewport: ${world.viewport.width}x${world.viewport.height} | scroll: ${scrollSummary} | today: ${today}${world.loading ? ' | LOADING' : ''}`);
  if (world.pageSignals?.httpStatus && world.pageSignals.httpStatus >= 400 && !world.pageSignals.antiBot?.blocked) {
    out.push('# HTTP ' + world.pageSignals.httpStatus + ' — main document request failed');
  }
  if (world.pageSignals?.pdfDocument) {
    out.push('# [PDF_DOCUMENT] Native PDF viewer cannot be read as DOM text.');
  } else if (world.pageSignals?.embeddedPdf) {
    if (world.pdf?.embedded && !world.pdf.error && world.pdf.numPages > 0) {
      const eTitle = world.pdf.title ? ` ${JSON.stringify(cleanInline(world.pdf.title, 60, opts.taintedValues))}` : '';
      out.push(`# [EMBEDDED_PDF]${eTitle} page ${world.pdf.activePage}/${world.pdf.numPages} (use observe({pdf_page}) to flip pages)`);
    } else if (world.pdf?.embedded && world.pdf.error) {
      out.push(`# [EMBEDDED_PDF] ${cleanInline(world.pdf.errorMessage || 'Embedded PDF could not be read.', 140, opts.taintedValues)}`);
    } else {
      out.push('# [EMBEDDED_PDF] Page contains an embedded PDF viewer whose text cannot be read as DOM text.');
    }
  }
  if (world.pageSignals?.antiBot?.blocked) {
    const ab = world.pageSignals.antiBot;
    out.push(`# anti_bot: blocked (${ab.kind}: ${cleanInline(ab.reason, 80, opts.taintedValues)}) — WAF/anti-bot challenge detected; do not retry blindly`);
  } else if (world.pageSignals?.consentWall) {
    out.push('# consent_wall: accept_or_subscribe (no visible reject button detected)');
  }

  let meaningfulDeltaCount = 0;
  if (world.temporalMode) {
    for (const id of inViewIds) if (isMeaningfulDelta(world.nodes[id], world, false)) meaningfulDeltaCount++;
  }
  const suppressDelta = world.temporalMode && inViewIds.length >= 12 && meaningfulDeltaCount > inViewIds.length * 0.45;
  const headerDeltaIds = new Set<number>();

  if (world.temporalMode || world.controlChanges?.length || world.remountedControlChanges?.length) {
    const observed = (world.controlChanges ?? []).filter((c) => inViewSet.has(c.nodeIdx));
    const changed = observed.slice(0, 8).map((c) => {
      headerDeltaIds.add(c.nodeIdx);
      return `@${c.nodeIdx}:${c.kind}`;
    });
    const hints = (world.remountedControlChanges ?? []).filter((c) => inViewSet.has(c.nodeIdx));
    for (const hint of hints.slice(0, 8 - changed.length)) {
      headerDeltaIds.add(hint.nodeIdx);
      changed.push(`@${hint.nodeIdx}:possible_${hint.kind}(remount)`);
    }
    const predicted = inViewIds
      .map((id) => world.nodes[id])
      .filter((nd) => !headerDeltaIds.has(nd.idx) && isMeaningfulDelta(nd, world, suppressDelta))
      .slice(0, 8 - changed.length);
    for (const nd of predicted) {
      headerDeltaIds.add(nd.idx);
      changed.push(`@${nd.idx}:${nd.delta8}`);
    }
    const omitted = observed.length + hints.length - 8;
    if (omitted > 0) changed.push(`+${omitted} more control changes`);
    const source = world.controlChangeSource === 'observation' ? ' between_reads' : '';
    const simPart = world.semanticSimilarity !== null ? `sim=${world.semanticSimilarity.toFixed(2)}` : '';
    if (world.noOpAction) {
      out.push(`# Δ t-1→t: no_visible_change (${simPart || 'sim=1.00'} — no visible effect yet)`);
    } else if (changed.length || world.pageChanged) {
      out.push(
        `# Δ t-1→t: ${world.pageChanged ? 'page_changed' : 'same_page'}${source}${simPart ? ` (${simPart})` : ''}${changed.length ? ` | ${changed.join(', ')}` : ''}`,
      );
    }
  }

  let optional = '';
  if (world.nativeWebMcp.length > 0) {
    const safeNativeNames = world.nativeWebMcp
      .map((t) => sanitizePerceptualText(String(t?.name ?? '')).clean.replace(/[\x00-\x1f\x7f\r\n]+/g, '').trim())
      .filter((nm) => SAFE_NATIVE_WEBMCP_NAME_RE.test(nm))
      .slice(0, 8);
    if (safeNativeNames.length > 0) optional = `\n# native_webmcp: ${safeNativeNames.join(', ')}`;
  }

  // 1. OVERLAY
  if (overlayIds.length > 0) {
    const hdr = world.blockingOverlay ? '## OVERLAY (blocking)' : '## OVERLAY / POPOVER';
    const overlay: ViewSection = { area: 'overlay', title: hdr, lines: [] };
    sections.push(overlay);
    const layerGroups = new Map<string, { zPlane: number; maxPo: number; ids: number[] }>();
    for (const oid of overlayIds) {
      const a = world.nodes[oid].atom;
      const key = `${a.zPlane}:${a.fixedRootId > 0 ? a.fixedRootId : 0}`;
      let g = layerGroups.get(key);
      if (!g) {
        g = { zPlane: a.zPlane, maxPo: a.paintOrder, ids: [] };
        layerGroups.set(key, g);
      }
      if (a.paintOrder > g.maxPo) g.maxPo = a.paintOrder;
      g.ids.push(oid);
    }
    const orderedLayers = [...layerGroups.values()].sort((a, b) => b.zPlane - a.zPlane || b.maxPo - a.maxPo);
    for (const layer of orderedLayers) {
      overlay.lines.push(
        ...renderFlowRegion(layer.ids, world, consumed, splicedProseText, {
          visibleTables,
          context,
          numberHints,
          includeUrls: opts.includeUrls,
          suppressDelta,
          headerDeltaIds,
          taintedValues: opts.taintedValues,
          taintedBackendIds: opts.taintedBackendIds,
        }),
      );
    }
    if (world.blockingOverlay) {
      const hiddenOverlayBelow = world.nodes.some(
        (nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && nd.atom.zPlane >= 1 && !nd.atom.inViewport && nd.atom.vpRect[1] >= vvY1 - 8,
      );
      const hasScrollableOverlayBox = world.retina.champ.boites.some((b) => b.zPlane >= 1 && !b.isScrim && b.scrollable && b.vpRect[3] >= 240);
      const overlayReachesBottomWithoutAction =
        !overlayIds.some((oid) => {
          const on = world.nodes[oid];
          return on.interactive && (on.atom.isNativeButton || on.atom.roleAttr === 'button' || on.role40 === 'OBSTACLE_EXIT' || on.causal8 === 'DISMISS_OVERLAY') && on.atom.vpRect[1] >= vvOy + 120;
        }) &&
        overlayIds.some((oid) => world.nodes[oid].atom.vpRect[1] + world.nodes[oid].atom.vpRect[3] >= vvY1 - 28);
      if (hiddenOverlayBelow || hasScrollableOverlayBox || overlayReachesBottomWithoutAction) {
        overlay.lines.push({ text: '[Overlay scrollable — scroll("down") reveals more options inside this dialog]', ids: [] });
      }
    }
  } else if (world.hasScrim && world.occludedCount >= 5) {
    out.push(`\n## OVERLAY (blocking modal backdrop — ${world.occludedCount} elements occluded)`);
  }

  // 2. TOP_BAR / MAIN / RAILS / BOTTOM_BAR
  const changedSet = new Set([...(world.controlChanges ?? []), ...(world.remountedControlChanges ?? [])].map((c) => c.nodeIdx));
  const important = (id: number) => changedSet.has(id) || Boolean(world.nodes[id].validationIssue);
  const compactOpts = {
    includeUrls: false,
    compact: true,
    suppressDelta,
    headerDeltaIds,
    context,
    numberHints,
    taintedValues: opts.taintedValues,
    taintedBackendIds: opts.taintedBackendIds,
  };

  const appendBar = (ids: number[], top: boolean) => {
    if (!ids.length) return;
    const ordered = xyCut2DTo1D(ids.filter((i) => !consumed.has(i)), world.nodes);
    const limit = top ? 18 : scrollPctEnd >= 82 ? 20 : 8;
    const fields: ViewLine[] = [];
    const nav: ViewLine[] = [];
    let toolbarCount = 0;
    for (const id of ordered) {
      const nd = world.nodes[id];
      const field = top && isFormControl(nd);
      const toolbar = toolbarGlyphs.has(nd.atom);
      if (!field && !toolbar && !focus && nav.length - toolbarCount >= limit && !important(id)) continue;
      const text = renderNodePiece(nd, world, splicedProseText, compactOpts);
      if (!text) continue;
      if (field) fields.push({ text, ids: [id], join: ' ' });
      else {
        nav.push({ text, ids: [id], join: ' · ' });
        if (toolbar) toolbarCount++;
      }
    }
    if (fields.length && nav.length) nav[0].join = ' | ';
    const extra = ordered.length - fields.length - nav.length;
    if (nav.length && extra > 0) nav[nav.length - 1].text += ' (+' + extra + ')';
    const lines = [...fields, ...nav];
    if (lines.length) sections.push({ area: top ? 'bar' : 'footer', title: top ? '## TOP_BAR' : '## BOTTOM_BAR', lines });
  };
  appendBar(topBarIds, true);

  const mainRaw = renderFlowRegion(mainIds, world, consumed, splicedProseText, {
    visibleTables,
    pairs,
    context,
    numberHints,
    includeUrls: opts.includeUrls,
    suppressDelta,
    headerDeltaIds,
    taintedValues: opts.taintedValues,
    taintedBackendIds: opts.taintedBackendIds,
  });
  const main = collapseStructuralMapPins(mainRaw, world, focus);
  if (world.blockingOverlay && world.occludedCount > 0 && (overlayIds.length > 0 || world.hasScrim)) {
    main.unshift({
      text: mainIds.length
        ? `[Note: ${world.occludedCount} elements occluded by blocking overlay above — dismiss overlay to reveal hidden content]`
        : '[Occluded by blocking overlay above — dismiss overlay to see page content]',
      ids: [],
    });
  }
  if (main.length) sections.push({ area: 'main', title: '## MAIN', lines: main });

  const appendRail = (ids: number[], title: string) => {
    const lines = renderFlowRegion(ids, world, consumed, splicedProseText, compactOpts);
    if (!lines.length) return;
    const hasProduct = (line: ViewLine) =>
      line.ids.length > 1 &&
      line.ids.some((id) => world.nodes[id].role40 === 'PRICE_VALUE') &&
      line.ids.some((id) => world.nodes[id].interactive && world.nodes[id].role40 === 'CARD_LINK');
    if (focus || lines.some((line) => line.table || line.ids.some(important) || hasProduct(line))) {
      sections.push({ area: 'rail', title, lines });
      return;
    }
    const packed: ViewLine[] = [];
    let run = 0;
    const isRailFacetCue = (line: ViewLine) =>
      line.text.startsWith('#') ||
      /\b(?:show\s+more|view\s+all|see\s+more|more\s+options|show\s+all|voir\s+plus|plus\s+de\s+filtres)\b/i.test(line.text) ||
      line.ids.some((id) => {
        const nd = world.nodes[id];
        return nd.role40 === 'HEADING_SECTION' || nd.role40 === 'DISCLOSURE_TOGGLE' || /:\s*$/.test((nd.atom.texte || '').trim());
      });
    const push = (line: ViewLine) => {
      const last = packed.at(-1);
      const short = (s: string) => !s.startsWith('#') && !s.startsWith('|') && s.length <= 72;
      if (
        last &&
        !isRailFacetCue(line) &&
        !last.text.startsWith('(+') &&
        short(last.text) &&
        short(line.text) &&
        last.text.length + line.text.length + 3 <= 115
      ) {
        last.text += ' · ' + line.text;
        last.ids.push(...line.ids);
      } else packed.push(line);
    };
    const flush = () => {
      if (run > 5) push({ text: `(+${run - 5} more filters — use find("...") or scroll)`, ids: [] });
      run = 0;
    };
    for (const line of lines) {
      const nd = line.ids.length === 1 ? world.nodes[line.ids[0]] : undefined;
      const kind = nd?.interactive ? controlKindTag(nd) : '';
      if (title === '## LEFT_RAIL' && (kind === 'checkbox' || kind === 'radio') && nd?.atom.checked === false) {
        if (++run > 5) continue;
      } else flush();
      push(line);
    }
    flush();
    const clipped = packed.filter(
      (line, i) =>
        i < 36 ||
        isRailFacetCue(line) ||
        line.ids.some((id) => {
          const a = world.nodes[id].atom;
          return a.checked || a.selected || a.expanded;
        }),
    );
    if (clipped.length < packed.length) clipped.push({ text: `(+${packed.length - clipped.length} more lines in rail)`, ids: [] });
    sections.push({ area: 'rail', title, lines: clipped });
  };
  appendRail(leftRailIds, '## LEFT_RAIL');
  appendRail(rightRailIds, '## RIGHT_RAIL');
  if (world.pdf?.embedded && !world.pdf.error && world.pdf.layout) {
    const embBudget = Math.min(4_000, Math.max(600, Math.floor(maxChars * 0.45)));
    const embMd = renderPdfPageMarkdown(world.pdf.layout, Math.max(1, world.pdf.numPages), {
      maxChars: embBudget,
      taintedValues: opts.taintedValues,
      embedded: true,
    });
    if (embMd) {
      sections.push({
        area: 'main',
        title: `## EMBEDDED_PDF (page ${world.pdf.activePage}/${Math.max(1, world.pdf.numPages)})`,
        lines: embMd.split('\n').map((line) => ({ text: line, ids: [] })),
      });
    }
  }
  appendBar(footerIds, false);

  // 3. Radar hors-écran (`above_fold` + `below_fold` plafonné à 5 × 36 chars)
  const radarLines: string[] = [];
  const shortRadar: string[] = [];
  const addRadar = (direction: string, marks: typeof offscreenLandmarks, total: number) => {
    if (!marks.length) return;
    const render = (count: number) => {
      const items = marks.slice(0, count).map((l) => '[y=' + l.y + '] ' + JSON.stringify(l.text));
      return '# ' + direction + ': ' + items.join(' · ') + (total > count ? ' (+' + (total - count) + ' more)' : '');
    };
    radarLines.push(render(marks.length));
    shortRadar.push(render(1));
  };
  if (!includeOffscreen && (offscreenLandmarks.length > 0 || offscreenInteractiveBelow.length > 0)) {
    const dedupMarks = (arr: Array<{ y: number; text: string; priority: number }>) => {
      const seenNorm: string[] = [];
      return arr.filter((l) => {
        const k = normCmp(l.text);
        if (!k || seenNorm.some((s) => s === k || (s.length >= 4 && (k.startsWith(s) || s.startsWith(k))))) return false;
        seenNorm.push(k);
        return true;
      });
    };
    const pickTopByReadingOrder = (arr: Array<{ y: number; text: string; priority: number }>, limit: number) => {
      if (arr.length <= limit) return arr.sort((a, b) => a.y - b.y);
      return [...arr]
        .sort((a, b) => b.priority - a.priority || a.y - b.y)
        .slice(0, limit)
        .sort((a, b) => a.y - b.y);
    };
    if (visTopDoc > 200) {
      const aboveAll = dedupMarks(offscreenLandmarks.filter((l) => l.y < visTopDoc - 20));
      addRadar('above_fold', pickTopByReadingOrder(aboveAll, 4), aboveAll.length);
    }
    const belowLandmarks = dedupMarks(offscreenLandmarks.filter((l) => l.y >= visBotDoc - 20));
    const belowAll = belowLandmarks.length > 0 ? belowLandmarks : dedupMarks(offscreenInteractiveBelow);
    addRadar('below_fold', pickTopByReadingOrder(belowAll, 5), belowAll.length);
  }

  const unmatchedMaxChars = focus && opts.maxChars === undefined ? 12_000 : maxChars;
  const scrub = (s: string) => redactTaintedText(s.replace(/\n{3,}/g, '\n\n').trim(), opts.taintedValues);
  const fitted = fitView(
    world,
    sections,
    scrub(out.join('\n')),
    optional,
    scrub(radarLines.join('\n')),
    scrub(shortRadar.join('\n')),
    maxChars,
    focus,
    scrub,
    action,
    unmatchedMaxChars,
  );
  const text = applyNumberHints(fitted.text, numberHints, fitted.budget, opts.taintedValues);

  return {
    text,
    scene12: world.scene12,
    sceneConf: Math.round(world.sceneConf * 100) / 100,
    visibleNodes: inViewIds.length,
    totalNodes: world.nodes.length,
    interactiveCount,
    blockingOverlay: world.blockingOverlay,
    scrollPctStart,
    scrollPctEnd,
    screensBelow,
    screensAbove,
    tokenEstimate: Math.ceil(text.length / 4),
    ...(world.pageSignals?.antiBot ? { antiBot: world.pageSignals.antiBot } : {}),
    ...(world.pageSignals?.httpStatus !== undefined ? { httpStatus: world.pageSignals.httpStatus } : {}),
    ...(world.pageSignals?.consentWall ? { consentWall: true } : {}),
  };
}
