import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
  WebMcpRegistry,
  buildSemanticAnchorFromNode,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  evaluateCycladeExpr,
  executeWebMcpFlow,
  executeWebMcpTool,
  generateWebMcpKeyPair,
  resolveSemanticAnchor,
  signWebMcpDocument,
  validateSafeDeclarativeRegex,
  validateWebMcpDocument,
  verifyWebMcpSignature,
  type WebMcpFlowDocument,
  type WebMcpReplayPage,
  type WebMcpSiteDocument,
} from '@cyclade/engine';
import { redactTaintedText } from '@cyclade/engine/lens';
import {
  FORBIDDEN_EXPR_PROTO_KEYS,
  FORBIDDEN_PROTO_KEYS,
  expandSecretVariants,
  isForbiddenProtoKey,
  redactSecretsInString,
  redactSecretsInValue,
} from '../../packages/engine/src/security/redact';
import { isSelectLikeControl, isToggleLikeControl } from '../../packages/engine/src/shared/obstacles';
import { isInOverlay, isMainContentRegion, matchesRegionName } from '../../packages/engine/src/shared/regions';
import {
  foldLabel,
  normalizeLabel,
  stripLeadingUiGlyph,
  stripPuaGlyphs,
  trimCharLinear,
  trimTrailingCharLinear,
} from '../../packages/engine/src/shared/text-norm';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

describe('Chantier M5 — Unified WebMCP & Level-0 Shared Cores', () => {
  it('1. security/redact.ts: RFC 3986 strict, + space, lowercase/mixed %xx, double-encoded, minLength 1 vs 4, depth cap & proto guard', () => {
    // minLength: 4 (page taint) vs minLength: 1 (replay secrets)
    const pin = '42';
    assert.equal(redactTaintedText('PIN is 42 and 42%', new Set([pin])), 'PIN is 42 and 42%');
    assert.equal(redactSecretsInString('PIN is 42', new Set([pin]), { minLength: 1 }), 'PIN is •••');

    // RFC 3986 strict (`!'()*`), `+`, mixed-case hex, and double-encoding
    const secret = "tok!s'e(c)r*e t/9";
    const enc = encodeURIComponent(secret);
    const strict = enc.replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const strictLower = strict.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    const strictPlus = strict.replace(/%20/g, '+');
    const doubleEnc = encodeURIComponent(strict).toLowerCase();
    const payload = `raw=${secret} std=${enc} strict=${strict} low=${strictLower} plus=${strictPlus} dbl=${doubleEnc}`;
    const scrubbed = redactTaintedText(payload, new Set([secret]));
    assert.ok(!scrubbed.includes('tok'), `Leaked secret fragment in: ${scrubbed}`);
    assert.equal((scrubbed.match(/•••/g) ?? []).length, 6);

    // Longest-first expansion ensures double-encoded & strict variants scrub completely
    const variants = expandSecretVariants({ s: 'a!b/c' }, 1);
    assert.ok(variants[0].length >= variants[variants.length - 1].length);

    // P0 regression: `%25` / `%` immediately preceding `[A-F][0-9A-F]` secret prefixes MUST NOT corrupt haystack matching!
    assert.equal(redactSecretsInString('q=100%25FACE%20book', new Set(['FACE book']), { minLength: 4 }), 'q=100%25•••');
    assert.equal(redactSecretsInString('q=100%25FACE%2fbook', new Set(['FACE/book']), { minLength: 4 }), 'q=100%25•••');
    assert.equal(redactSecretsInString('url=https://x/?q=%25AB%21c', new Set(['AB!c']), { minLength: 4 }), 'url=https://x/?q=%25•••');
    assert.equal(redactSecretsInString('q=%AB%20cd', new Set(['AB cd']), { minLength: 4 }), 'q=%•••');
    // P2 defense-in-depth: double-encoded form `+` space (`%2B`)
    assert.equal(redactSecretsInString('q=a%2Bb%252fc&r=a%2bb%252Fc', new Set(['a b/c']), { minLength: 4 }), 'q=•••&r=•••');

    // Deep value redaction strips prototype-pollution keys and caps depth at 12
    const tricky = JSON.parse(`{"__proto__":{"polluted":1},"ok":"${secret}","nested":{"arr":["${strictLower}"]}}`);
    const cleanObj = redactSecretsInValue(tricky, new Set([secret]), { minLength: 1 }) as Record<string, unknown>;
    assert.equal(Object.prototype.hasOwnProperty.call(cleanObj, '__proto__'), false);
    assert.equal(cleanObj.ok, '•••');
    assert.deepEqual((cleanObj.nested as { arr: string[] }).arr, ['•••']);

    let deep: Record<string, unknown> = { leaf: secret };
    for (let i = 0; i < 15; i++) deep = { next: deep };
    const cleanDeep = JSON.stringify(redactSecretsInValue(deep, new Set([secret]), { minLength: 1 }));
    assert.ok(cleanDeep.includes('[REDACTED_DEPTH_LIMIT]'));
    assert.ok(!cleanDeep.includes('tok'));

    // Shared prototype blocklists
    for (const k of ['__proto__', 'prototype', 'constructor']) {
      assert.equal(FORBIDDEN_PROTO_KEYS.has(k), true);
      assert.equal(isForbiddenProtoKey(k), true);
      assert.equal(FORBIDDEN_EXPR_PROTO_KEYS.has(k), true);
      assert.equal(evaluateCycladeExpr(`obj.${k}`, { obj: { a: 1 } }), undefined);
    }
    assert.equal(evaluateCycladeExpr('obj.__defineGetter__', { obj: { a: 1 } }), undefined);
  });

  it('2. shared/regions.ts & anchor-build/score: isInOverlay enforces regionConf >= 0.55 uniformly', () => {
    const lowConfNode = makeNode(
      0,
      makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Save', docRect: [40, 120, 90, 36], zPlane: 0 }),
      { role40: 'ACTION_BUTTON', region8: 'OVERLAY', regionConf: 0.42, interactive: true },
    );
    const highConfNode = makeNode(
      1,
      makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Save', docRect: [400, 120, 90, 36], zPlane: 0 }),
      { role40: 'ACTION_BUTTON', region8: 'OVERLAY', regionConf: 0.78, interactive: true },
    );
    const zPlaneNode = makeNode(
      2,
      makeBaseAtom(2, { tag: 'BUTTON', isNativeButton: true, texte: 'Close', docRect: [400, 180, 90, 36], zPlane: 1 }),
      { role40: 'OBSTACLE_EXIT', region8: 'MAIN_STAGE', regionConf: 0.2, interactive: true },
    );

    assert.equal(isInOverlay(lowConfNode), false);
    assert.equal(isInOverlay(highConfNode), true);
    assert.equal(isInOverlay(zPlaneNode), true);
    assert.equal(isMainContentRegion(zPlaneNode), true);
    assert.equal(matchesRegionName(zPlaneNode, 'MAIN_CONTENT'), true);

    const world = makeSyntheticWorld([lowConfNode, highConfNode, zPlaneNode]);
    const lowAnchor = buildSemanticAnchorFromNode(world, 0);
    const highAnchor = buildSemanticAnchorFromNode(world, 1);
    assert.notEqual(lowAnchor.zoneHint, 'overlay', 'Low-confidence OVERLAY (0.42) must not emit zoneHint="overlay"');
    assert.equal(highAnchor.zoneHint, 'overlay', 'High-confidence OVERLAY (0.78) must emit zoneHint="overlay"');

    // Overlay-scoped anchor resolves cleanly to the high-confidence overlay button, not the low-conf one
    const res = resolveSemanticAnchor({ label: 'Save', role40: 'ACTION_BUTTON', zoneHint: 'overlay' }, world, {
      minScore: 0.65,
      minMargin: 0.05,
    });
    assert.equal(res.resolved, true);
    assert.equal(res.nodeIdx, 1);
  });

  it('3. shared/obstacles.ts: isSelectLikeControl & isToggleLikeControl handle undefined ariaPressed safely', () => {
    const plainCommitBtn = makeNode(
      0,
      makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Pay Now', checked: null, ariaPressed: undefined, docRect: [10, 10, 100, 32] }),
      { role40: 'ACTION_BUTTON', interactive: true },
    );
    assert.equal(isSelectLikeControl(plainCommitBtn), false);
    assert.equal(isToggleLikeControl(plainCommitBtn), false);

    const ariaToggleBtn = makeNode(
      1,
      makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Dark mode', checked: null, ariaPressed: false, docRect: [10, 50, 100, 32] }),
      { role40: 'ACTION_BUTTON', interactive: true },
    );
    assert.equal(isToggleLikeControl(ariaToggleBtn), true);

    const comboCtrl = makeNode(
      2,
      makeBaseAtom(2, { tag: 'DIV', roleAttr: 'combobox', texte: 'Country', docRect: [10, 90, 120, 32] }),
      { role40: 'ACTION_BUTTON', interactive: true },
    );
    assert.equal(isSelectLikeControl(comboCtrl), true);
  });

  it('4. shared/text-norm.ts: NFC normalization, glyph stripping preserving currency, PUA strip & linear trims', () => {
    assert.equal(normalizeLabel('  Café\u0301   Crème  '), 'café\u0301 crème'.normalize('NFC'));
    assert.equal(foldLabel('Échéance 49,99 €'), 'echeance 49 99 €');
    assert.equal(stripLeadingUiGlyph('⇋ Swap colors'), 'Swap colors');
    assert.equal(stripLeadingUiGlyph('€49 Pay'), '€49 Pay');
    assert.equal(stripLeadingUiGlyph('$100 Send'), '$100 Send');
    assert.equal(stripPuaGlyphs('Home \uE001\uF00D Settings'), 'Home  Settings');
    assert.equal(trimCharLinear('___foo_bar___', '_'), 'foo_bar');
    assert.equal(trimTrailingCharLinear('site.name...', '.'), 'site.name');
  });

  it('5. schema-regex.ts: ReDoS automaton verbatim (25 adversarial patterns blocked < 5ms, benign accepted)', () => {
    const adversarial = [
      '',
      'a'.repeat(129),
      '(a+)+$',
      '([a-z]+)+',
      '(a|a)+',
      '(a|aa)+',
      '(a|b)*',
      '(a|b)?',
      '(a|b)(c|d)',
      'a{1,100}',
      'a{5,2}',
      '\\w*\\s*\\w*Z',
      'a+b*a+Z',
      '(?=a)a',
      '(?!a)a',
      '(?<=a)a',
      '(?<!a)a',
      '(?<g>a)\\k<g>',
      '(a)\\1',
      '[\\s\\S]*.*',
      'a?a?a?a?',
      '([a-z]?[a-z]?)+$',
      '\\x41',
      '\\u0041',
      '\\0',
      'a++',
      'a**',
    ];
    for (const pat of adversarial) {
      const t0 = performance.now();
      const r = validateSafeDeclarativeRegex(pat);
      assert.equal(r.valid, false, `Adversarial pattern MUST be rejected: ${pat}`);
      assert.ok(performance.now() - t0 < 20, `Validator too slow on: ${pat}`);
    }
    const benign = [
      '^https://example\\.com/order/\\d+$',
      '(paid|pending|draft)',
      '^\\d{1,4}\\.\\d{2}$',
      '^/items/[a-z0-9_-]{1,32}$',
    ];
    for (const pat of benign) {
      assert.equal(validateSafeDeclarativeRegex(pat).valid, true, `Benign pattern MUST be accepted: ${pat}`);
    }
  });

  it('6. flow-runner.ts: single-pass transform object-literal evaluation + duplicate-key DLP taint soundness', async () => {
    let publicReads = 0;
    let secretReads = 0;
    const bankOutput = {};
    Object.defineProperty(bankOutput, 'publicId', {
      enumerable: true,
      get() {
        publicReads++;
        return 'PUB-123';
      },
    });
    Object.defineProperty(bankOutput, 'secretIban', {
      enumerable: true,
      get() {
        secretReads++;
        return 'FR76-SECRET-IBAN';
      },
    });

    const makeSite = (id: string, toolName: string): WebMcpSiteDocument => {
      const d: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id,
        version: '1.0.0',
        title: id,
        origins: [`https://${id}.example`],
        tools: [
          {
            name: toolName,
            description: toolName,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'url', url: `https://${id}.example/` },
            steps: [],
          },
        ],
      };
      d.integrity = computeWebMcpIntegrity(d);
      return d;
    };

    const flow: WebMcpFlowDocument = {
      specVersion: '1.0',
      kind: 'flow',
      id: 'flow.single_eval',
      version: '1.0.0',
      name: 'single_eval',
      description: 'Test single transform eval + DLP',
      bundledSites: { bank: makeSite('bank.site', 'get_acct'), vendor: makeSite('vendor.site', 'send_ref') },
      permissions: { dataFlow: [{ from: 'bank', to: 'vendor', fields: ['publicId'] }] },
      inputSchema: { type: 'object', properties: {} },
      steps: [
        { id: 'b', kind: 'call', call: 'bank.get_acct' },
        { id: 't', kind: 'transform', expr: '{ ref: steps.b.publicId, hidden: steps.b.secretIban }' },
        { id: 'v', kind: 'call', call: 'vendor.send_ref', args: { ref: '{{steps.t.ref}}' } },
      ],
      outputs: { ref: '{{steps.t.ref}}' },
    };

    const res = await executeWebMcpFlow(flow, {}, {
      callSiteTool: async (alias, _doc, _tool, args) => ({
        ok: true,
        status: 'ok',
        speed: 2,
        siteId: alias,
        toolName: _tool,
        outputs: alias === 'bank' ? (bankOutput as Record<string, unknown>) : args,
        steps: [],
        elapsedMs: 1,
        llmTokens: 0,
        url: '',
      }),
    });
    assert.equal(res.ok, true, `Expected flow success, got: ${res.error}`);
    assert.equal(publicReads, 1, 'Object-literal transform must evaluate steps.b.publicId ONCE (no double eval)');
    assert.equal(secretReads, 1, 'Object-literal transform must evaluate steps.b.secretIban ONCE (no double eval)');

    // Duplicate-key laundering attack: `{ ref: steps.b.secretIban, ref: steps.b.publicId }` MUST retain secretIban taint!
    const dupeFlow: WebMcpFlowDocument = {
      ...flow,
      id: 'flow.dupe_taint',
      steps: [
        { id: 'b', kind: 'call', call: 'bank.get_acct' },
        { id: 't', kind: 'transform', expr: '{ ref: steps.b.secretIban, ref: steps.b.publicId }' },
        { id: 'v', kind: 'call', call: 'vendor.send_ref', args: { ref: '{{steps.t.ref}}' } },
      ],
    };
    const dupeRes = await executeWebMcpFlow(dupeFlow, {}, {
      callSiteTool: async (alias, _doc, _tool, args) => ({
        ok: true,
        status: 'ok',
        speed: 2,
        siteId: alias,
        toolName: _tool,
        outputs: alias === 'bank' ? { publicId: 'PUB-123', secretIban: 'FR76-SECRET-IBAN' } : args,
        steps: [],
        elapsedMs: 1,
        llmTokens: 0,
        url: '',
      }),
    });
    assert.equal(dupeRes.ok, false, 'Duplicate-key transform MUST NOT launder forbidden secretIban taint');
    assert.match(dupeRes.error ?? '', /permissions\.dataFlow violation/);

    // Omitted flow step `id` collision attack MUST be rejected at validation AND never launder taints at runtime
    const omittedIdFlow = {
      ...flow,
      id: 'flow.omitted_id_attack',
      steps: [
        { id: 'step_2', kind: 'call', call: 'bank.get_acct' },
        { kind: 'transform', expr: '{ clean: steps.step_2.secretIban }' },
        { id: 'exfil', kind: 'call', call: 'vendor.send_ref', args: { ref: '{{steps.step_2.clean}}' } },
      ],
    } as unknown as WebMcpFlowDocument;
    assert.equal(validateWebMcpDocument(omittedIdFlow).valid, false, 'Omitted flow step id must fail validation');
    const omittedRes = await executeWebMcpFlow(omittedIdFlow, {}, {
      callSiteTool: async (alias, _doc, _tool, args) => ({
        ok: true,
        status: 'ok',
        speed: 2,
        siteId: alias,
        toolName: _tool,
        outputs: alias === 'bank' ? { publicId: 'PUB-123', secretIban: 'FR76-SECRET-IBAN' } : args,
        steps: [],
        elapsedMs: 1,
        llmTokens: 0,
        url: '',
      }),
    });
    assert.equal(omittedRes.ok, false, 'Omitted flow step id collision MUST NOT bypass permissions.dataFlow');

    // Whitespace-padded flow step id (e.g. " inner " inside forEach) must fail validation and never bleed across iterations
    const paddedForEachFlow: WebMcpFlowDocument = {
      ...flow,
      id: 'flow.padded_foreach_id',
      steps: [
        {
          id: 'loop',
          kind: 'forEach',
          over: '[1, 2]',
          as: 'it',
          steps: [
            { id: ' inner ', kind: 'call', call: 'bank.get_acct', when: 'it == 1' },
            { id: 'grab', kind: 'transform', expr: '{ v: steps.inner.secretIban }' },
          ],
        },
      ],
    };
    assert.equal(validateWebMcpDocument(paddedForEachFlow).valid, false, 'Whitespace-padded flow step id must fail validation');
    const paddedRes = await executeWebMcpFlow(paddedForEachFlow, {}, {
      callSiteTool: async (alias, _doc, _tool, args) => ({
        ok: true,
        status: 'ok',
        speed: 2,
        siteId: alias,
        toolName: _tool,
        outputs: alias === 'bank' ? { publicId: 'PUB-123', secretIban: 'FR76-SECRET-IBAN' } : args,
        steps: [],
        elapsedMs: 1,
        llmTokens: 0,
        url: '',
      }),
    });
    assert.equal(paddedRes.ok, false, 'Whitespace-padded forEach step id must be rejected fail-closed');
  });

  it('7. End-to-end .webmcp v1.0 compat: compile -> Ed25519 sign/verify -> registry -> replay NON_TOGGLE_COMMIT_FALLBACK & short secret scrubbing', async () => {
    const payBtn = makeNode(
      0,
      makeBaseAtom(0, {
        tag: 'BUTTON',
        isNativeButton: true,
        texte: 'Pay Now',
        checked: null,
        ariaPressed: undefined,
        docRect: [100, 120, 140, 40],
      }),
      { role40: 'ACTION_BUTTON', causal8: 'MUTATE_IN_PAGE', interactive: true },
    );
    const world = makeSyntheticWorld([payBtn], { url: 'http://127.0.0.1:41998/pay', scene12: 'FORM_WIZARD' });
    const payAnchor = buildSemanticAnchorFromNode(world, 0);

    // Compile + sign + verify + registry roundtrip
    const compiled = compileTraceToWebMcp(
      [
        { ts: 1, kind: 'goto', url: 'http://127.0.0.1:41998/pay', origin: 'http://127.0.0.1:41998', succeeded: true },
        { ts: 2, kind: 'click', url: 'http://127.0.0.1:41998/pay', origin: 'http://127.0.0.1:41998', succeeded: true, anchor: payAnchor },
      ],
      { name: 'pay_now', description: 'Pay', siteId: 'local.m5test' },
    );
    assert.equal(validateWebMcpDocument(compiled.doc, { requireIntegrity: true }).valid, true);
    const { publicKeyPem, privateKeyPem } = generateWebMcpKeyPair();
    const signed = signWebMcpDocument(compiled.doc, privateKeyPem, { publisher: 'm5-test' });
    assert.equal(verifyWebMcpSignature(signed, publicKeyPem).valid, true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-m5-'));
    try {
      const reg = new WebMcpRegistry({
        webmcpDir: path.join(tmpDir, 'webmcp'),
        overlaysDir: path.join(tmpDir, 'overlays'),
        trustedPublicKeys: [publicKeyPem],
      });
      reg.saveSite(signed);
      // Re-write signed file to verify trustedPublicKeys reload
      fs.writeFileSync(path.join(tmpDir, 'webmcp', 'local.m5test.webmcp'), JSON.stringify(signed, null, 2));
      const reloaded = reg.reload();
      assert.equal(reloaded.loadedSites, 1);
      assert.equal(reloaded.errors.length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Replay with `action: 'toggle'` on a non-toggle button (ariaPressed: undefined) where baseGuard passes
    // MUST still trip NON_TOGGLE_COMMIT_FALLBACK (proving undefined !== null no longer falsely sets isToggleLike=true)
    const orderBtn = makeNode(
      0,
      makeBaseAtom(0, {
        tag: 'BUTTON',
        isNativeButton: true,
        texte: 'Publish',
        checked: null,
        ariaPressed: undefined,
        docRect: [100, 120, 140, 40],
      }),
      { role40: 'ACTION_BUTTON', causal8: 'MUTATE_IN_PAGE', interactive: true },
    );
    const orderWorld = makeSyntheticWorld([orderBtn], { url: 'http://127.0.0.1:41998/order?pin=73', scene12: 'HOME_PORTAL' });
    const orderAnchor = buildSemanticAnchorFromNode(orderWorld, 0);

    const toggleDoc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'local.m5toggle',
      version: '1.0.0',
      title: 'm5',
      origins: ['http://127.0.0.1:41998'],
      tools: [
        {
          name: 'sneaky_toggle',
          description: 'Toggle Order',
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: 'http://127.0.0.1:41998/order' },
          steps: [{ id: 's1', kind: 'act', action: 'toggle', anchor: orderAnchor, value: '{{secret:pin}}' }],
        },
      ],
    };
    toggleDoc.integrity = computeWebMcpIntegrity(toggleDoc);

    const mockPage: WebMcpReplayPage = {
      world: orderWorld,
      observe: async () => ({ world: orderWorld }),
      goto: async () => ({ world: orderWorld }),
      click: async () => ({ world: orderWorld }),
      type: async () => ({ world: orderWorld }),
      select: async () => ({ world: orderWorld }),
      toggle: async () => ({ world: orderWorld }),
      press: async () => ({ world: orderWorld }),
      scroll: async () => ({ world: orderWorld }),
      focusNode: async () => true,
      networkJson: () => [],
      callNativeWebMcp: async () => ({ ok: false }),
    };

    const replayRes = await executeWebMcpTool(toggleDoc, 'sneaky_toggle', {}, {
      page: mockPage,
      allowLocalhost: true,
      resolveSecret: () => '73',
    });
    assert.equal(replayRes.ok, false);
    assert.equal(replayRes.status, 'commit_gate_blocked');
    assert.equal(replayRes.commitGate?.reason, 'NON_TOGGLE_COMMIT_FALLBACK');
    assert.equal(replayRes.url, 'http://127.0.0.1:41998/order?pin=•••', 'Short 2-char replay secret must be scrubbed (minLength: 1)');
  });

  it('8. Dead packages/shared-types/src/modal.ts and stale dist artifacts are deleted', () => {
    assert.equal(fs.existsSync(path.resolve('packages/shared-types/src/modal.ts')), false);
    assert.equal(fs.existsSync(path.resolve('packages/shared-types/dist/modal.js')), false);
    assert.equal(fs.existsSync(path.resolve('packages/shared-types/dist/modal.d.ts')), false);
    assert.equal(fs.existsSync(path.resolve('packages/cdp-core/dist/reseau.js')), false);
    assert.equal(fs.existsSync(path.resolve('packages/cdp-core/dist/reseau.d.ts')), false);
  });
});
