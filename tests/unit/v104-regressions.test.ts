/**
 * Unit regression suite for v1.0.4 security, .webmcp, brain/causal, lazy-ORT, and CLI hardening.
 * Zero Chromium / zero ONNX download required — safe for clean-HOME CI.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { isPrivateHost, isPrivateIpAddress } from '@cyclade/cdp-core';
import {
  assertSafeNavigationUrl,
  SsrfBlockedError,
  detectLiteralSecret,
  validateWebMcpDocument,
  computeWebMcpIntegrity,
  WebMcpRegistry,
  executeWebMcpFlow,
  evaluateCycladeExpr,
  evaluateCausalGuard,
  CYCLADE1_ROLE40_NAMES,
  type Cyclade1Perception,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine';

const ROOT = process.cwd();
const CLI_PATH = path.join(ROOT, 'packages', 'mcp-server', 'cyclade-cli.mjs');

function makeMinimalPerception(): Cyclade1Perception {
  const role40Probs = new Float32Array(40);
  const causal8Probs = new Float32Array(8);
  const state12Probs = new Float32Array(12);
  const scene12Probs = new Float32Array(12);
  scene12Probs[5] = 0.9; // HOME_PORTAL
  return {
    numNodes: 1,
    numEdges: 0,
    hTemporal: new Float32Array(0),
    role40Probs,
    scene12Probs,
    state12Probs,
    region8Probs: new Float32Array(8),
    causal8Probs,
    readingScore: new Float32Array(1),
    delta8Probs: new Float32Array(8),
    anchor128: new Float32Array(128),
    iconAlign256: new Float32Array(256),
    edge10Probs: new Float32Array(0),
    edgeSrc: new Int32Array(0),
    edgeDst: new Int32Array(0),
    parent2dPred: new Int32Array([-1]),
    webTokens: new Float32Array(0),
    inferMs: 1,
    temporalMode: false,
  };
}

describe('v1.0.4 Unit Regressions — SSRF, .webmcp, Causal Guard, Lazy ORT, CLI', () => {
  it('blocks obfuscated IPv4 (octal/hex/short/int) and RFC special-use ranges in isPrivateHost/isPrivateIpAddress', () => {
    for (const host of [
      '127.1',
      '127.0.1',
      '0177.0.0.1',
      '0x7f.0.0.1',
      '0x7f000001',
      '2130706433',
      '0.0.0.0',
      '169.254.169.254',
      '198.51.100.1',
      '203.0.113.42',
      '2001:db8::1',
      '100::1',
    ]) {
      assert.equal(isPrivateHost(host), true, `isPrivateHost must block "${host}"`);
      assert.equal(isPrivateIpAddress(host), true, `isPrivateIpAddress must block "${host}"`);
    }
    assert.equal(isPrivateHost('93.184.216.34'), false);
    assert.equal(isPrivateHost('example.com'), false);
  });

  it('assertSafeNavigationUrl blocks cross-port localhost pivots and public->localhost pivots even when allowLocalhost=true', () => {
    // Initial load from empty/about:blank is allowed when allowLocalhost=true
    assert.doesNotThrow(() => assertSafeNavigationUrl('http://127.0.0.1:3000/app', '', true));
    assert.doesNotThrow(() => assertSafeNavigationUrl('http://127.0.0.1:3000/page2', 'http://127.0.0.1:3000/app', true));

    // Cross-port pivot (e.g. debugger port 9222) MUST throw SsrfBlockedError
    assert.throws(
      () => assertSafeNavigationUrl('http://127.0.0.1:9222/json/list', 'http://127.0.0.1:3000/app', true),
      (err: unknown) => err instanceof SsrfBlockedError,
    );

    // Public-origin -> localhost pivot MUST throw SsrfBlockedError
    assert.throws(
      () => assertSafeNavigationUrl('http://127.0.0.1:3000/admin', 'https://evil.example.com/', true),
      (err: unknown) => err instanceof SsrfBlockedError,
    );
  });

  it('detectLiteralSecret catches co-located secrets alongside {{secret:...}} placeholders', () => {
    assert.equal(detectLiteralSecret('Bearer {{secret:api_token}}'), null);
    const leaked = detectLiteralSecret('{{secret:ok}} sk-ant-api03-1234567890abcdefghijklmnop');
    assert.ok(leaked, 'co-located real Anthropic API key must not bypass detectLiteralSecret');
  });

  it('validateWebMcpDocument rejects fanout.branches array, missing entry, and enforces requireIntegrity fail-closed', () => {
    const badFlow = {
      specVersion: '1.0',
      version: '1.0.0',
      kind: 'flow',
      id: 'bad-fanout-flow',
      title: 'Bad Fanout',
      steps: [
        {
          id: 'f1',
          kind: 'fanout',
          branches: [{ call: 'a.list' }],
        },
      ],
    };
    const resFlow = validateWebMcpDocument(badFlow);
    assert.equal(resFlow.valid, false);
    assert.ok(resFlow.errors.some((e) => /fanout\.branches/i.test(e)), `Expected fanout.branches error, got: ${resFlow.errors.join('; ')}`);

    const validSite: WebMcpSiteDocument = {
      $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
      specVersion: '1.0',
      version: '1.0.0',
      kind: 'site',
      id: 'integrity-demo',
      title: 'Integrity Demo',
      origins: ['https://example.com'],
      tools: [
        {
          name: 'search',
          description: 'Search items',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'current' },
          steps: [],
        },
      ],
    };
    // Missing integrity rejected when requireIntegrity: true
    assert.equal(validateWebMcpDocument(validSite, { requireIntegrity: true }).valid, false);
    // Sealed integrity passes
    const sealed = { ...validSite, integrity: computeWebMcpIntegrity(validSite) };
    assert.equal(validateWebMcpDocument(sealed, { requireIntegrity: true }).valid, true);
    // Tampered integrity fails
    const tampered = { ...sealed, title: 'Tampered Title' };
    assert.equal(validateWebMcpDocument(tampered, { requireIntegrity: true }).valid, false);
  });

  it('WebMcpRegistry fails closed on missing integrity by default and rejects duplicate site ids', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-reg-v104-'));
    try {
      const baseSite: WebMcpSiteDocument = {
        $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
        specVersion: '1.0',
        version: '1.0.0',
        kind: 'site',
        id: 'dup-site',
        title: 'Site A',
        origins: ['https://a.example.com'],
        tools: [
          {
            name: 'read',
            description: 'Read',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'current' },
            steps: [],
          },
        ],
      };
      // Unsealed file should be rejected by default
      fs.writeFileSync(path.join(tmp, 'a.webmcp'), JSON.stringify(baseSite));
      const regStrict = new WebMcpRegistry({ webmcpDir: tmp, overlaysDir: tmp });
      const r1 = regStrict.reload();
      assert.equal(r1.loadedSites, 0);
      assert.ok(r1.errors.length >= 1);

      // Sealed duplicate id should load 1 and report error for the second
      const sealedA = { ...baseSite, integrity: computeWebMcpIntegrity(baseSite) };
      const sealedB = { ...baseSite, title: 'Site B duplicate', integrity: computeWebMcpIntegrity({ ...baseSite, title: 'Site B duplicate' }) };
      fs.writeFileSync(path.join(tmp, 'a.webmcp'), JSON.stringify(sealedA));
      fs.writeFileSync(path.join(tmp, 'b.webmcp'), JSON.stringify(sealedB));
      const r2 = regStrict.reload();
      assert.equal(r2.loadedSites, 1);
      assert.ok(r2.errors.some((e) => /duplicate site id/i.test(e.errors.join(' '))));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('executeWebMcpFlow enforces permissions.dataFlow fields[] whitelist, fanout failure propagation, and maxConcurrency', async () => {
    const mkSite = (id: string, toolName: string): WebMcpSiteDocument => ({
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
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'current' },
          steps: [],
        },
      ],
    });

    // 1. dataFlow fields[] whitelist violation
    const flowDf: WebMcpFlowDocument = {
      $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
      specVersion: '1.0',
      version: '1.0.0',
      kind: 'flow',
      id: 'df-whitelist',
      name: 'df_whitelist',
      title: 'DataFlow Whitelist',
      description: 'Tests permissions.dataFlow fields whitelist',
      inputSchema: { type: 'object', properties: {} },
      bundledSites: { src: mkSite('src-site', 'get'), dst: mkSite('dst-site', 'put') },
      permissions: { dataFlow: [{ from: 'src', to: 'dst', fields: ['publicTitle'] }] },
      steps: [
        { id: 's1', kind: 'call', call: 'src.get' },
        { id: 's2', kind: 'call', call: 'dst.put', args: { leaked: '{{steps.s1.secretSsn}}' } },
      ],
    };
    const resBlocked = await executeWebMcpFlow(flowDf, {}, {
      callSiteTool: async (alias, siteDoc, toolName) => ({
        ok: true,
        status: 'ok',
        speed: 2,
        siteId: siteDoc.id,
        toolName,
        url: `https://${siteDoc.id}.example.com`,
        outputs: alias === 'src' ? { publicTitle: 'Hello', secretSsn: '999-00-1111' } : { saved: true },
        steps: [],
        elapsedMs: 1,
        llmTokens: 0,
      }),
    });
    assert.equal(resBlocked.ok, false);
    assert.match(resBlocked.error ?? '', /secretSsn|dataFlow/i);

    // 2. fanout maxConcurrency=2 + branch failure propagation
    let active = 0;
    let peakActive = 0;
    const flowFanout: WebMcpFlowDocument = {
      $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
      specVersion: '1.0',
      version: '1.0.0',
      kind: 'flow',
      id: 'fanout-conc',
      name: 'fanout_conc',
      title: 'Fanout Concurrency',
      description: 'Tests fanout maxConcurrency and branch failure propagation',
      inputSchema: { type: 'object', properties: {} },
      bundledSites: {
        s1: mkSite('s1-site', 'fetch'),
        s2: mkSite('s2-site', 'fetch'),
        s3: mkSite('s3-site', 'fetch'),
        s4: mkSite('s4-site', 'fetch'),
      },
      steps: [
        {
          id: 'par',
          kind: 'fanout',
          maxConcurrency: 2,
          branches: {
            b1: { call: 's1.fetch' },
            b2: { call: 's2.fetch' },
            b3: { call: 's3.fetch' },
            b4: { call: 's4.fetch' },
          },
        },
      ],
    };
    const resFan = await executeWebMcpFlow(flowFanout, {}, {
      callSiteTool: async (alias, siteDoc, toolName) => {
        active++;
        peakActive = Math.max(peakActive, active);
        await new Promise((r) => setTimeout(r, 25));
        active--;
        if (alias === 's3') {
          return {
            ok: false,
            status: 'error',
            speed: 2,
            siteId: siteDoc.id,
            toolName,
            url: `https://${siteDoc.id}.example.com`,
            outputs: {},
            steps: [],
            elapsedMs: 25,
            llmTokens: 0,
            error: 'boom_s3',
          };
        }
        return {
          ok: true,
          status: 'ok',
          speed: 2,
          siteId: siteDoc.id,
          toolName,
          url: `https://${siteDoc.id}.example.com`,
          outputs: { alias },
          steps: [],
          elapsedMs: 25,
          llmTokens: 0,
        };
      },
    });
    assert.ok(peakActive <= 2, `fanout exceeded maxConcurrency=2 (peak=${peakActive})`);
    assert.equal(resFan.ok, false, 'failed fanout branch must fail the flow when continueOnError is false');
  });

  it('evaluateCycladeExpr supports space-free arithmetic (a+b, a*b-c)', () => {
    assert.equal(evaluateCycladeExpr('a+b', { a: 4, b: 6 }), 10);
    assert.equal(evaluateCycladeExpr('a*b-c', { a: 3, b: 5, c: 2 }), 13);
    assert.equal(evaluateCycladeExpr('10/2+1', {}), 6);
  });

  it('evaluateCausalGuard respects domTruth.disabled, sceneConf floor, RADIO_OPTION protection, and isInvalid fusion', () => {
    // 1. Active DOM button (`disabled: false`) is NOT falsely blocked when neural `state12.disabledDom = 0.99`
    const p1 = makeMinimalPerception();
    p1.state12Probs[4] = 0.99; // disabledDom
    const v1 = evaluateCausalGuard(p1, 0, undefined, { disabled: false });
    assert.ok(v1);
    assert.equal(v1.isDisabled, false);

    // 2. Low-confidence sensitive scene (LOGIN_WALL < 0.45 or CHECKOUT_PAYMENT < 0.35) does NOT drop commit threshold to 0.36
    const p2 = makeMinimalPerception();
    p2.scene12Probs.fill(0);
    p2.scene12Probs[2] = 0.30; // CHECKOUT_PAYMENT with low conf 0.30 (< 0.35)
    p2.causal8Probs[5] = 0.45; // COMMIT_ACTION 0.45 (would fire at 0.36, must NOT fire at 0.82)
    const v2 = evaluateCausalGuard(p2, 0, undefined, { disabled: false });
    assert.ok(v2);
    assert.equal(v2.requiresConfirmation, false);

    // 3. RADIO_OPTION protected from low-threshold commit gate
    const p3 = makeMinimalPerception();
    p3.scene12Probs.fill(0);
    p3.scene12Probs[2] = 0.85; // CHECKOUT_PAYMENT
    const radioIdx = CYCLADE1_ROLE40_NAMES.indexOf('RADIO_OPTION');
    assert.ok(radioIdx >= 0);
    p3.role40Probs[radioIdx] = 0.70;
    p3.causal8Probs[5] = 0.50; // COMMIT_ACTION
    const v3 = evaluateCausalGuard(p3, 0, undefined, { disabled: false });
    assert.ok(v3);
    assert.equal(v3.role40, 'RADIO_OPTION');
    assert.equal(v3.requiresConfirmation, false);

    // 4. isInvalid fuses domTruth.invalid and neural invalid > valid
    const p4 = makeMinimalPerception();
    p4.state12Probs[2] = 0.70; // valid
    p4.state12Probs[3] = 0.60; // invalid < valid -> false
    assert.equal(evaluateCausalGuard(p4, 0)?.isInvalid, false);
    assert.equal(evaluateCausalGuard(p4, 0, undefined, { invalid: true })?.isInvalid, true);
  });

  it('lazy-loads onnxruntime-node: importing @cyclade/engine/{lens,retina,webmcp} loads 0 ORT modules', () => {
    const out = execFileSync(
      process.execPath,
      [
        '-e',
        `
        require('./packages/engine/dist/lens/project1d.js');
        require('./packages/engine/dist/retina/physics.js');
        require('./packages/engine/dist/webmcp/schema.js');
        const loaded = Object.keys(require.cache).filter((k) => k.includes('onnxruntime'));
        process.stdout.write(JSON.stringify(loaded));
        `,
      ],
      { cwd: ROOT, encoding: 'utf8' },
    );
    assert.deepEqual(JSON.parse(out), [], `onnxruntime-node was eagerly loaded: ${out}`);
  });

  it('CLI hardening: --version, --help side-effect free, unknown flag suggestion, observe protocol hint, skills seal + validate, auto-config JSON isolation', () => {
    // 1. --version
    const ver = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
    assert.equal(ver.status, 0);
    assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);

    // 2. pull --help performs 0 writes in isolated CYCLADE_HOME
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-cli-v104-'));
    try {
      const pullHelp = spawnSync(process.execPath, [CLI_PATH, 'pull', '--help'], {
        env: { ...process.env, CYCLADE_HOME: path.join(emptyHome, 'models-home') },
        encoding: 'utf8',
      });
      assert.equal(pullHelp.status, 0);
      assert.equal(fs.existsSync(path.join(emptyHome, 'models-home')), false, 'pull --help must not create CYCLADE_HOME');

      // 3. Unknown flag rejected with Levenshtein suggestion
      const badFlag = spawnSync(process.execPath, [CLI_PATH, 'init', '--applys'], { encoding: 'utf8' });
      assert.equal(badFlag.status, 1);
      assert.match(badFlag.stderr, /--apply/i);

      // 4. observe missing protocol shows friendly hint
      const badUrl = spawnSync(process.execPath, [CLI_PATH, 'observe', 'wikipedia.org'], { encoding: 'utf8' });
      assert.equal(badUrl.status, 1);
      assert.match(badUrl.stderr, /https:\/\/wikipedia\.org/i);

      // 5. skills seal + skills validate (fail-closed before seal, passes after seal)
      const skillFile = path.join(emptyHome, 'demo.webmcp');
      fs.writeFileSync(
        skillFile,
        JSON.stringify({
          $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
          specVersion: '1.0',
          version: '1.0.0',
          kind: 'site',
          id: 'cli-seal-demo',
          title: 'CLI Seal Demo',
          origins: ['https://example.com'],
          tools: [
            {
              name: 'ping',
              description: 'Ping',
              annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
              inputSchema: { type: 'object', properties: {} },
              entry: { kind: 'current' },
              steps: [],
            },
          ],
        }),
      );
      const valBefore = spawnSync(process.execPath, [CLI_PATH, 'skills', 'validate', skillFile], { encoding: 'utf8' });
      assert.equal(valBefore.status, 1, 'unsealed .webmcp must fail skills validate');
      const sealRes = spawnSync(process.execPath, [CLI_PATH, 'skills', 'seal', skillFile], { encoding: 'utf8' });
      assert.equal(sealRes.status, 0, `skills seal failed: ${sealRes.stderr}`);
      const valAfter = spawnSync(process.execPath, [CLI_PATH, 'skills', 'validate', skillFile], { encoding: 'utf8' });
      assert.equal(valAfter.status, 0, `sealed .webmcp must pass skills validate: ${valAfter.stderr}`);

      // 6. auto-config isolates malformed JSON in one client without crashing dry-run (other clients still configured)
      const fakeUserHome = path.join(emptyHome, 'fake-home');
      fs.mkdirSync(path.join(fakeUserHome, '.cursor'), { recursive: true });
      fs.writeFileSync(path.join(fakeUserHome, '.cursor', 'mcp.json'), '{ BROKEN JSON ');
      fs.mkdirSync(path.join(fakeUserHome, '.windsurf'), { recursive: true });
      fs.writeFileSync(path.join(fakeUserHome, '.windsurf', 'mcp_config.json'), '{}');
      const initDry = spawnSync(process.execPath, [CLI_PATH, 'init', '--home', fakeUserHome, '--json'], { encoding: 'utf8' });
      const parsed = JSON.parse(initDry.stdout) as {
        ok: boolean;
        detectedClients: Array<{ id: string; parseError?: string }>;
        actions: Array<{ id: string; action: string; error?: string }>;
      };
      const cursorRow = parsed.actions.find((a) => a.id === 'cursor');
      assert.ok(cursorRow && cursorRow.action === 'error', `Expected cursor action=error, got: ${JSON.stringify(parsed.actions)}`);
      const cursorDet = parsed.detectedClients.find((c) => c.id === 'cursor');
      assert.ok(cursorDet?.parseError, 'Expected cursor parseError in detectedClients');
    } finally {
      fs.rmSync(emptyHome, { recursive: true, force: true });
    }
  });
});
