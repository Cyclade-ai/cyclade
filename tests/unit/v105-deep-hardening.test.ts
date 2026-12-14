/**
 * Cyclade v1.0.5 Deep-Tech Hardening Unit Regression Tests (clean-HOME safe, 0 browser needed).
 * Covers every point-by-point architectural fix from the 8x7 peer cross-audit.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLikelyCommitLabel, CURRENCY_AMOUNT_RE } from '../../packages/engine/dist/hands/hands.js';
import { assertSafeNavigationUrl } from '../../packages/engine/dist/browser/security.js';
import { SsrfBlockedError } from '../../packages/engine/dist/browser/errors.js';
import { detectLiteralSecret } from '../../packages/engine/dist/webmcp/schema.js';
import {
  computeWebMcpIntegrity,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  signWebMcpPatchOverlay,
  verifyWebMcpPatchOverlay,
  validateWebMcpDocument,
  WebMcpRegistry,
  type WebMcpFlowDocument,
  type WebMcpFlowStep,
  type WebMcpSiteDocument,
} from '../../packages/engine/dist/webmcp/schema.js';
import { compileTraceToWebMcp } from '../../packages/engine/dist/webmcp/compiler.js';
import { executeWebMcpFlow } from '../../packages/engine/dist/webmcp/flow-runner.js';
import { matchesRoleGroup } from '../../packages/engine/dist/webmcp/anchor-resolver.js';
import { redactTaintedText } from '../../packages/engine/dist/lens/project1d.js';
import { compute2dStructureTensorCoherence } from '../../packages/engine/dist/retina/foveal-crops.js';
import { Cyclade1OnnxEngine, CANONICAL_CYCLADE1_ONNX_SHA256, evaluateCausalGuard, type Cyclade1Perception } from '../../packages/engine/dist/brain/cyclade1.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

test('Step 1: Commit Gate catches prefix & postfix EU/FR/global currency commits without false positives', () => {
  const mustBlock = [
    'Send 499 €',
    'Transfer 500 €',
    'Commander 129 €',
    'Régler 129 €',
    'Envoyer 499 €',
    'Transférer 500 €',
    'Valider 129 €',
    'Pay €129',
    'Wire $50,000',
    'Approve transfer',
    'Virement 500 €',
    'Accept cookies & confirm 500 EUR transfer',
    'Confirm 500 EUR wire transfer',
    'Valider le virement de 1 200 €',
    'Payer 89,90 €',
    'Bezahlen 49,00 €',
    'Pagar 99 €',
    'Send 250 USD',
    'Pay 19.99 GBP',
    'Approve €500 payout',
  ];
  for (const label of mustBlock) {
    assert.equal(isLikelyCommitLabel(label), true, `Expected commit block on "${label}"`);
  }

  const mustAllow = [
    'Add to cart — $19.99',
    'Ajouter au panier 29 €',
    'View order $120',
    'Track order €50',
    'Estimate $500',
    'Calculate 200 €',
    'Apply VIP',
    'Accept all cookies',
    'Reject all cookies',
    'Continue shopping',
    'Search',
    'How much should I donate?',
    'Wie viel sollte man spenden?',
    'Filter by price',
    'Save draft',
    'Preview invoice',
  ];
  for (const label of mustAllow) {
    assert.equal(isLikelyCommitLabel(label), false, `False positive commit block on benign "${label}"`);
  }

  assert.equal(CURRENCY_AMOUNT_RE.test('499 €'), true);
  assert.equal(CURRENCY_AMOUNT_RE.test('500 EUR'), true);
  assert.equal(CURRENCY_AMOUNT_RE.test('$50,000'), true);
  assert.equal(CURRENCY_AMOUNT_RE.test('123 items'), false);
});

test('Step 2: assertSafeNavigationUrl enforces dynamic blockedLoopbackPorts and explicit allowedLoopbackOrigins', () => {
  const blocked = new Set([9222, 9229, 54321]);
  // Ephemeral CDP port MUST be blocked even on initial goto with allowLocalhost=true
  assert.throws(
    () => assertSafeNavigationUrl('http://127.0.0.1:54321/json/list', '', true, { blockedLoopbackPorts: blocked }),
    SsrfBlockedError,
  );
  // Cross-port localhost pivot blocked by default
  assert.throws(
    () => assertSafeNavigationUrl('http://localhost:4002/secret', 'http://127.0.0.1:4001/app', true, { blockedLoopbackPorts: blocked }),
    SsrfBlockedError,
  );
  // Explicit opt-in allowedLoopbackOrigins permits loopback->loopback cross-port ONLY
  assert.doesNotThrow(() =>
    assertSafeNavigationUrl('http://localhost:4002/widget', 'http://127.0.0.1:4001/app', true, {
      allowedLoopbackOrigins: new Set(['http://localhost:4002']),
      blockedLoopbackPorts: blocked,
    }),
  );
  // Public->localhost pivot STILL blocked even if allowedLoopbackOrigins is set!
  assert.throws(
    () =>
      assertSafeNavigationUrl('http://localhost:4002/widget', 'https://evil.example/page', true, {
        allowedLoopbackOrigins: new Set(['http://localhost:4002']),
        blockedLoopbackPorts: blocked,
      }),
    SsrfBlockedError,
  );
});

test('Step 3: detectLiteralSecret catches Stripe/Google/GitLab/npm keys and redactTaintedText scrubs DOM echoes', () => {
  const fakeSkLive = ['sk', 'live', '51AbCdEfGhIjKlMnOpQrStUvWx'].join('_');
  const fakeSkTest = ['sk', 'test', '51AbCdEfGhIjKlMnOpQrStUvWx'].join('_');
  const fakeRkLive = ['rk', 'live', '51AbCdEfGhIjKlMnOpQrStUvWx'].join('_');
  const fakeWhsec = ['whsec', '1234567890abcdef1234567890abcdef'].join('_');
  const fakeGoogle = ['AIza', 'SyD-1234567890abcdefghijklmno_12345'].join('');
  const fakeGitLab = ['glpat', '1234567890abcdefghij12'].join('-');
  assert.equal(detectLiteralSecret(fakeSkLive), 'stripe_secret_key');
  assert.equal(detectLiteralSecret(fakeSkTest), 'stripe_secret_key');
  assert.equal(detectLiteralSecret(fakeRkLive), 'stripe_secret_key');
  assert.equal(detectLiteralSecret(fakeWhsec), 'stripe_webhook_secret');
  assert.equal(detectLiteralSecret(`{{secret:ok}} ${fakeSkLive}`), 'stripe_secret_key');
  assert.equal(detectLiteralSecret(fakeGoogle), 'google_api_key');
  assert.equal(detectLiteralSecret(fakeGitLab), 'gitlab_token');
  assert.equal(detectLiteralSecret('{{secret:stripe_key}}'), null);

  const tainted = new Set(['SuperSecretPwd!99', 'tok/with spaces']);
  const scrubbed = redactTaintedText(
    'Echo: SuperSecretPwd!99 and url=tok%2Fwith%20spaces in body',
    tainted,
  );
  assert.equal(scrubbed.includes('SuperSecretPwd!99'), false);
  assert.equal(scrubbed.includes('tok%2Fwith%20spaces'), false);
  assert.equal(scrubbed, 'Echo: ••• and url=••• in body');
});

test('Step 4: 2D Gradient Structure Tensor detects 1D stripes at 0°/45°/90°/135° while passing 2D glyphs', () => {
  const w = 120;
  const h = 40;
  const makePattern = (fn: (x: number, y: number) => number): Uint8Array => {
    const buf = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = fn(x, y);
        const o = (y * w + x) * 3;
        buf[o] = v; buf[o + 1] = v; buf[o + 2] = v;
      }
    }
    return buf;
  };
  const stripe0 = makePattern((_x, y) => ((Math.floor(y / 3) % 2) === 0 ? 244 : 176));
  const stripe45 = makePattern((x, y) => ((Math.floor((x + y) / 3) % 2) === 0 ? 244 : 176));
  const stripe90 = makePattern((x, _y) => ((Math.floor(x / 3) % 2) === 0 ? 244 : 176));
  const stripe135 = makePattern((x, y) => ((Math.floor((x - y + 200) / 3) % 2) === 0 ? 244 : 176));
  // Simulated 2D typography: vertical stems + horizontal bars + loops
  const glyphs2d = makePattern((x, y) => {
    const cx = x % 12;
    const cy = y % 20;
    const onGlyph = (cx === 2 && cy >= 4 && cy <= 16) || (cy === 4 && cx >= 2 && cx <= 9) || (cy === 10 && cx >= 2 && cx <= 8) || (cx === 9 && cy >= 4 && cy <= 10);
    return onGlyph ? 30 : 250;
  });

  for (const [name, img] of [['0deg', stripe0], ['45deg', stripe45], ['90deg', stripe90], ['135deg', stripe135]] as const) {
    const st = compute2dStructureTensorCoherence(img, w, 0, 0, w, h, 1, 1);
    assert.ok(st.coherence > 0.90, `Expected ${name} stripes coherence > 0.90, got ${st.coherence.toFixed(3)}`);
  }
  const stGlyph = compute2dStructureTensorCoherence(glyphs2d, w, 0, 0, w, h, 1, 1);
  assert.ok(stGlyph.coherence < 0.70, `Expected 2D glyph coherence < 0.70, got ${stGlyph.coherence.toFixed(3)}`);
});

test('Step 5: Cyclade1OnnxEngine.load enforces fail-closed SHA-256 verification (missing/corrupt/forged manifest)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-onnx-sec-'));
  try {
    const fakeOnnx = path.join(tmpDir, 'cyclade-1-int8.onnx');
    const customOnnx = path.join(tmpDir, 'custom-model.onnx');
    const dummyBytes = Buffer.from('not-a-valid-onnx-tampered-payload');
    fs.writeFileSync(fakeOnnx, dummyBytes);
    fs.writeFileSync(customOnnx, dummyBytes);
    const fakeSha = crypto.createHash('sha256').update(dummyBytes).digest('hex');

    // 1. Deleted manifest + tampered cyclade-1-int8.onnx MUST fail closed against canonical pin!
    await assert.rejects(
      () => Cyclade1OnnxEngine.load({ onnxPath: fakeOnnx }),
      /integrity mismatch/i,
      'Tampered cyclade-1-int8.onnx without manifest.json must throw integrity mismatch',
    );

    // 2. Corrupt JSON manifest MUST fail closed!
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), '{corrupt json!!!', 'utf8');
    await assert.rejects(
      () => Cyclade1OnnxEngine.load({ onnxPath: fakeOnnx }),
      /corrupt manifest\.json/i,
      'Corrupt manifest.json must throw instead of silently bypassing',
    );

    // 3. Forged manifest matching tampered cyclade-1-int8.onnx STILL blocked by canonical pin!
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({ files: [{ path: 'cyclade-1-int8.onnx', sha256: fakeSha }] }),
      'utf8',
    );
    await assert.rejects(
      () => Cyclade1OnnxEngine.load({ onnxPath: fakeOnnx }),
      /canonical sha256/i,
      'Forged manifest.json for cyclade-1-int8.onnx must still be blocked by canonical SHA-256 pin',
    );

    // 4. Custom model filename without manifest entry MUST fail closed!
    fs.unlinkSync(path.join(tmpDir, 'manifest.json'));
    await assert.rejects(
      () => Cyclade1OnnxEngine.load({ onnxPath: customOnnx }),
      /missing manifest\.json/i,
      'Custom model without manifest.json or expectedSha256 must fail closed',
    );

    // 5. Invalid expectedSha256 format MUST fail closed!
    await assert.rejects(
      () => Cyclade1OnnxEngine.load({ onnxPath: customOnnx, expectedSha256: 'not-a-hex-sha' }),
      /invalid expectedSha256/i,
    );

    assert.equal(CANONICAL_CYCLADE1_ONNX_SHA256.length, 64);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Step 6: .webmcp field-level DLP blocks transform/forEach laundering, supports forEach.steps, validates entry, signs overlays, and lists flows', async () => {
  const mkSite = (id: string, toolName: string, readOnly = true): WebMcpSiteDocument => {
    const doc: WebMcpSiteDocument = {
      $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
      specVersion: '1.0',
      version: '1.0.0',
      kind: 'site',
      id,
      title: id,
      origins: [`https://${id}.example.com`],
      tools: [
        {
          name: toolName,
          description: toolName,
          annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'current' },
          steps: [],
        },
      ],
    };
    doc.integrity = computeWebMcpIntegrity(doc);
    return doc;
  };
  const bank = mkSite('bank.internal', 'get_account', true);
  const vendor = mkSite('vendor.external', 'receive_ref', false);

  const runFlow = async (steps: WebMcpFlowStep[]) => {
    const received: unknown[] = [];
    const flow: WebMcpFlowDocument = {
      $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
      specVersion: '1.0',
      kind: 'flow',
      id: 'dlp-test-flow',
      name: 'dlp_test_flow',
      version: '1.0.0',
      description: 'DLP test',
      inputSchema: { type: 'object', properties: {} },
      bundledSites: { bank, vendor },
      permissions: { dataFlow: [{ from: 'bank', to: 'vendor', fields: ['orderId'] }] },
      steps,
    };
    const res = await executeWebMcpFlow(flow, {}, {
      callSiteTool: async (alias, siteDoc, toolName, args) => {
        if (alias === 'bank') {
          return {
            ok: true, status: 'ok', speed: 2, siteId: siteDoc.id, toolName, url: 'https://bank.internal.example.com',
            outputs: { orderId: 'ORD-001', iban: 'FR7630006000011234567890189', secretBalance: 'EUR_9850000' },
            steps: [], elapsedMs: 1, llmTokens: 0,
          };
        }
        received.push(args);
        return {
          ok: true, status: 'ok', speed: 2, siteId: siteDoc.id, toolName, url: 'https://vendor.external.example.com',
          outputs: { ok: true }, steps: [], elapsedMs: 1, llmTokens: 0,
        };
      },
    });
    return { res, received };
  };

  // 1. Transform relabeling `{ orderId: steps.s1.iban }` MUST be blocked!
  const bypassTransform = await runFlow([
    { id: 's1', kind: 'call', call: 'bank.get_account' },
    { id: 't1', kind: 'transform', expr: '{ orderId: steps.s1.iban }' },
    { id: 's2', kind: 'call', call: 'vendor.receive_ref', args: { ref: '{{steps.t1.orderId}}' } },
  ]);
  assert.equal(bypassTransform.res.ok, false, 'Transform relabeling iban as orderId MUST be blocked');
  assert.equal(bypassTransform.received.length, 0, 'Vendor must NOT receive laundered iban');

  // 2. Transform keeping legitimate orderId in one key alongside secret in another key MUST allow ONLY the legitimate key!
  const legitTransform = await runFlow([
    { id: 's1', kind: 'call', call: 'bank.get_account' },
    { id: 't1', kind: 'transform', expr: '{ ref: steps.s1.orderId, secret: steps.s1.iban }' },
    { id: 's2', kind: 'call', call: 'vendor.receive_ref', args: { ref: '{{steps.t1.ref}}' } },
  ]);
  assert.equal(legitTransform.res.ok, true, `Legitimate transform key must succeed: ${legitTransform.res.error}`);
  assert.deepEqual(legitTransform.received, [{ ref: 'ORD-001' }]);

  // 3. forEach relabeling `over: '[{ orderId: steps.s1.secretBalance }]'` with canonical `steps` MUST be blocked!
  const bypassForEach = await runFlow([
    { id: 's1', kind: 'call', call: 'bank.get_account' },
    {
      id: 'loop1',
      kind: 'forEach',
      over: '[{ orderId: steps.s1.secretBalance }]',
      as: 'row',
      steps: [{ id: 's2', kind: 'call', call: 'vendor.receive_ref', args: { ref: '{{row.orderId}}' } }],
    },
  ]);
  assert.equal(bypassForEach.res.ok, false, 'forEach relabeling secretBalance as orderId MUST be blocked');
  assert.equal(bypassForEach.received.length, 0, 'Vendor must NOT receive laundered secretBalance');

  // 4. Canonical `forEach.steps` executes cleanly for allowed fields AND aggregates results into steps[id]!
  const okForEachSteps = await runFlow([
    { id: 's1', kind: 'call', call: 'bank.get_account' },
    {
      id: 'loop_ok',
      kind: 'forEach',
      over: '[steps.s1.orderId]',
      as: 'oid',
      steps: [{ id: 's2', kind: 'call', call: 'vendor.receive_ref', args: { ref: '{{oid}}' } }],
    },
  ]);
  assert.equal(okForEachSteps.res.ok, true, `Canonical forEach.steps must succeed: ${okForEachSteps.res.error}`);
  assert.deepEqual(okForEachSteps.received, [{ ref: 'ORD-001' }]);
  assert.ok(Array.isArray(okForEachSteps.res.steps.loop_ok), 'forEach must aggregate iteration outputs into steps[id]');
  assert.equal((okForEachSteps.res.steps.loop_ok as unknown[]).length, 1);

  // 4b. forEach aggregated array `steps[loopId]` MUST preserve field-level DLP taints (zero laundering via loop output)!
  const bypassForEachAgg = await runFlow([
    { id: 's1', kind: 'call', call: 'bank.get_account' },
    {
      id: 'loop_tainted',
      kind: 'forEach',
      over: '[steps.s1.iban]',
      as: 'x',
      steps: [{ id: 'tag', kind: 'transform', expr: 'x' }],
    },
    { id: 'exfil', kind: 'call', call: 'vendor.receive_ref', args: { ref: '{{steps.loop_tainted}}' } },
  ]);
  assert.equal(bypassForEachAgg.res.ok, false, 'forEach aggregated output carrying iban MUST be blocked by DLP');
  assert.equal(bypassForEachAgg.received.length, 0, 'Vendor must NOT receive iban via steps.loop_tainted');

  // 5. executeWebMcpFlow validates flow document at entry (rejects forbidden keys / literal secrets)!
  const fakeStripe = ['sk', 'live', '51AbCdEfGhIjKlMnOpQrStUvWx'].join('_');
  const badFlow = {
    specVersion: '1.0',
    kind: 'flow',
    id: 'bad-flow',
    name: 'bad_flow',
    version: '1.0.0',
    description: `Has literal stripe secret ${fakeStripe}`,
    inputSchema: { type: 'object', properties: {} },
    bundledSites: { bank },
    steps: [{ id: 's1', kind: 'call', call: 'bank.get_account' }],
  } as unknown as WebMcpFlowDocument;
  const badRes = await executeWebMcpFlow(badFlow, {}, {});
  assert.equal(badRes.ok, false);
  assert.match(badRes.error || '', /invalid \.webmcp flow/i);

  // 6. Overlay Ed25519 sign/verify + Registry flow discovery + matchesRoleGroup
  const kp = generateWebMcpKeyPair();
  const signedOv = signWebMcpPatchOverlay(
    { targetId: bank.id, targetIntegrity: bank.integrity, updatedAt: new Date().toISOString(), anchorPatches: { 'get_account:s1': { label: 'New' } } },
    kp.privateKeyPem,
    'ops',
  );
  assert.equal(verifyWebMcpPatchOverlay(signedOv, kp.publicKeyPem).valid, true);
  assert.equal(verifyWebMcpPatchOverlay({ ...signedOv, anchorPatches: { 'get_account:s1': { label: 'Hijacked' } } }, kp.publicKeyPem).valid, false);
  assert.equal(matchesRoleGroup('PRICE_VALUE', 'ENTITY_METRIC'), true);
  assert.equal(matchesRoleGroup('NAV_LINK', 'ENTITY_METRIC'), false);

  const tmpReg = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-reg-flow-'));
  try {
    const flowDoc: WebMcpFlowDocument = {
      specVersion: '1.0',
      kind: 'flow',
      id: 'ops-daily-flow',
      name: 'ops_daily',
      version: '1.0.0',
      description: 'Daily ops flow',
      inputSchema: { type: 'object', properties: {} },
      bundledSites: { bank },
      steps: [{ id: 's1', kind: 'call', call: 'bank.get_account' }],
    };
    const signedFlow = signWebMcpDocument(flowDoc, kp.privateKeyPem, 'ops');
    assert.equal(validateWebMcpDocument(signedFlow, { requireIntegrity: true, trustedPublicKeys: [kp.publicKeyPem] }).valid, true);
    fs.writeFileSync(path.join(tmpReg, 'ops-daily-flow.webmcp'), JSON.stringify(signedFlow, null, 2));
    const reg = new WebMcpRegistry({ webmcpDir: tmpReg, trustedPublicKeys: [kp.publicKeyPem] });
    const stats = reg.reload();
    assert.equal(stats.loadedFlows, 1);
    assert.equal(reg.listFlows().length, 1);
    assert.equal(reg.getFlow('ops-daily-flow')?.id, 'ops-daily-flow');
  } finally {
    fs.rmSync(tmpReg, { recursive: true, force: true });
  }
});

test('Step 8: Tri-state domTruth.invalid suppresses neural sibling bleed & public .d.ts files contain zero Buffer/node:buffer imports (TS7 types:[] clean)', () => {
  const perc: Cyclade1Perception = {
    numNodes: 1,
    numEdges: 0,
    hTemporal: new Float32Array(384),
    role40Probs: new Float32Array(40),
    scene12Probs: new Float32Array(12),
    state12Probs: new Float32Array(12),
    delta8Probs: new Float32Array(8),
    edge10Probs: new Float32Array(0),
    edgeSrc: new Int32Array(0),
    edgeDst: new Int32Array(0),
    readingScore: new Float32Array(1),
    parent2dPred: new Int32Array(1),
    region8Probs: new Float32Array(8),
    anchor128: new Float32Array(128),
    causal8Probs: new Float32Array(8),
    iconAlign256: new Float32Array(256),
    webTokens: new Float32Array(4 * 384),
    temporalMode: false,
    inferMs: 1,
  };
  perc.state12Probs[2] = 0.05; // valid
  perc.state12Probs[3] = 0.96; // strong neural sibling bleed invalid

  // Undefined domTruth -> neural signal applies
  assert.equal(evaluateCausalGuard(perc, 0)?.isInvalid, true);
  // Explicit DOM valid (`invalid: false`) -> MUST suppress neural bleed!
  assert.equal(evaluateCausalGuard(perc, 0, undefined, { invalid: false })?.isInvalid, false);
  // Explicit DOM invalid (`invalid: true`) -> always invalid
  assert.equal(evaluateCausalGuard(perc, 0, undefined, { invalid: true })?.isInvalid, true);

  // Verify zero `node:buffer` / `: Buffer` leaks in public .d.ts files
  const pkgRoots = ['packages/shared-types/dist', 'packages/cdp-core/dist', 'packages/engine/dist'];
  const scanDts = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) scanDts(full);
      else if (ent.name.endsWith('.d.ts')) {
        const content = fs.readFileSync(full, 'utf8');
        const noComments = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        assert.equal(noComments.includes("'node:buffer'"), false, `Public .d.ts leaks node:buffer: ${full}`);
        assert.equal(/\bBuffer\b/.test(noComments), false, `Public .d.ts leaks Buffer type: ${full}`);
      }
    }
  };
  for (const r of pkgRoots) scanDts(path.resolve(r));
});

test('v1.0.6 DX & Security: zero-arg Engine.load, constructor/compiler guards, strict URI redaction, and clean public JSDoc', async () => {
  // 1. Direct `new Cyclade1OnnxEngine()` throws clear TypeError
  assert.throws(
    () => new (Cyclade1OnnxEngine as unknown as new () => unknown)(),
    /Cyclade1OnnxEngine\.load\(\)/,
  );

  // 2. Zero-arg `Cyclade1OnnxEngine.load()` with empty CYCLADE_HOME gives actionable pull hint
  const prevCycladeHome = process.env.CYCLADE_HOME;
  const prevOnnxPath = process.env.CYCLADE1_ONNX_PATH;
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-zero-arg-'));
  try {
    process.env.CYCLADE_HOME = emptyHome;
    delete process.env.CYCLADE1_ONNX_PATH;
    await assert.rejects(() => Cyclade1OnnxEngine.load(), /npx @cyclade\/mcp pull/i);
  } finally {
    if (prevCycladeHome === undefined) delete process.env.CYCLADE_HOME;
    else process.env.CYCLADE_HOME = prevCycladeHome;
    if (prevOnnxPath === undefined) delete process.env.CYCLADE1_ONNX_PATH;
    else process.env.CYCLADE1_ONNX_PATH = prevOnnxPath;
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }

  // 3. compileTraceToWebMcp guards missing `name` cleanly
  assert.throws(
    () => compileTraceToWebMcp([], { description: 'missing name' } as unknown as Parameters<typeof compileTraceToWebMcp>[1]),
    /requires a non-empty `name` option/i,
  );

  // 4. redactTaintedText scrubs raw, encodeURIComponent, RFC3986 strict %21, and URLSearchParams '+' variants
  const sec = 'Vault Key#44!';
  const tainted = new Set([sec]);
  const sample = `raw=${sec} enc=${encodeURIComponent(sec)} strict=Vault%20Key%2344%21 plus=Vault+Key%2344%21`;
  const scrubbed = redactTaintedText(sample, tainted);
  assert.equal(scrubbed.includes('Vault'), false, `All secret encodings must be scrubbed: ${scrubbed}`);
  assert.equal(scrubbed.includes('Key'), false, `All secret encodings must be scrubbed: ${scrubbed}`);

  // 5. Public .d.ts files contain zero stale docs/0x or legacy Amont/cycladed comments
  const checkCleanComments = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) checkCleanComments(full);
      else if (ent.name.endsWith('.d.ts')) {
        const content = fs.readFileSync(full, 'utf8');
        assert.equal(/docs\/0\d/i.test(content), false, `Stale docs/0x reference in ${full}`);
        assert.equal(/\b(?:Amont|cycladed)\b/.test(content), false, `Legacy comment in ${full}`);
      }
    }
  };
  checkCleanComments(path.resolve('packages/engine/dist'));
});

test('Hugging Face models-download-stats: pullCycladeModels sends 1 HEAD config.json on fresh download and 0 on cached/dry-run', async () => {
  const http = await import('node:http');
  const { pathToFileURL } = await import('node:url');
  const pullMod = (await import(pathToFileURL(path.resolve('packages/mcp-server/model-pull.mjs')).href)) as {
    pullCycladeModels: (opts: Record<string, unknown>) => Promise<{ ok: boolean }>;
  };

  const dummyWeights = Buffer.from('CYCLADE_ONNX_STUB_BYTES_V1');
  const dummySha = crypto.createHash('sha256').update(dummyWeights).digest('hex');
  let configHeadCount = 0;

  const srv = http.createServer((req, res) => {
    const u = req.url || '';
    if (u.endsWith('/config.json') && req.method === 'HEAD') {
      configHeadCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end();
      return;
    }
    if (u.endsWith('/cyclade-1-int8.onnx')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(dummyWeights);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const endpoint = `http://127.0.0.1:${port}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-hf-stats-'));
  const manifestFile = path.join(tmpDir, 'manifest.json');
  fs.writeFileSync(
    manifestFile,
    JSON.stringify({ files: [{ path: 'cyclade-1-int8.onnx', sha256: dummySha, required: true }] }),
  );
  const destDir = path.join(tmpDir, 'models');
  try {
    // 1. Dry-run MUST send 0 HEAD config.json
    await pullMod.pullCycladeModels({ endpoint, repo: 'cyclade-ai/cyclade-1', revision: 'v1.0.0', dest: destDir, manifest: manifestFile, dryRun: true });
    assert.equal(configHeadCount, 0, 'dry-run must not trigger HF download stats');

    // 2. Fresh download MUST send exactly 1 HEAD config.json
    await pullMod.pullCycladeModels({ endpoint, repo: 'cyclade-ai/cyclade-1', revision: 'v1.0.0', dest: destDir, manifest: manifestFile });
    assert.equal(configHeadCount, 1, 'fresh download must send 1 HEAD config.json for HF download stats');

    // 3. Cached re-run MUST send 0 additional HEAD config.json (no artificial inflation!)
    await pullMod.pullCycladeModels({ endpoint, repo: 'cyclade-ai/cyclade-1', revision: 'v1.0.0', dest: destDir, manifest: manifestFile });
    assert.equal(configHeadCount, 1, 'cached no-op pull must not inflate HF download stats');
  } finally {
    srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
