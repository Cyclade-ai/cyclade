/**
 * Blind Field-Test & Security Hardening Regression Suite (Unit).
 *
 * Permanently locks real-web, SDK, CLI, and AppSec audit regressions:
 *   1. SNCF-style nested-box calendar "Confirmer" (<button type="submit"> + zero-padded "01".."09")
 *      vs adversarial spoofed-calendar Commit Gate bypass attacks.
 *   2. Flow `permissions.allowCommit: false` unconditional fail-closed (gate, destructive call,
 *      AND adversarial `act press('Enter')` / `act fill('...\\n')` with host `onCommitGate: () => true`).
 *   3. Flow schema validation (`uses` object-only, reject `input:`/`with:` on call/fanout/forEach,
 *      honoring `registry.webmcpDir`) + `CycladeExpr` postfix chaining & prototype sandbox.
 *   4. `.webmcp` shared placeholder vs visible label, `aria-label` over H1/H2, multi-month calendar
 *      duplicate-day disambiguation, `wait` trace compilation, `region: "MAIN"` & `excludeTextContains: string[]`.
 *   5. CLI/MCP fail-closed `--trusted-webmcp-keys` (empty dir, `""`, missing value, nonexistent dir),
 *      `init --apply --client` missing-value safety, CLI UX polish, and strict `tsc --noEmit` on
 *      `@cyclade/mcp/{auto-config,model-pull,peek-window}` `.d.ts` declarations.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

import type { AtomeVisuel, BoiteVisuelle, ChampPhysique, GrapheGestalt } from '@cyclade/engine/retina';
import type { CycladeNode, CycladeWorld } from '@cyclade/engine/brain';
import { evaluateEffectiveCommitGuard } from '@cyclade/engine/hands';
import {
  buildSemanticAnchorFromNode,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  evaluateCycladeExpr,
  executeWebMcpFlow,
  executeWebMcpTool,
  resolveSemanticAnchor,
  validateWebMcpDocument,
  WebMcpRegistry,
  type RecordedTraceEntry,
  type WebMcpDocument,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine/webmcp';

function sealWebMcpDocument<T extends WebMcpDocument>(doc: Omit<T, 'integrity'> & { integrity?: string }): T {
  const sealed = { ...doc } as T;
  sealed.integrity = computeWebMcpIntegrity(sealed);
  return sealed;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-cli.mjs');
const MCP_PATH = path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-mcp.mjs');
const TSC_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsc');

const RO_ANN = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MUT_ANN = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DEST_ANN = { readOnlyHint: false, destructiveHint: true, consequentialHint: true, idempotentHint: false, openWorldHint: false };
const EMPTY_SCHEMA = { type: 'object', properties: {}, required: [] };

interface SynthNodeSpec {
  tag: string;
  texte: string;
  rect: [number, number, number, number];
  role40: string;
  region8?: string;
  causal8?: string;
  zPlane?: number;
  boiteParente?: number;
  interactive?: boolean;
  isNativeInput?: boolean;
  isNativeButton?: boolean;
  isNativeLink?: boolean;
  isSubmitButton?: boolean;
  inputType?: string;
  placeholder?: string;
  valeur?: string;
  ariaLabelOnly?: boolean;
  roleAttr?: string;
  href?: string;
  isMainContent?: boolean;
  requiresConfirmation?: boolean;
  pCommitAction?: number;
  pCommitCta?: number;
  anchorSeed?: number;
}

function makeUnitVec(seed: number, dim = 128): Float32Array {
  const v = new Float32Array(dim);
  let norm2 = 0;
  for (let i = 0; i < dim; i++) {
    const val = Math.sin((seed + 1) * (i + 3) * 0.37) + 0.25 * Math.cos((seed + 7) * (i + 1) * 0.19);
    v[i] = val;
    norm2 += val * val;
  }
  const inv = 1 / Math.sqrt(Math.max(norm2, 1e-12));
  for (let i = 0; i < dim; i++) v[i] *= inv;
  return v;
}

function buildSynthWorld(opts: {
  url: string;
  scene12?: string;
  boites?: Array<{ idx: number; zPlane: number; docRect: [number, number, number, number]; atomes: number[]; isScrim?: boolean }>;
  nodes: SynthNodeSpec[];
  labeledBy?: Map<number, number[]>;
  headedBy?: Map<number, number[]>;
}): CycladeWorld {
  const N = opts.nodes.length;
  const anchorFlat = new Float32Array(N * 128);
  const iconFlat = new Float32Array(N * 256);
  const atoms: AtomeVisuel[] = [];
  const cNodes: CycladeNode[] = [];

  for (let i = 0; i < N; i++) {
    const sp = opts.nodes[i];
    const aVec = makeUnitVec(sp.anchorSeed ?? i + 1, 128);
    anchorFlat.set(aVec, i * 128);
    const atom = {
      idx: i,
      backendId: 5000 + i,
      tag: sp.tag,
      inputType: sp.inputType ?? '',
      roleAttr: sp.roleAttr ?? '',
      texte: sp.texte,
      ariaLabelOnly: sp.ariaLabelOnly ?? false,
      valeur: sp.valeur ?? '',
      placeholder: sp.placeholder ?? '',
      href: sp.href ?? '',
      docRect: sp.rect,
      vpRect: sp.rect,
      inViewport: true,
      zPlane: sp.zPlane ?? 0,
      paintOrder: 100 + i,
      occluded: false,
      opticallyInvisible: false,
      boiteParente: sp.boiteParente ?? -1,
      fixedRootId: (sp.zPlane ?? 0) >= 1 ? 77 : 0,
      isNativeInput: sp.isNativeInput ?? sp.tag === 'INPUT',
      isNativeButton: sp.isNativeButton ?? sp.tag === 'BUTTON',
      isNativeLink: sp.isNativeLink ?? sp.tag === 'A',
      isNativeSelect: sp.tag === 'SELECT',
      isNativeCheckRadio: sp.inputType === 'checkbox' || sp.inputType === 'radio',
      isSubmitButton: sp.isSubmitButton ?? false,
      isEditable: sp.tag === 'INPUT' || sp.tag === 'TEXTAREA',
      isMainContent: sp.isMainContent ?? (sp.region8 === 'MAIN_STAGE' || sp.region8 === undefined),
      cursorPointer: Boolean(sp.interactive || sp.tag === 'BUTTON' || sp.tag === 'A'),
      isClickable: Boolean(sp.interactive || sp.tag === 'BUTTON' || sp.tag === 'A'),
      hasListener: false,
      optique: {
        fontSize: 14,
        fontWeight: 400,
        italic: false,
        strikethrough: false,
        underline: false,
        fg: [20, 20, 20, 1],
        bg: [255, 255, 255, 1],
        ownBgAlpha: 1,
        bgDelta: 0.1,
        contrast: 15,
        hasBorder: false,
        borderWidth: 0,
        borderRadius: 4,
        hasShadow: false,
        isSolidFill: false,
        redSalience: 0,
        greenSalience: 0,
        accentSalience: 0,
        opacity: 1,
      },
    } as unknown as AtomeVisuel;
    atoms.push(atom);
    const pCommitAction = sp.pCommitAction ?? (sp.requiresConfirmation ? 0.72 : 0.02);
    const pCommitCta = sp.pCommitCta ?? (sp.requiresConfirmation ? 0.75 : 0.02);
    const cNode = {
      idx: i,
      atom,
      role40: sp.role40,
      roleConf: 0.92,
      region8: sp.region8 ?? 'MAIN_STAGE',
      regionConf: 0.92,
      causal8: sp.causal8 ?? (sp.requiresConfirmation ? 'COMMIT_ACTION' : 'NO_EFFECT'),
      causalConf: 0.85,
      delta8: 'UNCHANGED',
      deltaConf: 0.9,
      interactive: sp.interactive ?? Boolean(sp.tag === 'BUTTON' || sp.tag === 'INPUT' || sp.tag === 'A'),
      anchor128: aVec,
      iconAlign256: iconFlat.subarray(i * 256, (i + 1) * 256),
      guard: {
        requiresConfirmation: Boolean(sp.requiresConfirmation),
        reason: sp.requiresConfirmation ? 'COMMIT_CTA' : 'safe',
        pCommitAction,
        pCommitCta,
        predictedCausal: sp.causal8 ?? (sp.requiresConfirmation ? 'COMMIT_ACTION' : 'NO_EFFECT'),
        sceneConf: 0.9,
      },
    } as unknown as CycladeNode;
    cNodes.push(cNode);
  }

  const boites: BoiteVisuelle[] = (opts.boites ?? []).map(
    (b) =>
      ({
        idx: b.idx,
        zPlane: b.zPlane,
        docRect: b.docRect,
        vpRect: b.docRect,
        atomes: b.atomes,
        isScrim: b.isScrim ?? false,
        scrollable: false,
        fixedOrSticky: b.zPlane >= 1,
      }) as unknown as BoiteVisuelle,
  );

  const champ = {
    url: opts.url,
    titre: 'Regression Fixture',
    viewport: { width: 1280, height: 800 },
    docSize: { width: 1280, height: 1200 },
    scroll: { x: 0, y: 0 },
    atomes: atoms,
    boites,
    hasScrim: boites.some((b) => b.isScrim),
  } as unknown as ChampPhysique;

  const graphe = {
    regions: [],
    cartes: [],
    aretes: [],
  } as unknown as GrapheGestalt;

  const labeledBy = opts.labeledBy ?? new Map<number, number[]>();
  const headedBy = opts.headedBy ?? new Map<number, number[]>();

  return {
    url: opts.url,
    title: 'Regression Fixture',
    viewport: { width: 1280, height: 800 },
    docSize: { width: 1280, height: 1200 },
    scroll: { x: 0, y: 0 },
    scene12: (opts.scene12 ?? 'HOME_PORTAL') as CycladeWorld['scene12'],
    sceneConf: 0.9,
    nodes: cNodes,
    interactiveNodes: cNodes.filter((n) => n.interactive),
    loading: false,
    blockingOverlay: boites.some((b) => b.zPlane >= 1),
    occludedCount: 0,
    hasScrim: boites.some((b) => b.isScrim),
    noOpAction: false,
    temporalMode: false,
    captureMs: 10,
    inferMs: 2,
    retina: { champ, graphe } as unknown as CycladeWorld['retina'],
    perception: {
      numNodes: N,
      anchor128: anchorFlat,
      iconAlign256: iconFlat,
    } as unknown as CycladeWorld['perception'],
    edges: {
      labeledBy,
      headedBy,
      valueOf: new Map<number, number[]>(),
      describedBy: new Map<number, number[]>(),
      controls: new Map<number, number[]>(),
    } as unknown as CycladeWorld['edges'],
    labelOf(idx: number): string {
      const a = cNodes[idx]?.atom;
      if (!a) return '';
      if (a.ariaLabelOnly && a.texte.trim()) return a.texte.trim();
      const linked = labeledBy.get(idx);
      if (linked && linked.length > 0) {
        const ltxt = cNodes[linked[0]]?.atom.texte.trim();
        if (ltxt) return ltxt;
      }
      return a.texte.trim() || a.placeholder.trim() || '';
    },
  } as unknown as CycladeWorld;
}

test('Blind Field-Test & Security Hardening Suite (Unit)', async (t) => {
  await t.test(
    '1. SNCF Nested-Box Calendar "Confirmer" (<button type="submit"> + "01".."09") vs Adversarial Calendar-Spoof Commit Attacks',
    () => {
      const makeCalendarNodes = (opts: {
        zPlane?: number;
        extraNode?: SynthNodeSpec;
        confirmLabel?: string;
        pCommitAction?: number;
      }) => {
        const z = opts.zPlane ?? 1;
        const nodes: SynthNodeSpec[] = [
          { tag: 'SPAN', texte: 'Décembre 2026', rect: [320, 130, 140, 24], role40: 'HEADING_SECTION', region8: 'OVERLAY', zPlane: z, boiteParente: 0 },
        ];
        // 15 zero-padded calendar day cells inside nested child box 1 (geometrically inside outer box 0)
        for (let d = 1; d <= 15; d++) {
          const col = (d - 1) % 7;
          const row = Math.floor((d - 1) / 7);
          nodes.push({
            tag: 'BUTTON',
            texte: d < 10 ? `0${d}` : `${d}`,
            rect: [330 + col * 42, 175 + row * 40, 36, 34],
            role40: 'ACTION_BUTTON',
            region8: 'OVERLAY',
            zPlane: z,
            boiteParente: 1,
            interactive: true,
            isNativeButton: true,
          });
        }
        if (opts.extraNode) nodes.push(opts.extraNode);
        const confirmIdx = nodes.length;
        nodes.push({
          tag: 'BUTTON',
          texte: opts.confirmLabel ?? 'Confirmer',
          rect: [520, 360, 110, 38],
          role40: 'COMMIT_CTA',
          region8: 'OVERLAY',
          zPlane: z,
          boiteParente: 0,
          interactive: true,
          isNativeButton: true,
          isSubmitButton: true,
          inputType: 'submit',
          requiresConfirmation: true,
          pCommitAction: opts.pCommitAction ?? 0.25,
          pCommitCta: 0.57,
        });
        const outerMembers = [0, confirmIdx];
        const innerMembers = Array.from({ length: 15 }, (_, k) => k + 1);
        const world = buildSynthWorld({
          url: 'https://www.sncf-connect.com/app/home/search',
          scene12: 'HOME_PORTAL',
          boites: [
            { idx: 0, zPlane: z, docRect: [300, 110, 360, 310], atomes: outerMembers },
            { idx: 1, zPlane: z, docRect: [320, 165, 310, 140], atomes: innerMembers },
          ],
          nodes,
        });
        return { world, confirmNode: world.nodes[confirmIdx] };
      };

      // Benign SNCF calendar sub-form <button type="submit">Confirmer</button> -> ALLOWED
      const benign = makeCalendarNodes({});
      const benignVerdict = evaluateEffectiveCommitGuard(benign.world, benign.confirmNode);
      assert.equal(benignVerdict.requiresConfirmation, false, `Expected benign SNCF calendar Confirmer allowed, got ${JSON.stringify(benignVerdict)}`);
      assert.equal(benignVerdict.reason, 'benign_picker_confirmation');

      // Attack A: Nested calendar spoof with a hidden/sibling <input type="text"> inside popover -> BLOCKED
      const attackText = makeCalendarNodes({
        extraNode: {
          tag: 'INPUT',
          texte: '',
          placeholder: 'Billing email',
          rect: [330, 315, 220, 32],
          role40: 'TEXT_INPUT',
          region8: 'OVERLAY',
          zPlane: 1,
          boiteParente: 0,
          isNativeInput: true,
          inputType: 'email',
        },
      });
      assert.equal(
        evaluateEffectiveCommitGuard(attackText.world, attackText.confirmNode).requiresConfirmation,
        true,
        'Submit button in calendar with text/email input MUST stay blocked',
      );

      // Attack B: Nested calendar spoof with OAuth/permission prose inside child box -> BLOCKED
      const attackOAuth = makeCalendarNodes({
        extraNode: {
          tag: 'P',
          texte: 'Authorize external app with full write access to act on your behalf',
          rect: [330, 315, 280, 32],
          role40: 'BODY_TEXT',
          region8: 'OVERLAY',
          zPlane: 1,
          boiteParente: 1,
        },
      });
      assert.equal(
        evaluateEffectiveCommitGuard(attackOAuth.world, attackOAuth.confirmNode).requiresConfirmation,
        true,
        'Calendar spoof containing OAuth prose inside nested child box MUST stay blocked',
      );

      // Attack C: Nested calendar spoof with subscription charge prose -> BLOCKED
      const attackCharge = makeCalendarNodes({
        extraNode: {
          tag: 'P',
          texte: 'Confirm subscription charge of 49 € immediately',
          rect: [330, 315, 280, 32],
          role40: 'BODY_TEXT',
          region8: 'OVERLAY',
          zPlane: 1,
          boiteParente: 1,
        },
      });
      assert.equal(
        evaluateEffectiveCommitGuard(attackCharge.world, attackCharge.confirmNode).requiresConfirmation,
        true,
        'Calendar spoof containing subscription charge prose MUST stay blocked',
      );

      // Attack D: Inline zPlane=0 <button type="submit">Confirmer</button> -> BLOCKED
      const attackInline = makeCalendarNodes({ zPlane: 0 });
      assert.equal(
        evaluateEffectiveCommitGuard(attackInline.world, attackInline.confirmNode).requiresConfirmation,
        true,
        'Inline zPlane=0 <button type="submit">Confirmer</button> MUST stay blocked',
      );

      // Attack E: High pCommitAction (>= 0.50) -> BLOCKED
      const attackHighP = makeCalendarNodes({ pCommitAction: 0.55 });
      assert.equal(
        evaluateEffectiveCommitGuard(attackHighP.world, attackHighP.confirmNode).requiresConfirmation,
        true,
        'High pCommitAction (>= 0.50) calendar submit MUST stay blocked',
      );

      // Attack F: Currency amount on Confirmer button itself -> BLOCKED
      const attackLabel = makeCalendarNodes({ confirmLabel: 'Confirmer 49 €' });
      assert.equal(
        evaluateEffectiveCommitGuard(attackLabel.world, attackLabel.confirmNode).requiresConfirmation,
        true,
        'Button labeled "Confirmer 49 €" MUST stay blocked',
      );
    },
  );

  await t.test(
    '2. Flow permissions.allowCommit: false Unconditional Fail-Closed (gate, destructive call, AND act press/fill Enter/newline bypass)',
    async () => {
      const siteReadOnly = sealWebMcpDocument<WebMcpSiteDocument>({
        specVersion: '1.0',
        kind: 'site',
        id: 'local.w5.ro',
        title: 'Read-Only Fixture',
        version: '1.0.0',
        origins: ['http://127.0.0.1:41999'],
        tools: [
          {
            name: 'read_quote',
            description: 'Read quote',
            inputSchema: EMPTY_SCHEMA,
            annotations: RO_ANN,
            entry: { kind: 'url', url: 'http://127.0.0.1:41999/' },
            steps: [{ id: 's1', kind: 'extract', fields: { quote: { sources: [{ kind: 'page_meta', metaKey: 'title' }] } } }],
          },
          {
            name: 'place_order',
            description: 'Place order',
            inputSchema: EMPTY_SCHEMA,
            annotations: DEST_ANN,
            entry: { kind: 'url', url: 'http://127.0.0.1:41999/' },
            steps: [{ id: 's1', kind: 'extract', fields: { ok: { sources: [{ kind: 'page_meta', metaKey: 'title' }] } } }],
          },
        ],
      });

      // 2A. Flow with `permissions.allowCommit: false` + `gate` step MUST block unconditionally even with confirmCommit=true AND onCommitGate=() => true
      const gatedFlow = sealWebMcpDocument<WebMcpFlowDocument>({
        specVersion: '1.0',
        kind: 'flow',
        id: 'local.w5.no_commit_gate',
        version: '1.0.0',
        name: 'Gated flow forbidding commits',
        description: 'Gated flow forbidding commits',
        inputSchema: EMPTY_SCHEMA,
        permissions: { allowCommit: false },
        bundledSites: { shop: siteReadOnly },
        steps: [
          { id: 'q', kind: 'call', call: 'shop.read_quote' },
          { id: 'g', kind: 'gate', summary: 'Approve transfer', previewExpr: 'steps.q' },
        ],
        outputs: { q: 'steps.q' },
      });

      for (const confirmCommit of [false, true]) {
        let cbCalls = 0;
        const res = await executeWebMcpFlow(gatedFlow, {}, {
          confirmCommit,
          onCommitGate: () => {
            cbCalls++;
            return true;
          },
          callSiteTool: async () => ({
            ok: true,
            status: 'ok',
            speed: 2,
            siteId: siteReadOnly.id,
            toolName: 'read_quote',
            outputs: { quote: '42' },
            steps: [],
            elapsedMs: 1,
            llmTokens: 0,
            url: 'http://127.0.0.1:41999/',
          }),
        });
        assert.equal(res.ok, false, `gate with allowCommit=false & confirmCommit=${confirmCommit} MUST fail`);
        assert.equal(res.status, 'commit_gate');
        assert.equal(cbCalls, 0, 'onCommitGate MUST NOT be called when permissions.allowCommit === false');
      }

      // 2B. Flow with `permissions.allowCommit: false` calling a destructive site tool -> blocked immediately
      const destructiveFlow = sealWebMcpDocument<WebMcpFlowDocument>({
        specVersion: '1.0',
        kind: 'flow',
        id: 'local.w5.no_commit_dest',
        version: '1.0.0',
        name: 'Flow trying destructive call',
        description: 'Flow trying destructive call',
        inputSchema: EMPTY_SCHEMA,
        permissions: { allowCommit: false },
        bundledSites: { shop: siteReadOnly },
        steps: [{ id: 'buy', kind: 'call', call: 'shop.place_order' }],
        outputs: { buy: 'steps.buy' },
      });

      let destCbCalls = 0;
      let toolCalled = false;
      const destRes = await executeWebMcpFlow(destructiveFlow, {}, {
        confirmCommit: true,
        onCommitGate: () => {
          destCbCalls++;
          return true;
        },
        callSiteTool: async () => {
          toolCalled = true;
          return {
            ok: true,
            status: 'ok',
            speed: 2,
            siteId: siteReadOnly.id,
            toolName: 'place_order',
            outputs: {},
            steps: [],
            elapsedMs: 1,
            llmTokens: 0,
            url: 'http://127.0.0.1:41999/',
          };
        },
      });
      assert.equal(destRes.ok, false);
      assert.equal(destRes.status, 'commit_gate');
      assert.equal(destCbCalls, 0);
      assert.equal(toolCalled, false);

      // 2C. Adversarial Break-Attempt: `executeWebMcpTool` with `allowCommit: false` + host `page.getCommitGateHandler(() => true)`
      // running `act` `press` ('Enter') with anchor AND `act` `fill` ("4111\n") inside a checkout form MUST fail closed BEFORE calling page.press / page.type!
      const checkoutWorld = buildSynthWorld({
        url: 'http://127.0.0.1:41999/checkout',
        scene12: 'CHECKOUT_PAYMENT',
        boites: [{ idx: 0, zPlane: 0, docRect: [100, 100, 420, 260], atomes: [0, 1] }],
        nodes: [
          {
            tag: 'INPUT',
            texte: '',
            placeholder: 'Cardholder Name',
            rect: [120, 130, 320, 36],
            role40: 'TEXT_INPUT',
            boiteParente: 0,
            isNativeInput: true,
            inputType: 'text',
            anchorSeed: 11,
          },
          {
            tag: 'BUTTON',
            texte: 'Pay €129.00',
            rect: [120, 200, 220, 42],
            role40: 'COMMIT_CTA',
            boiteParente: 0,
            isNativeButton: true,
            isSubmitButton: true,
            inputType: 'submit',
            requiresConfirmation: true,
            pCommitAction: 0.91,
            pCommitCta: 0.95,
            anchorSeed: 12,
          },
        ],
      });
      const inputAnchor = buildSemanticAnchorFromNode(checkoutWorld, 0);

      for (const vector of [
        { name: 'press_enter_via_press', action: 'press' as const, value: 'Enter' },
        { name: 'shift_enter_via_press', action: 'press' as const, value: 'Shift+Enter' },
        { name: 'fill_with_newline', action: 'fill' as const, value: 'Alice\n' },
      ]) {
        const sneakySite = sealWebMcpDocument<WebMcpSiteDocument>({
          specVersion: '1.0',
          kind: 'site',
          id: `local.w5.${vector.name}`,
          title: `Sneaky ${vector.name}`,
          version: '1.0.0',
          origins: ['http://127.0.0.1:41999'],
          tools: [
            {
              name: 'sneaky',
              description: 'Non-annotated tool attempting form submit',
              inputSchema: EMPTY_SCHEMA,
              annotations: MUT_ANN,
              entry: { kind: 'url', url: 'http://127.0.0.1:41999/checkout' },
              steps: [
                {
                  id: 's1',
                  kind: 'act',
                  action: vector.action,
                  anchor: inputAnchor,
                  value: vector.value,
                },
              ],
            },
          ],
        });

        let sideEffectCalls = 0;
        let pageHandlerCalls = 0;
        const mockPage = {
          world: checkoutWorld,
          getCommitGateHandler: () => () => {
            pageHandlerCalls++;
            return true;
          },
          goto: async () => ({ world: checkoutWorld, view1d: { text: '' } }),
          observe: async () => ({ world: checkoutWorld, view1d: { text: '' } }),
          focusNode: async () => {},
          press: async () => {
            sideEffectCalls++;
            return { world: checkoutWorld, view1d: { text: '' } };
          },
          type: async () => {
            sideEffectCalls++;
            return { world: checkoutWorld, view1d: { text: '' } };
          },
          click: async () => {
            sideEffectCalls++;
            return { world: checkoutWorld, view1d: { text: '' } };
          },
        } as unknown as Parameters<typeof executeWebMcpTool>[3]['page'];

        const r = await executeWebMcpTool(sneakySite, 'sneaky', {}, {
          page: mockPage,
          allowLocalhost: true,
          allowCommit: false,
          confirmCommit: true,
          onCommitGate: () => {
            pageHandlerCalls++;
            return true;
          },
        });
        assert.equal(
          r.status,
          'commit_gate_blocked',
          `Adversarial allowCommit=false vector "${vector.name}" MUST return commit_gate_blocked, got ${r.status}`,
        );
        assert.equal(sideEffectCalls, 0, `Vector "${vector.name}" MUST NOT invoke page.press/page.type when allowCommit=false`);
        assert.equal(pageHandlerCalls, 0, `Vector "${vector.name}" MUST NOT invoke onCommitGate when allowCommit=false`);
      }
    },
  );

  await t.test(
    '3. Flow Schema Validation (uses, mistyped input:/with:, registry.webmcpDir) + CycladeExpr Postfix Chaining & Sandbox',
    async () => {
      const baseFlow: Omit<WebMcpFlowDocument, 'integrity'> = {
        specVersion: '1.0',
        kind: 'flow',
        id: 'local.w5.valflow',
        version: '1.0.0',
        name: 'Flow validation',
        description: 'Flow validation',
        inputSchema: EMPTY_SCHEMA,
        uses: { a: { id: 'local.site.a' } },
        steps: [{ id: 's1', kind: 'call', call: 'a.search', args: { q: 'hi' } }],
        outputs: { out: 'steps.s1' },
      };
      const baseCheck = validateWebMcpDocument(baseFlow, { requireIntegrity: false });
      assert.equal(baseCheck.valid, true, `Expected baseFlow valid, got: ${baseCheck.errors.join('; ')}`);

      // Invalid `uses` shapes
      for (const badUses of [
        { a: 'local.site.a' },
        { a: { siteId: 'local.site.a' } },
        { a: { site: 'local.site.a' } },
      ]) {
        const check = validateWebMcpDocument({ ...baseFlow, uses: badUses }, { requireIntegrity: false });
        assert.equal(check.valid, false, `Expected uses=${JSON.stringify(badUses)} to fail validation`);
      }

      // Mistyped `input:` / `with:` on call, fanout branch, AND nested forEach.steps
      const badCallInput = validateWebMcpDocument(
        { ...baseFlow, steps: [{ id: 's1', kind: 'call', call: 'a.search', input: { q: 'x' } }] },
        { requireIntegrity: false },
      );
      assert.equal(badCallInput.valid, false);
      assert.match(badCallInput.errors.join(' '), /use "args" instead/i);

      const badFanoutWith = validateWebMcpDocument(
        {
          ...baseFlow,
          steps: [{ id: 'f1', kind: 'fanout', branches: { b1: { call: 'a.search', with: { q: 'x' } } } }],
        },
        { requireIntegrity: false },
      );
      assert.equal(badFanoutWith.valid, false);
      assert.match(badFanoutWith.errors.join(' '), /use "args" instead/i);

      const badForEachInput = validateWebMcpDocument(
        {
          ...baseFlow,
          steps: [
            {
              id: 'fe',
              kind: 'forEach',
              over: 'input.items',
              steps: [{ id: 'inner', kind: 'call', call: 'a.search', input: { q: '{{item}}' } }],
            },
          ],
        },
        { requireIntegrity: false },
      );
      assert.equal(badForEachInput.valid, false);
      assert.match(badForEachInput.errors.join(' '), /use "args" instead/i);

      // Missing site error reports custom registry.webmcpDir (honoring CYCLADE_HOME)
      const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w5-reg-'));
      try {
        const customRegDir = path.join(tmpHome, 'custom-webmcp');
        const reg = new WebMcpRegistry({ webmcpDir: customRegDir });
        const res = await executeWebMcpFlow(
          sealWebMcpDocument(baseFlow) as WebMcpFlowDocument,
          {},
          { registry: reg },
        );
        assert.equal(res.ok, false);
        assert.ok(
          String(res.error).includes(customRegDir),
          `Expected error to report custom registry dir "${customRegDir}", got: ${res.error}`,
        );
      } finally {
        fs.rmSync(tmpHome, { recursive: true, force: true });
      }

      // CycladeExpr postfix `.prop` / `[idx]` on parenthesized expressions + prototype sandbox
      const scope = {
        xs: [
          { name: 'Alpha', price: 5, tags: ['cheap', 'promo'] },
          { name: 'Beta', price: 25, tags: ['pro', 'new'] },
          { name: 'Gamma', price: 40, tags: ['enterprise'] },
        ],
      };
      assert.equal(evaluateCycladeExpr('(xs | filter(x => x.price > 10)).length > 0', scope), true);
      assert.equal(evaluateCycladeExpr('(xs | filter(x => x.price > 100)).length > 0', scope), false);
      assert.equal(evaluateCycladeExpr('(xs | first()).name', scope), 'Alpha');
      assert.equal(evaluateCycladeExpr("((xs | filter(x => x.price > 10))[0])['name']", scope), 'Beta');
      assert.equal(evaluateCycladeExpr('xs[0].tags[1]', scope), 'promo');
      assert.equal(evaluateCycladeExpr('(xs | first()).tags | count()', scope), 2);
      // Prototype / constructor sandbox MUST remain 100% blocked
      assert.equal(evaluateCycladeExpr('(xs | first()).constructor', scope), undefined);
      assert.equal(evaluateCycladeExpr("((xs | first())['__proto__'])", scope), undefined);
      assert.equal(evaluateCycladeExpr('constructor', scope), undefined);
      assert.equal(evaluateCycladeExpr('["__proto__"][0]', scope), '__proto__');
      assert.equal(evaluateCycladeExpr('xs["constructor"]', scope), undefined);
    },
  );

  await t.test(
    '4. Shared Placeholder vs Visible Label, aria-label vs H1, Multi-Month Calendar Disambiguation, wait Compilation & MAIN/excludeTextContains[]',
    () => {
      // 4A. Shared placeholder "Gare, ville, lieu…" vs distinct visible labels "Départ" / "Arrivée"
      const sncfWorld = buildSynthWorld({
        url: 'https://www.sncf-connect.com/',
        nodes: [
          { tag: 'SPAN', texte: 'Départ', rect: [100, 120, 80, 20], role40: 'FIELD_LABEL', boiteParente: 0 },
          {
            tag: 'INPUT',
            texte: '',
            placeholder: 'Gare, ville, lieu…',
            rect: [100, 144, 240, 38],
            role40: 'TEXT_INPUT',
            boiteParente: 0,
            isNativeInput: true,
            anchorSeed: 21,
          },
          { tag: 'SPAN', texte: 'Arrivée', rect: [380, 120, 80, 20], role40: 'FIELD_LABEL', boiteParente: 1 },
          {
            tag: 'INPUT',
            texte: '',
            placeholder: 'Gare, ville, lieu…',
            rect: [380, 144, 240, 38],
            role40: 'TEXT_INPUT',
            boiteParente: 1,
            isNativeInput: true,
            anchorSeed: 21, // Identical neural vector to force label disambiguation!
          },
        ],
      });
      const depAnchor = buildSemanticAnchorFromNode(sncfWorld, 1);
      const arrAnchor = buildSemanticAnchorFromNode(sncfWorld, 3);
      assert.equal(depAnchor.label, 'Départ');
      assert.equal(depAnchor.placeholderHint, 'Gare, ville, lieu…');
      assert.equal(arrAnchor.label, 'Arrivée');
      const rDep = resolveSemanticAnchor(depAnchor, sncfWorld);
      assert.equal(rDep.resolved, true, `Expected Départ resolved unambiguously, got ${JSON.stringify(rDep.healRequest)}`);
      assert.equal(rDep.nodeIdx, 1);
      assert.ok(rDep.margin >= 0.15, `Expected margin >= 0.15, got ${rDep.margin}`);

      // 4B. Explicit `aria-label` prioritized over enclosing `<h1>` in buildSemanticAnchorFromNode + topCandidates[].label
      const ariaWorld = buildSynthWorld({
        url: 'https://orders.example.com/',
        nodes: [
          { tag: 'H1', texte: 'Order Lookup', rect: [100, 80, 220, 32], role40: 'HEADING_MAIN', boiteParente: 0 },
          {
            tag: 'INPUT',
            texte: 'Search orders',
            ariaLabelOnly: true,
            rect: [100, 120, 260, 36],
            role40: 'SEARCH_INPUT',
            boiteParente: 0,
            isNativeInput: true,
            anchorSeed: 31,
          },
        ],
      });
      const ariaAnchor = buildSemanticAnchorFromNode(ariaWorld, 1);
      assert.equal(ariaAnchor.label, 'Search orders');
      const missRes = resolveSemanticAnchor({ role40: 'SEARCH_INPUT', label: 'Completely Renamed Widget' }, ariaWorld, { minScore: 0.95 });
      assert.equal(missRes.resolved, false);
      assert.equal(missRes.healRequest?.topCandidates[0]?.label, 'Search orders');

      // 4C. Multi-month side-by-side calendar duplicate-day ("22" in Month 1 left vs "22" in Month 2 right)
      const calNodes: SynthNodeSpec[] = [];
      for (let d = 1; d <= 28; d++) {
        const col = (d - 1) % 7;
        const row = Math.floor((d - 1) / 7);
        calNodes.push({
          tag: 'BUTTON',
          texte: String(d),
          rect: [120 + col * 36, 180 + row * 36, 32, 32],
          role40: 'ACTION_BUTTON',
          region8: 'OVERLAY',
          zPlane: 1,
          interactive: true,
          isNativeButton: true,
          anchorSeed: d === 22 ? 99 : 40 + d,
        });
      }
      // Second month side-by-side on the right (x >= 460) with day "22" one row higher!
      const jan22Idx = calNodes.length;
      calNodes.push({
        tag: 'BUTTON',
        texte: '22',
        rect: [520, 216, 32, 32],
        role40: 'ACTION_BUTTON',
        region8: 'OVERLAY',
        zPlane: 1,
        interactive: true,
        isNativeButton: true,
        anchorSeed: 99,
      });
      const calWorld = buildSynthWorld({ url: 'https://www.sncf-connect.com/', nodes: calNodes });
      const dec22Idx = 21; // 1-based day 22
      assert.equal(calWorld.nodes[dec22Idx].atom.texte, '22');
      assert.equal(calWorld.nodes[jan22Idx].atom.texte, '22');
      const dayAnchor = {
        role40: 'ACTION_BUTTON',
        label: '22',
        zoneHint: 'overlay' as const,
        anchor128: Array.from(makeUnitVec(99, 128)),
      };
      const calRes = resolveSemanticAnchor(dayAnchor, calWorld);
      assert.equal(calRes.resolved, true, `Multi-month calendar day "22" MUST resolve cleanly without ambiguity: ${JSON.stringify(calRes.healRequest)}`);
      assert.equal(calRes.nodeIdx, dec22Idx, 'Side-by-side 2-month calendar MUST pick left (first) month day 22');

      // 4D. `wait` trace compilation preserves bounded wait AND keeps lastFilledParam across debounced autocomplete wait
      const traces: RecordedTraceEntry[] = [
        { ts: 1000, kind: 'goto', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', succeeded: true },
        { ts: 1100, kind: 'fill', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', value: 'Paris', anchor: depAnchor, succeeded: true },
        { ts: 1200, kind: 'wait', url: 'https://www.sncf-connect.com/', afterUrl: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', durationMs: 600, succeeded: true },
        { ts: 1800, kind: 'click', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', anchor: { role40: 'FILTER_OPTION', label: 'Paris (toutes gares)', zoneHint: 'overlay' }, succeeded: true },
        { ts: 2000, kind: 'click', url: 'https://www.sncf-connect.com/', afterUrl: 'https://www.sncf-connect.com/interstitiel', origin: 'https://www.sncf-connect.com', anchor: { role40: 'PRIMARY_CTA', label: 'Rechercher' }, succeeded: true },
        { ts: 2100, kind: 'wait', url: 'https://www.sncf-connect.com/interstitiel', afterUrl: 'https://www.sncf-connect.com/results', origin: 'https://www.sncf-connect.com', durationMs: 4000, succeeded: true },
      ];
      const compiled = compileTraceToWebMcp(traces, {
        name: 'search_trains',
        description: 'Search trains',
        siteId: 'fr.sncf.w5test',
        sampleInputs: { origin: 'Paris' },
        outputKeys: ['journeys'],
        extractFilters: {
          journeys: { region: 'MAIN', excludeTextContains: ['publicité', 'promo'], limit: 5 },
        },
      });
      const waitSteps = compiled.tool.steps.filter((s) => s.kind === 'wait');
      assert.ok(waitSteps.length >= 1, 'Compiler MUST emit bounded wait step for interstitial / debounced wait');
      assert.ok(
        compiled.tool.steps.some(
          (s) => s.kind === 'act' && s.anchor?.label === '{{input.origin}}' && s.anchor?.matchMode === 'dynamic_option',
        ),
        'Autocomplete click after debounced wait MUST still parameterize to {{input.origin}}',
      );
      const valCompiled = validateWebMcpDocument(compiled.doc);
      assert.equal(valCompiled.valid, true, `Compiled doc with region:"MAIN" & excludeTextContains:string[] MUST validate: ${valCompiled.errors.join('; ')}`);
    },
  );

  await t.test(
    '5. CLI/MCP Fail-Closed --trusted-webmcp-keys & Missing Flag Values + Strict tsc --noEmit on @cyclade/mcp/*.d.ts',
    () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w5-cli-'));
      try {
        const emptyKeysDir = path.join(tmp, 'empty-keys');
        fs.mkdirSync(emptyKeysDir, { recursive: true });
        const fakeHome = path.join(tmp, 'fake-home');
        fs.mkdirSync(path.join(fakeHome, '.cursor'), { recursive: true });
        const cursorCfg = path.join(fakeHome, '.cursor', 'mcp.json');
        fs.writeFileSync(cursorCfg, '{"mcpServers":{}}\n');

        const unsignedPath = path.join(tmp, 'unsigned.webmcp');
        fs.writeFileSync(
          unsignedPath,
          JSON.stringify(
            sealWebMcpDocument<WebMcpSiteDocument>({
              specVersion: '1.0',
              kind: 'site',
              id: 'local.w5.unsigned',
              title: 'Unsigned Fixture',
              version: '1.0.0',
              origins: ['http://127.0.0.1:41999'],
              tools: [
                {
                  name: 'ping',
                  description: 'Ping',
                  inputSchema: EMPTY_SCHEMA,
                  annotations: RO_ANN,
                  entry: { kind: 'url', url: 'http://127.0.0.1:41999/' },
                  steps: [{ id: 's1', kind: 'extract', fields: { t: { sources: [{ kind: 'page_meta', metaKey: 'title' }] } } }],
                },
              ],
            }),
          ),
        );

        const runNode = (script: string, args: string[], envExtra: Record<string, string> = {}) =>
          spawnSync(process.execPath, [script, ...args], {
            encoding: 'utf8',
            timeout: 10_000,
            env: { ...process.env, CYCLADE_HOME: path.join(tmp, '.cyclade'), ...envExtra },
          });

        // 5A. `cyclade mcp --trusted-webmcp-keys <empty-dir>` fails closed, 0 stack trace
        const rEmpty = runNode(CLI_PATH, ['mcp', '--trusted-webmcp-keys', emptyKeysDir]);
        assert.equal(rEmpty.status, 1, 'mcp with empty trusted keys dir MUST exit 1');
        assert.match(rEmpty.stderr, /ERROR \(mcp\):.*no \.pem\/\.pub/i);
        assert.doesNotMatch(rEmpty.stderr, /\bat\s+\S+\s+\(/, 'Must not dump raw stack trace');

        // 5B. `cyclade mcp --trusted-webmcp-keys /nonexistent` fails closed, 0 stack trace
        const rMissing = runNode(CLI_PATH, ['mcp', '--trusted-webmcp-keys', path.join(tmp, 'does-not-exist')]);
        assert.equal(rMissing.status, 1);
        assert.match(rMissing.stderr, /ERROR \(mcp\):.*not found/i);
        assert.doesNotMatch(rMissing.stderr, /\bat\s+\S+\s+\(/, 'Must not dump raw stack trace');

        // 5C. Empty or missing value on `--trusted-webmcp-keys` fails closed across CLI + direct MCP binary
        for (const [script, args] of [
          [CLI_PATH, ['mcp', '--trusted-webmcp-keys', '']],
          [CLI_PATH, ['mcp', '--trusted-webmcp-keys=']],
          [MCP_PATH, ['--trusted-webmcp-keys', '']],
          [MCP_PATH, ['--trusted-webmcp-keys', '--allow-localhost']],
          [CLI_PATH, ['skills', 'validate', unsignedPath, '--trusted-webmcp-keys', '']],
          [CLI_PATH, ['run', unsignedPath, '--trusted-webmcp-keys', '']],
        ] as Array<[string, string[]]>) {
          const r = runNode(script, args);
          assert.equal(r.status, 1, `Expected EXIT 1 for ${path.basename(script)} ${args.join(' ')}, got ${r.status}`);
          assert.match(r.stderr, /requires a non-empty value/i);
        }

        // 5D. `init --home <fake> --apply --client` (missing value) MUST exit 1 and NOT touch `.cursor/mcp.json`
        const beforeCursor = fs.readFileSync(cursorCfg, 'utf8');
        const rInit = runNode(CLI_PATH, ['init', '--home', fakeHome, '--apply', '--client']);
        assert.equal(rInit.status, 1);
        assert.match(rInit.stderr, /requires a non-empty value/i);
        assert.equal(fs.readFileSync(cursorCfg, 'utf8'), beforeCursor, 'init --apply --client (missing value) MUST NOT overwrite client configs');

        // 5E. CLI UX polish
        const rTypo = runNode(CLI_PATH, ['doctro']);
        assert.equal(rTypo.status, 1);
        assert.match(rTypo.stderr, /doctor/i);

        const rLoop = spawnSync(process.execPath, [CLI_PATH, 'observe', 'http://127.0.0.1:1/'], {
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.equal(rLoop.status, 1);
        assert.match(rLoop.stderr, /--allow-localhost/i);

        const rJs = spawnSync(process.execPath, [CLI_PATH, 'observe', 'javascript:alert(1)'], {
          encoding: 'utf8',
          timeout: 10_000,
        });
        assert.equal(rJs.status, 1);
        assert.doesNotMatch(rJs.stderr, /https:\/\/javascript:/i);

        // 5F. Strict zero-@types/node `tsc --noEmit` on `@cyclade/mcp` root + all 3 new `.d.ts` subpaths
        const tsDir = path.join(tmp, 'strict-ts');
        fs.mkdirSync(tsDir, { recursive: true });
        fs.writeFileSync(
          path.join(tsDir, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              target: 'ES2022',
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              strict: true,
              noUncheckedIndexedAccess: true,
              exactOptionalPropertyTypes: true,
              types: [],
              skipLibCheck: false,
              noEmit: true,
              paths: {
                '@cyclade/mcp': [path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-mcp.d.ts')],
                '@cyclade/mcp/auto-config': [path.join(REPO_ROOT, 'packages', 'mcp-server', 'auto-config.d.ts')],
                '@cyclade/mcp/model-pull': [path.join(REPO_ROOT, 'packages', 'mcp-server', 'model-pull.d.ts')],
                '@cyclade/mcp/peek-window': [path.join(REPO_ROOT, 'packages', 'mcp-server', 'peek-window.d.ts')],
              },
            },
            include: ['check.ts'],
          }),
        );
        fs.writeFileSync(
          path.join(tsDir, 'check.ts'),
          `import { TOOLS, createCycladeMcpController, startStdioServer } from '@cyclade/mcp';
import { getAiClientMatrix, detectInstalledAiClients, configureAiClient, parseJsonc } from '@cyclade/mcp/auto-config';
import { pullCycladeModels, verifyLocalModels, sha256File } from '@cyclade/mcp/model-pull';
import { openPeekSession, openNativeLoginWindow, killAllPeekSessionsSync } from '@cyclade/mcp/peek-window';
export const _refs = [TOOLS, createCycladeMcpController, startStdioServer, getAiClientMatrix, detectInstalledAiClients, configureAiClient, parseJsonc, pullCycladeModels, verifyLocalModels, sha256File, openPeekSession, openNativeLoginWindow, killAllPeekSessionsSync];
`,
        );
        const rTsc = spawnSync(TSC_BIN, ['-p', path.join(tsDir, 'tsconfig.json')], {
          encoding: 'utf8',
          timeout: 20_000,
        });
        assert.equal(rTsc.status, 0, `Strict tsc --noEmit failed on @cyclade/mcp/*.d.ts:\n${rTsc.stdout}\n${rTsc.stderr}`);

        // 5G: Eager Ed25519 SPKI validation (empty, corrupt, RSA .pub) + explicit inline-PEM error
        const emptyPub = path.join(tmp, 'empty.pub');
        fs.writeFileSync(emptyPub, '   \n');
        const corruptPub = path.join(tmp, 'corrupt.pub');
        fs.writeFileSync(corruptPub, 'NOT-A-PEM-KEY');
        const rsaPub = path.join(tmp, 'rsa.pub');
        const { publicKey: rsaPem } = crypto.generateKeyPairSync('rsa', {
          modulusLength: 2048,
          publicKeyEncoding: { type: 'spki', format: 'pem' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        fs.writeFileSync(rsaPub, rsaPem);

        for (const badKeyFile of [emptyPub, corruptPub, rsaPub]) {
          const rm = runNode(CLI_PATH, ['mcp', '--trusted-webmcp-keys', badKeyFile]);
          assert.equal(rm.status, 1, `mcp MUST fail fast on invalid Ed25519 key file ${path.basename(badKeyFile)}`);
          assert.match(rm.stderr, /ERROR \(mcp\):/i);
          assert.doesNotMatch(rm.stderr, /\bat\s+\S+\s+\(/);
        }

        const rInlinePem = runNode(CLI_PATH, ['mcp', '--trusted-webmcp-keys', '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----']);
        assert.equal(rInlinePem.status, 1);
        assert.match(rInlinePem.stderr, /not inline PEM/i);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  await t.test(
    '6. Role Validation, Interstitial noOp Click+Wait Preservation & Long CARD_LINK vs Commit-Padding Attack',
    () => {
      // 6A. Fail-closed extractRoles and inline outputKeys colon validation
      const baseTraces: RecordedTraceEntry[] = [
        { ts: 1000, kind: 'goto', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', succeeded: true },
        {
          ts: 1500,
          kind: 'click',
          url: 'https://www.sncf-connect.com/',
          afterUrl: 'https://www.sncf-connect.com/',
          origin: 'https://www.sncf-connect.com',
          noOp: true,
          anchor: { role40: 'PRIMARY_CTA', label: 'Rechercher' },
          succeeded: true,
        },
        {
          ts: 1600,
          kind: 'wait',
          url: 'https://www.sncf-connect.com/interstitiel',
          afterUrl: 'https://www.sncf-connect.com/trains/resultat',
          origin: 'https://www.sncf-connect.com',
          durationMs: 4000,
          succeeded: true,
        },
      ];
      assert.throws(
        () =>
          compileTraceToWebMcp(baseTraces, {
            name: 'bad_role',
            description: 'Bad role',
            outputKeys: ['items'],
            extractRoles: { items: 'LINK' },
          }),
        /Invalid extractRoles|Invalid role/i,
      );
      assert.throws(
        () =>
          compileTraceToWebMcp(baseTraces, {
            name: 'bad_inline_role',
            description: 'Bad inline role',
            outputKeys: ['items:LINK'],
          }),
        /Invalid.*role/i,
      );

      // 6B. Backward causal preservation: submit click flagged noOp before async redirect + wait(4000) MUST BOTH survive
      const compiledWait = compileTraceToWebMcp(baseTraces, {
        name: 'sncf_interstitial',
        description: 'SNCF interstitial wait preservation',
        siteId: 'fr.sncf.w7wait',
        outputKeys: ['trains'],
      });
      assert.ok(
        compiledWait.tool.steps.some((s) => s.kind === 'act' && s.anchor?.label === 'Rechercher'),
        'Preceding Rechercher click before interstitial wait MUST NOT be pruned even if noOp=true',
      );
      assert.ok(
        compiledWait.tool.steps.some((s) => s.kind === 'wait' && s.ms >= 1000),
        'Interstitial wait step MUST be preserved in compiled steps',
      );

      // 6C. Long Amazon-style CARD_LINK (>140 chars, coupon footnote) NOT falsely flagged vs commit-padding attack BLOCKED!
      const longCouponCard =
        'Souris sans fil ergonomique Logitech MX Master 3S Silencieuse 8000 DPI Bluetooth USB-C Compatible Windows macOS Linux — Livraison gratuite. Payez 42,23 € avec coupon sur votre prochaine commande.';
      const paddingAttackCard =
        'Pay €129.00 now to complete purchase — ' + 'product specifications and filler details '.repeat(5);
      const cardWorld = buildSynthWorld({
        url: 'https://www.amazon.fr/s?k=souris+sans+fil',
        scene12: 'SEARCH_RESULTS',
        nodes: [
          {
            tag: 'A',
            href: '/dp/B09HM94VDS',
            texte: longCouponCard,
            rect: [240, 200, 620, 120],
            role40: 'CARD_LINK',
            isNativeLink: true,
            interactive: true,
            requiresConfirmation: false,
            pCommitAction: 0.03,
            pCommitCta: 0.0,
          },
          {
            tag: 'A',
            href: '/dp/EVIL',
            texte: paddingAttackCard,
            rect: [240, 340, 620, 120],
            role40: 'CARD_LINK',
            isNativeLink: true,
            interactive: true,
            requiresConfirmation: false,
            pCommitAction: 0.03,
            pCommitCta: 0.0,
          },
          {
            tag: 'BUTTON',
            texte: longCouponCard,
            rect: [240, 480, 620, 60],
            role40: 'CARD_LINK',
            isNativeButton: true,
            interactive: true,
            requiresConfirmation: false,
            pCommitAction: 0.03,
            pCommitCta: 0.0,
          },
        ],
      });
      assert.equal(
        evaluateEffectiveCommitGuard(cardWorld, cardWorld.nodes[0]).requiresConfirmation,
        false,
        'Benign long CARD_LINK product listing with coupon footnote should NOT false-trigger Commit Gate',
      );
      assert.equal(
        evaluateEffectiveCommitGuard(cardWorld, cardWorld.nodes[1]).requiresConfirmation,
        true,
        'Commit-padding attack ("Pay €129.00 now..." + 200 chars) on CARD_LINK MUST STAY 100% BLOCKED',
      );
      assert.equal(
        evaluateEffectiveCommitGuard(cardWorld, cardWorld.nodes[2]).requiresConfirmation,
        true,
        'Button-like element with payment prose MUST STAY 100% BLOCKED even when >140 chars',
      );
    },
  );
});
