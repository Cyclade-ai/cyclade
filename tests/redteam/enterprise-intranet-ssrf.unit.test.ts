/**
 * Permanent Unit Regression Suite — Enterprise Intranet 4-Tier Zero-Trust SSRF,
 * DNS Cache Isolation, Intranet `.webmcp` Schema/Compiler/Flow Hardening, and CLI/MCP Intranet UX.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  allowedTarget,
  isCloudMetadataHost,
  isCloudMetadataIp,
  isIntranetHost,
  isIntranetIp,
  isLoopbackHostName,
  isLoopbackIp,
  isPrivateHost,
  isPrivateIpAddress,
} from '@cyclade/cdp-core';
import {
  assertSafeNavigationUrl,
  assertSafeNavigationUrlWithDns,
  deciderRequeteShadow,
  SsrfBlockedError,
  type NavigationGuardOptions,
} from '@cyclade/engine/browser';
import { evaluateEffectiveCommitGuard } from '@cyclade/engine/hands';
import type { AtomeVisuel, BoiteVisuelle, ChampPhysique, GrapheGestalt } from '@cyclade/engine/retina';
import type { CycladeNode, CycladeWorld } from '@cyclade/engine/brain';
import {
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  deriveSiteIdFromOrigin,
  executeWebMcpFlow,
  executeWebMcpTool,
  isValidOriginString,
  isValidSiteId,
  MAX_FLOW_DYNAMIC_STEPS,
  MAX_FLOW_STEPS,
  MAX_FOREACH_DEPTH,
  MAX_SITE_STEPS,
  validateWebMcpDocument,
  WEBMCP_SPEC_VERSION,
  type RecordedTraceEntry,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine/webmcp';

const REPO_ROOT = path.resolve(__dirname, '../..');
const CLI_PATH = path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-cli.mjs');
const MCP_PATH = path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-mcp.mjs');

describe('Enterprise Intranet 4-Tier Zero-Trust SSRF & CLI/WebMCP Unit Guard', () => {
  it('1. 4-Tier classification cleanly separates Tier-0 IMDS, Tier-1 Loopback, Tier-2 Intranet, and Tier-3 Public', () => {
    const imdsTargets = [
      '169.254.169.254',
      '169.254.0.1',
      '169.254.170.2',
      '100.100.100.200',
      '0.0.0.0',
      '0.1.2.3',
      '224.0.0.1',
      '255.255.255.255',
      '0251.0376.0251.0376',
      '0xa9fea9fe',
      '2852039166',
      '169.254.169.254.',
      '::',
      'fe80::1',
      'fe80::1%eth0',
      'fd00:ec2::254',
      'fd00:0ec2:0:0:0:0:0:0254',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '::ffff:0:169.254.169.254',
      '64:ff9b::169.254.169.254',
      '2002:a9fe:a9fe::1',
      'metadata',
      'metadata.google.internal',
      'metadata.google.internal.',
      'sub.metadata.google.internal',
      'metadata.goog',
      'sub.metadata.goog',
      'instance-data',
      'instance-data.ec2.internal',
      'metadata.ec2.internal',
      'metadata.azure.internal',
      'metadata.nic.internal',
      'metadata.tencentyun.com',
      'metadata.corp.internal',
      'instance-data.corp.local',
      'metadata.corp.local',
    ];
    for (const host of imdsTargets) {
      assert.equal(isCloudMetadataHost(host), true, `Tier-0 IMDS must match ${host}`);
      assert.equal(isIntranetHost(host), false, `Tier-0 IMDS ${host} must NEVER be classified as Tier-2 intranet`);
      assert.equal(isPrivateHost(host), true, `isPrivateHost must return true for Tier-0 IMDS ${host}`);
    }

    const loopbackTargets = [
      '127.0.0.1',
      '127.0.0.2',
      '127.255.255.254',
      'localhost',
      'localhost.',
      'api.localhost',
      '::1',
      '::ffff:127.0.0.1',
      '0177.0.0.1',
      '0x7f000001',
      '2130706433',
    ];
    for (const host of loopbackTargets) {
      assert.equal(isLoopbackHostName(host), true, `Tier-1 loopback must match ${host}`);
      assert.equal(isIntranetHost(host), false, `Tier-1 loopback ${host} must NEVER be classified as Tier-2 intranet`);
      assert.equal(isPrivateHost(host), true, `isPrivateHost must return true for loopback ${host}`);
    }

    const intranetTargets = [
      '10.0.1.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.50',
      '100.64.1.5',
      'fd00::1',
      'fc00::42',
      'erp.corp.local',
      'api.internal',
      'jira.corp',
      'nas.lan',
      'router.home.arpa',
      'portal.intranet',
      'svc.private',
      'erp',
      'gitlab',
    ];
    for (const host of intranetTargets) {
      assert.equal(isIntranetHost(host), true, `Tier-2 intranet must match ${host}`);
      assert.equal(isCloudMetadataHost(host), false, `Tier-2 intranet ${host} must not trigger IMDS`);
      assert.equal(isLoopbackHostName(host), false, `Tier-2 intranet ${host} must not trigger loopback`);
      assert.equal(isPrivateHost(host), true, `isPrivateHost must cover intranet host ${host}`);
    }

    // Consistency across allowedTarget() & deciderRequeteShadow() for single-label & *.metadata.goog
    assert.equal(allowedTarget('http://erp:8080/api', 'https://public.example.com/').ok, false);
    assert.equal(allowedTarget('http://sub.metadata.goog/computeMetadata/v1/', 'https://public.example.com/').ok, false);
    assert.equal(deciderRequeteShadow('GET', 'http://erp:8080/api').autorise, false);
    assert.equal(deciderRequeteShadow('GET', 'http://sub.metadata.goog/').autorise, false);

    // Public hosts & IPs must NOT match private/intranet/IMDS/loopback
    for (const pub of ['example.com', 'github.com', '93.184.216.34', '1.1.1.1']) {
      assert.equal(isCloudMetadataHost(pub), false, pub);
      assert.equal(isLoopbackHostName(pub), false, pub);
      assert.equal(isIntranetHost(pub), false, pub);
      assert.equal(isPrivateHost(pub), false, pub);
    }
    assert.equal(isCloudMetadataIp('100.100.100.200'), true);
    assert.equal(isIntranetIp('100.100.100.200'), false);
    assert.equal(isIntranetIp('100.64.0.10'), true);
    assert.equal(isLoopbackIp('::1'), true);
    assert.equal(isPrivateIpAddress('10.0.1.5'), true);
    assert.equal(isPrivateIpAddress('93.184.216.34'), false);
  });

  it('2. Default fail-closed blocks all intranet hosts; allowPrivateNetwork unlocks Tier-2 ONLY (NEVER Tier-0 IMDS, Tier-1 loopback, or debugger ports)', () => {
    const intranetUrls = [
      'http://10.0.1.5:8080/dashboard',
      'https://172.16.4.20/api',
      'http://192.168.1.50/',
      'http://[fd00::1]:8080/',
      'https://erp.corp.local:8443/invoices',
      'http://jira.internal/issues',
      'http://erp:8080/home',
    ];
    for (const url of intranetUrls) {
      assert.throws(
        () => assertSafeNavigationUrl(url, '', false),
        (err: unknown) => err instanceof SsrfBlockedError && /allow-private-network|allowedPrivateOrigins/i.test(err.message),
        `Default policy MUST block ${url}`,
      );
      assert.doesNotThrow(
        () => assertSafeNavigationUrl(url, '', false, { allowPrivateNetwork: true }),
        `allowPrivateNetwork: true MUST allow ${url}`,
      );
    }

    // Even with allowPrivateNetwork: true AND hostile allowedPrivateOrigins wildcards/CIDRs, Tier-0 IMDS & Tier-1 Loopback stay BLOCKED!
    const hostileOpts: NavigationGuardOptions = {
      allowPrivateNetwork: true,
      allowedPrivateOrigins: [
        '*.internal',
        '*.local',
        '*.ec2.internal',
        '*.azure.internal',
        '*.tencentyun.com',
        '*.goog',
        '169.254.0.0/16',
        '169.254.169.254',
        '100.64.0.0/10',
        '127.0.0.0/8',
        'http://127.0.0.1:9222',
        'http://169.254.169.254',
      ],
      blockedLoopbackPorts: new Set([9222, 9229, 41234]),
    };

    const immutableBlockedUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.170.2/v2/credentials',
      'http://100.100.100.200/latest/meta-data/',
      'http://0251.0376.0251.0376/latest/meta-data/',
      'http://0xa9fea9fe/latest/meta-data/',
      'http://2852039166/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://[64:ff9b::169.254.169.254]/latest/meta-data/',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[fe80::1]/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata.google.internal./computeMetadata/v1/',
      'http://sub.metadata.google.internal/computeMetadata/v1/',
      'http://metadata.goog/computeMetadata/v1/',
      'http://sub.metadata.goog/computeMetadata/v1/',
      'http://metadata/latest/',
      'http://instance-data/latest/',
      'http://instance-data.ec2.internal/latest/meta-data/',
      'http://metadata.ec2.internal/latest/meta-data/',
      'http://metadata.azure.internal/metadata/instance',
      'http://metadata.nic.internal/latest/',
      'http://metadata.tencentyun.com/latest/meta-data/',
      'http://metadata.corp.local/latest/',
      'http://instance-data.corp.local/latest/',
      'http://0.0.0.0:8080/',
      'http://[::]:8080/',
      // Tier-1 Loopback must stay blocked when allowLocalhost is false!
      'http://127.0.0.1:8080/',
      'http://localhost:3000/',
      'http://sub.localhost:3000/',
      'http://[::1]:8080/',
      'http://0177.0.0.1:8080/',
      'http://0x7f000001:8080/',
      'http://2130706433:8080/',
    ];
    for (const url of immutableBlockedUrls) {
      assert.throws(
        () => assertSafeNavigationUrl(url, '', false, hostileOpts),
        SsrfBlockedError,
        `MUST stay permanently blocked even under hostile allowPrivateNetwork/wildcards: ${url}`,
      );
    }

    // Debugger ports MUST stay blocked EVEN when BOTH allowLocalhost: true AND allowPrivateNetwork: true!
    for (const dbg of [
      'http://127.0.0.1:9222/json/list',
      'http://localhost:9229/json',
      'http://127.0.0.1:41234/json/version',
      'http://[::1]:9222/json',
    ]) {
      assert.throws(
        () => assertSafeNavigationUrl(dbg, '', true, hostileOpts),
        (err: unknown) => err instanceof SsrfBlockedError && /debugger port/i.test(err.message),
        `Debugger port MUST stay blocked: ${dbg}`,
      );
    }

    // Default 9222/9229 debugger port lock MUST fire even when opts / blockedLoopbackPorts are omitted!
    for (const defaultDbg of [
      'http://127.0.0.1:9222/json/list',
      'http://localhost:9229/json',
      'http://[::1]:9222/json',
      'http://0.0.0.0:9222/json',
    ]) {
      assert.throws(
        () => assertSafeNavigationUrl(defaultDbg, '', true),
        SsrfBlockedError,
        `Default 9222/9229 MUST stay blocked even without explicit opts: ${defaultDbg}`,
      );
    }
  });

  it('3. Fine-grained allowedPrivateOrigins enforces exact origin, strict dot-boundary *.suffix, and safe RFC1918 CIDRs', () => {
    // Exact origin: scheme + host + port must match
    const exactOpts: NavigationGuardOptions = { allowedPrivateOrigins: ['https://erp.corp.local:8443'] };
    assert.doesNotThrow(() => assertSafeNavigationUrl('https://erp.corp.local:8443/invoices', '', false, exactOpts));
    assert.throws(() => assertSafeNavigationUrl('http://erp.corp.local:8443/invoices', '', false, exactOpts), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('https://erp.corp.local:9443/invoices', '', false, exactOpts), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('https://hr.corp.local:8443/invoices', '', false, exactOpts), SsrfBlockedError);

    // Wildcard suffix: strict dot-boundary (no evilcorp.local or corp.local.evil.com!)
    const wildOpts: NavigationGuardOptions = {
      allowedPrivateOrigins: ['*.corp.local', 'https://*.internal.acme.local:8443'],
    };
    assert.doesNotThrow(() => assertSafeNavigationUrl('http://erp.corp.local/', '', false, wildOpts));
    assert.doesNotThrow(() => assertSafeNavigationUrl('https://sub.erp.corp.local:8443/', '', false, wildOpts));
    assert.doesNotThrow(() => assertSafeNavigationUrl('https://api.internal.acme.local:8443/v1', '', false, wildOpts));
    assert.throws(() => assertSafeNavigationUrl('http://evilcorp.local/', '', false, wildOpts), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('http://corp.local/', '', false, wildOpts), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('http://api.internal.acme.local:8443/v1', '', false, wildOpts), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('https://api.internal.acme.local:9443/v1', '', false, wildOpts), SsrfBlockedError);

    // Safe RFC1918 CIDRs vs rejected overly broad / IMDS / loopback CIDRs
    const cidrOpts: NavigationGuardOptions = { allowedPrivateOrigins: ['10.20.0.0/16', '192.168.5.0/24'] };
    assert.doesNotThrow(() => assertSafeNavigationUrl('http://10.20.1.99:8080/', '', false, cidrOpts));
    assert.doesNotThrow(() => assertSafeNavigationUrl('http://192.168.5.42/', '', false, cidrOpts));
    assert.throws(() => assertSafeNavigationUrl('http://10.21.0.1/', '', false, cidrOpts), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('http://192.168.6.1/', '', false, cidrOpts), SsrfBlockedError);

    const broadBadCidrs: NavigationGuardOptions = {
      allowedPrivateOrigins: ['0.0.0.0/0', '10.0.0.0/4', '172.0.0.0/8', '192.168.0.0/8', '169.254.0.0/16', '127.0.0.0/8'],
    };
    assert.throws(() => assertSafeNavigationUrl('http://10.1.2.3/', '', false, broadBadCidrs), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('http://172.16.1.1/', '', false, broadBadCidrs), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('http://192.168.1.1/', '', false, broadBadCidrs), SsrfBlockedError);
    assert.throws(() => assertSafeNavigationUrl('http://169.254.169.254/', '', false, broadBadCidrs), SsrfBlockedError);
  });

  it('4. Immutable public->private anti-pivot AND DNS cache isolation (corporate DNS->RFC1918 never poisons public cache)', async () => {
    const corpOpts: NavigationGuardOptions = {
      allowPrivateNetwork: true,
      allowedPrivateOrigins: ['10.0.0.0/8', '*.corp.local', 'https://*.acme.example'],
    };

    // Public origin -> literal RFC1918 or *.corp.local MUST be blocked even with allowPrivateNetwork: true
    assert.throws(
      () => assertSafeNavigationUrl('http://10.0.1.5:8080/admin', 'https://evil.example.com/landing', false, corpOpts),
      (err: unknown) => err instanceof SsrfBlockedError && /public-to-private/i.test(err.message),
    );
    assert.throws(
      () => assertSafeNavigationUrl('https://erp.corp.local/api', 'https://evil.example.com/landing', false, corpOpts),
      (err: unknown) => err instanceof SsrfBlockedError && /public-to-private/i.test(err.message),
    );

    // Intranet origin -> another authorized intranet origin IS permitted
    assert.doesNotThrow(() =>
      assertSafeNavigationUrl('https://sso.corp.local/oauth', 'https://erp.corp.local/invoices', false, corpOpts),
    );

    // Corporate DNS: erp.acme.example -> 10.10.1.5
    const corpDns = async (host: string) => {
      if (host === 'erp.acme.example') return [{ address: '10.10.1.5' }];
      if (host === 'mixed-priv.example') return [{ address: '93.184.216.34' }, { address: '10.10.1.5' }];
      if (host === 'mixed-loop.example') return [{ address: '93.184.216.34' }, { address: '127.0.0.1' }];
      if (host === 'rebinder-self.example') return [{ address: '10.10.1.5' }];
      if (host === 'evil-imds.corp.local') return [{ address: '10.10.1.5' }, { address: '169.254.169.254' }];
      if (host === 'evil-loop.corp.local') return [{ address: '127.0.0.1' }];
      if (host === 'evil-ali.corp.local') return [{ address: '100.100.100.200' }];
      if (host === 'evil-v6imds.corp.local') return [{ address: 'fd00:ec2::254' }];
      return [{ address: '93.184.216.34' }];
    };

    // Allowed when starting fresh with allowPrivateNetwork: true or matching allowedPrivateOrigins
    await assert.doesNotReject(() =>
      assertSafeNavigationUrlWithDns('https://erp.acme.example/app', '', false, {
        allowPrivateNetwork: true,
        dnsLookup: corpDns,
      }),
    );
    await assert.doesNotReject(() =>
      assertSafeNavigationUrlWithDns('https://erp.acme.example/app', '', false, {
        allowedPrivateOrigins: ['https://*.acme.example'],
        dnsLookup: corpDns,
      }),
    );
    await assert.doesNotReject(() =>
      assertSafeNavigationUrlWithDns('https://erp.acme.example/app', '', false, {
        allowedPrivateOrigins: ['10.10.0.0/16'],
        dnsLookup: corpDns,
      }),
    );

    // ZERO cache poisoning: immediately calling WITHOUT allowPrivateNetwork MUST still block erp.acme.example!
    await assert.rejects(
      () => assertSafeNavigationUrlWithDns('https://erp.acme.example/app', '', false, { dnsLookup: corpDns }),
      SsrfBlockedError,
    );

    // Public-to-private pivot via corporate DNS MUST be blocked even with allowPrivateNetwork: true!
    await assert.rejects(
      () =>
        assertSafeNavigationUrlWithDns('https://erp.acme.example/app', 'https://evil.example.com/', false, {
          allowPrivateNetwork: true,
          dnsLookup: corpDns,
        }),
      (err: unknown) => err instanceof SsrfBlockedError && /public-to-private/i.test(err.message),
    );

    // DNS rebinding / dual-record pointing to IMDS, Alibaba IMDS, IPv6 IMDS, or loopback ALWAYS blocked!
    for (const badHost of [
      'https://evil-imds.corp.local/',
      'https://evil-loop.corp.local/',
      'https://evil-ali.corp.local/',
      'https://evil-v6imds.corp.local/',
      'https://mixed-priv.example/',
      'https://mixed-loop.example/',
    ]) {
      await assert.rejects(
        () =>
          assertSafeNavigationUrlWithDns(badHost, '', false, {
            allowPrivateNetwork: true,
            allowedPrivateOrigins: ['*.corp.local', '10.0.0.0/8'],
            dnsLookup: corpDns,
          }),
        SsrfBlockedError,
        `DNS resolution to IMDS/loopback/mixed public+private MUST always be blocked for ${badHost}`,
      );
    }

    // DNS cache self-poisoning defense: public origin attempting to pivot to itself rebound to RFC1918 MUST be blocked
    // AND MUST NOT insert into DNS_PRIVATE_HOST_CACHE so subsequent pivots from that origin stay blocked!
    await assert.rejects(
      () =>
        assertSafeNavigationUrlWithDns('https://rebinder-self.example/p1', 'https://rebinder-self.example/', false, {
          allowPrivateNetwork: true,
          dnsLookup: corpDns,
        }),
      (err: unknown) => err instanceof SsrfBlockedError && /public-to-private/i.test(err.message),
      'First public-to-private self-rebind MUST be blocked',
    );
    assert.throws(
      () => assertSafeNavigationUrl('http://10.10.1.5/admin', 'https://rebinder-self.example/', false, { allowPrivateNetwork: true }),
      (err: unknown) => err instanceof SsrfBlockedError && /public-to-private/i.test(err.message),
      'Failed pivot MUST NOT poison DNS_PRIVATE_HOST_CACHE for subsequent requests',
    );

    // DNS resolution timeout MUST fail CLOSED with SsrfBlockedError (never fail-open!)
    await assert.rejects(
      () =>
        assertSafeNavigationUrlWithDns('https://slow-dns-timeout.example/', '', false, {
          dnsLookup: () => new Promise<Array<{ address: string }>>(() => {}),
        }),
      (err: unknown) => err instanceof SsrfBlockedError && /timed out/i.test(err.message),
      'DNS resolution timeout MUST fail closed with SsrfBlockedError',
    );
  });

  it('5. .webmcp schema, compiler & flow-runner enforce strict intranet origins, upload warning, retry pruning, and forEach isolation', async () => {
    // Valid intranet & public origins
    for (const okOrigin of [
      'http://erp:8080',
      'https://erp.corp.local:8443',
      'http://10.0.1.5:8080',
      'http://[fd00::1]:8080',
      'https://github.com',
    ]) {
      assert.equal(isValidOriginString(okOrigin), true, `Expected valid origin: ${okOrigin}`);
      const siteId = deriveSiteIdFromOrigin(okOrigin);
      assert.equal(isValidSiteId(siteId), true, `deriveSiteIdFromOrigin(${okOrigin}) -> "${siteId}" must be valid siteId`);
    }

    // Reserved Windows hostnames must still derive a safe non-reserved siteId
    for (const reservedOrigin of ['http://con:8080', 'http://nul:8080', 'http://aux.corp.local']) {
      const siteId = deriveSiteIdFromOrigin(reservedOrigin);
      assert.equal(isValidSiteId(siteId), true, `Reserved origin ${reservedOrigin} derived invalid siteId "${siteId}"`);
    }

    // Malformed / credential / path / query / fragment / backslash origins MUST be rejected
    for (const badOrigin of [
      'https://user:pass@erp.corp',
      'https://user@erp.corp',
      'https://@erp.corp',
      'https://erp.corp/path',
      'https://erp.corp/',
      'https://erp.corp?q=1',
      'https://erp.corp?',
      'https://erp.corp#frag',
      'https://erp.corp#',
      'https://erp.corp\\',
      'file:///etc/passwd',
      'ftp://erp.corp',
      'erp.corp',
    ]) {
      assert.equal(isValidOriginString(badOrigin), false, `Expected rejected origin: ${badOrigin}`);
    }

    // Site document with valid intranet origins passes validation; > MAX_SITE_STEPS rejected
    const baseSite: WebMcpSiteDocument = {
      specVersion: WEBMCP_SPEC_VERSION,
      kind: 'site',
      id: 'erp_intranet',
      version: '1.0.0',
      title: 'Corp ERP',
      origins: ['http://erp:8080', 'http://[fd00::1]:8080'],
      tools: [
        {
          name: 'search_invoices',
          description: 'Search intranet invoices',
          inputSchema: { type: 'object', properties: {}, required: [] },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          entry: { kind: 'url', url: 'http://erp:8080/invoices' },
          steps: [{ id: 's1', kind: 'wait', ms: 10 }],
        },
      ],
    };
    const siteCheck = validateWebMcpDocument(baseSite);
    assert.equal(siteCheck.valid, true, siteCheck.errors.join('; '));

    const tooManyStepsSite: WebMcpSiteDocument = {
      ...baseSite,
      tools: [
        {
          ...baseSite.tools[0],
          steps: Array.from({ length: MAX_SITE_STEPS + 1 }, (_, i) => ({ id: `s_${i}`, kind: 'wait' as const, ms: 1 })),
        },
      ],
    };
    assert.equal(validateWebMcpDocument(tooManyStepsSite).valid, false);

    // Compiler: emits non-fatal warning on SDK-only `upload` trace entry & prunes validation-error submit retry
    const trace: RecordedTraceEntry[] = [
      {
        ts: 1,
        kind: 'goto',
        url: 'http://erp:8080/invoices',
        origin: 'http://erp:8080',
        succeeded: true,
        afterUrl: 'http://erp:8080/invoices',
        value: 'http://erp:8080/invoices',
      },
      {
        ts: 2,
        kind: 'fill',
        url: 'http://erp:8080/invoices',
        origin: 'http://erp:8080',
        succeeded: true,
        afterUrl: 'http://erp:8080/invoices',
        value: 'WRONG',
        anchor: { label: 'Invoice Ref', role40: 'TEXT_INPUT', roleHint: 'textbox', zoneHint: 'main' },
      },
      {
        ts: 3,
        kind: 'click',
        url: 'http://erp:8080/invoices',
        origin: 'http://erp:8080',
        succeeded: true,
        afterUrl: 'http://erp:8080/invoices',
        validationErrorAppeared: true,
        anchor: { label: 'Save Draft', role40: 'ACTION_BUTTON', roleHint: 'button', zoneHint: 'main' },
      },
      {
        ts: 4,
        kind: 'fill',
        url: 'http://erp:8080/invoices',
        origin: 'http://erp:8080',
        succeeded: true,
        afterUrl: 'http://erp:8080/invoices',
        value: 'INV-2026',
        anchor: { label: 'Invoice Ref', role40: 'TEXT_INPUT', roleHint: 'textbox', zoneHint: 'main' },
      },
      {
        ts: 5,
        kind: 'upload',
        url: 'http://erp:8080/invoices',
        origin: 'http://erp:8080',
        succeeded: true,
        afterUrl: 'http://erp:8080/invoices',
        uploadFiles: ['receipt.pdf'],
      },
      {
        ts: 6,
        kind: 'click',
        url: 'http://erp:8080/invoices',
        origin: 'http://erp:8080',
        succeeded: true,
        afterUrl: 'http://erp:8080/invoices/saved',
        anchor: { label: 'Save Draft', role40: 'ACTION_BUTTON', roleHint: 'button', zoneHint: 'main' },
      },
    ];
    const compiled = compileTraceToWebMcp(trace, {
      name: 'save_invoice',
      description: 'Save draft invoice',
    });
    assert.ok((compiled.warnings ?? []).some((w: string) => /upload/i.test(w)), `Expected non-fatal upload warning, got: ${JSON.stringify(compiled.warnings)}`);
    const compiledJson = JSON.stringify(compiled.doc);
    assert.equal(compiledJson.includes('WRONG'), false, 'Validation-error failed fill "WRONG" must be pruned');

    // Flow runner: forEach + when: false MUST emit null (ZERO stale iteration bleed) + enforce MAX_FOREACH_DEPTH
    const flowDoc: WebMcpFlowDocument = {
      specVersion: WEBMCP_SPEC_VERSION,
      kind: 'flow',
      id: 'foreach_bleed_guard',
      version: '1.0.0',
      name: 'foreach_bleed_guard',
      title: 'ForEach Bleed Guard',
      description: 'Verifies when: false never bleeds prior iteration output',
      uses: { erp: { id: 'erp_intranet' } },
      inputSchema: { type: 'object', properties: {}, required: [] },
      steps: [
        {
          id: 'seed',
          kind: 'transform',
          expr: '[{"id":"A","active":true},{"id":"B","active":false},{"id":"C","active":true}]',
        },
        {
          id: 'loop',
          kind: 'forEach',
          over: 'steps.seed',
          as: 'row',
          steps: [
            {
              id: 'pick',
              kind: 'transform',
              when: 'row.active == true',
              expr: 'row.id',
            },
          ],
        },
      ],
      outputs: { results: '{{steps.loop}}' },
    };
    const flowVal = validateWebMcpDocument(flowDoc);
    assert.equal(flowVal.valid, true, flowVal.errors.join('; '));
    const sealedFlowDoc: WebMcpFlowDocument = {
      ...flowDoc,
      integrity: computeWebMcpIntegrity(flowDoc),
    };
    const flowRes = await executeWebMcpFlow(sealedFlowDoc, {}, {
      registry: { getSite: () => undefined, findSiteByOrigin: () => undefined } as unknown as Parameters<typeof executeWebMcpFlow>[2]['registry'],
      replayCtx: {} as unknown as Parameters<typeof executeWebMcpFlow>[2]['replayCtx'],
    });
    assert.equal(flowRes.ok, true, flowRes.error);
    assert.deepEqual(flowRes.outputs.results, ['A', null, 'C']);

    // Deeply nested forEach exceeding MAX_FOREACH_DEPTH must be rejected
    let nestedBody: WebMcpFlowDocument['steps'] = [{ id: 'leaf', kind: 'transform', expr: 'true' }];
    for (let d = 0; d <= MAX_FOREACH_DEPTH; d++) {
      nestedBody = [{ id: `fe_${d}`, kind: 'forEach', over: 'steps.seed', as: `v${d}`, steps: nestedBody }];
    }
    const deepFlow: WebMcpFlowDocument = {
      specVersion: WEBMCP_SPEC_VERSION,
      kind: 'flow',
      id: 'deep_foreach',
      version: '1.0.0',
      name: 'deep_foreach',
      title: 'Deep ForEach Guard',
      description: 'Exceeds max forEach nesting',
      uses: { erp: { id: 'erp_intranet' } },
      inputSchema: { type: 'object', properties: {}, required: [] },
      steps: [{ id: 'seed', kind: 'transform', expr: '[1]' }, ...nestedBody],
      outputs: {},
    };
    const deepVal = validateWebMcpDocument(deepFlow);
    assert.equal(deepVal.valid, false, 'Flow exceeding MAX_FOREACH_DEPTH must fail validation');
    assert.ok(
      deepVal.errors.some((e: string) => /forEach|depth|nesting/i.test(e)),
      `Expected forEach depth error, got: ${deepVal.errors.join('; ')}`,
    );
    assert.ok(MAX_FLOW_STEPS >= 50 && MAX_FLOW_DYNAMIC_STEPS >= 100);

    // Prototype pollution defense in executeWebMcpTool() for unvalidated in-memory docs & args
    const protoDoc = {
      specVersion: WEBMCP_SPEC_VERSION,
      kind: 'site',
      id: 'proto_guard_test',
      version: '1.0.0',
      title: 'Proto Guard',
      origins: ['https://example.com'],
      tools: [
        {
          name: 'ping',
          description: 'Proto guard test',
          inputSchema: { type: 'object', properties: { __proto__: { type: 'string' }, safe: { type: 'string' } }, required: [] },
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          entry: { kind: 'current' },
          steps: [
            {
              id: 'ex',
              kind: 'extract',
              fields: JSON.parse('{"__proto__":{"sources":[{"kind":"page_meta","metaKey":"title"}]},"ok":{"sources":[{"kind":"page_meta","metaKey":"title"}]}}'),
            },
          ],
        },
      ],
    } as unknown as WebMcpSiteDocument;
    const hostileArgs = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":"bad","safe":"ok"}') as Record<string, unknown>;
    const fakePage = {
      world: { url: 'https://example.com/', title: 'Safe Title', scene12: 'HOME_PORTAL', nodes: [], blockingOverlay: false },
      observe: async () => ({ world: { url: 'https://example.com/', title: 'Safe Title', scene12: 'HOME_PORTAL', nodes: [], blockingOverlay: false } }),
      getNavigationSecurityPolicy: () => ({ allowLocalhost: false }),
      getPassiveNetworkJson: () => [],
    } as unknown as Parameters<typeof executeWebMcpTool>[3]['page'];
    const protoRes = await executeWebMcpTool(protoDoc, 'ping', hostileArgs, {
      page: fakePage,
      verifyIntegrity: false,
    });
    assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype MUST NOT be polluted');
    if (protoRes.ok) {
      assert.equal(Object.prototype.hasOwnProperty.call(protoRes.outputs, '__proto__'), false, '__proto__ output key MUST be blocked');
      assert.equal(protoRes.outputs.ok, 'Safe Title');
    }
  });

  it('6. CLI & MCP intranet flags, missing-value rejection, 3-way SSRF hints, and TOOLS scroll.target schema budget', async () => {
    // Missing value on --allow-private-origins MUST exit 1 across observe, peek, mcp
    for (const [script, args] of [
      [CLI_PATH, ['observe', 'http://10.0.1.5:8080/', '--allow-private-origins']],
      [CLI_PATH, ['peek', 'http://10.0.1.5:8080/', '--allow-private-origins']],
      [MCP_PATH, ['--allow-private-origins']],
    ] as Array<[string, string[]]>) {
      const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 10_000 });
      assert.equal(r.status, 1, `Expected exit 1 for ${args.join(' ')}`);
      assert.match(r.stderr, /requires a non-empty value/i);
    }

    // 3-way smart SSRF hints on `cyclade observe`:
    // (a) RFC1918 intranet -> suggests --allow-private-origins / --allow-private-network (NOT --allow-localhost)
    const rPriv = spawnSync(process.execPath, [CLI_PATH, 'observe', 'http://10.0.1.5:8080/'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(rPriv.status, 1);
    assert.match(rPriv.stderr, /--allow-private-origins|--allow-private-network/i);
    assert.doesNotMatch(rPriv.stderr, /--allow-localhost/i);

    // (b) Loopback -> suggests --allow-localhost
    const rLoop = spawnSync(process.execPath, [CLI_PATH, 'observe', 'http://127.0.0.1:1/'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(rLoop.status, 1);
    assert.match(rLoop.stderr, /--allow-localhost/i);

    // (c) Cloud IMDS stays permanently blocked EVEN WITH --allow-private-network + --allow-private-origins 169.254.0.0/16!
    const rImds = spawnSync(
      process.execPath,
      [CLI_PATH, 'observe', 'http://169.254.169.254/latest/meta-data/', '--allow-private-network', '--allow-private-origins', '169.254.0.0/16'],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(rImds.status, 1);
    assert.match(rImds.stderr, /permanently blocked|cloud metadata/i);

    // (d) Debugger port 9222/9229 MUST stay blocked on `cyclade observe` even with `--allow-localhost`!
    const rDbg = spawnSync(
      process.execPath,
      [CLI_PATH, 'observe', 'http://127.0.0.1:9222/json/list', '--allow-localhost'],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(rDbg.status, 1);
    assert.match(rDbg.stderr, /debugger port|permanently blocked/i);

    // `cyclade init` passes intranet + TLS flags through cleanly in dry-run JSON
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-intranet-init-'));
    try {
      const rInit = spawnSync(
        process.execPath,
        [
          CLI_PATH,
          'init',
          '--home',
          fakeHome,
          '--allow-private-network',
          '--allow-private-origins',
          'https://erp.corp.local,10.0.0.0/8',
          '--ignore-https-errors',
          '--json',
        ],
        { encoding: 'utf8', timeout: 10_000 },
      );
      assert.equal(rInit.status, 0, rInit.stderr);
      const parsed = JSON.parse(rInit.stdout) as { mcpArgs: string[] };
      assert.ok(parsed.mcpArgs.includes('--allow-private-network'));
      assert.ok(parsed.mcpArgs.includes('--allow-private-origins'));
      assert.ok(parsed.mcpArgs.includes('https://erp.corp.local,10.0.0.0/8'));
      assert.ok(parsed.mcpArgs.includes('--ignore-https-errors'));
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }

    // MCP TOOLS exposes scroll.target and stays <= 6,000 JSON chars
    const mcpMod = (await import(pathToFileURL(MCP_PATH).href)) as {
      TOOLS: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
    };
    const scrollTool = mcpMod.TOOLS.find((t) => t.name === 'scroll');
    assert.ok(scrollTool, 'Expected scroll tool in MCP TOOLS');
    assert.ok(scrollTool.inputSchema.properties?.target, 'Expected optional target property on MCP scroll tool');
    const serializedLen = JSON.stringify(mcpMod.TOOLS).length;
    assert.ok(serializedLen <= 6_000, `MCP TOOLS schema size ${serializedLen} exceeded 6,000 char budget`);
  });

  it('7. Commit Gate blocks reversible-modifier / drawer-button bypasses while preserving benign drawer read-only actions', () => {
    const buildDrawerWorld = (label: string, opts: { zPlane: number; neuralCommit: boolean }) => {
      const zeroVec128 = new Float32Array(128);
      const proseAtom: AtomeVisuel = {
        idx: 0,
        tag: 'P',
        roleAttr: '',
        inputType: '',
        href: '',
        texte: 'Confirm wire payment details before irreversibly transferring $4,200.00 to vendor account.',
        placeholder: '',
        valeur: '',
        docRect: [820, 90, 340, 48],
        vpRect: [820, 90, 340, 48],
        zPlane: opts.zPlane,
        fixedRootId: opts.zPlane >= 1 ? 10 : 0,
        boiteParente: 0,
        occluded: false,
        opticallyInvisible: false,
        isNativeButton: false,
        isNativeLink: false,
        isNativeInput: false,
        isSubmitButton: false,
        disabled: false,
        checked: false,
        ariaLabelOnly: false,
      } as unknown as AtomeVisuel;

      const btnAtom: AtomeVisuel = {
        idx: 1,
        tag: 'BUTTON',
        roleAttr: 'button',
        inputType: '',
        href: '',
        texte: label,
        placeholder: '',
        valeur: '',
        docRect: [820, 160, 190, 36],
        vpRect: [820, 160, 190, 36],
        zPlane: opts.zPlane,
        fixedRootId: opts.zPlane >= 1 ? 10 : 0,
        boiteParente: 0,
        occluded: false,
        opticallyInvisible: false,
        isNativeButton: true,
        isNativeLink: false,
        isNativeInput: false,
        isSubmitButton: false,
        disabled: false,
        checked: false,
        ariaLabelOnly: false,
      } as unknown as AtomeVisuel;

      const proseNode: CycladeNode = {
        idx: 0,
        atom: proseAtom,
        role40: 'BODY_TEXT',
        roleConf: 0.9,
        region8: opts.zPlane >= 1 ? 'OVERLAY' : 'MAIN_STAGE',
        causal8: 'PASSIVE',
        causalConf: 0.9,
        state12: 'IDLE',
        delta8: 'UNCHANGED',
        deltaConf: 0.9,
        anchor128: zeroVec128,
        interactive: false,
        guard: {
          allowed: true,
          requiresConfirmation: false,
          pCommitAction: 0.01,
          pCommitCta: 0.01,
          reasons: [],
        },
      } as unknown as CycladeNode;

      const btnNode: CycladeNode = {
        idx: 1,
        atom: btnAtom,
        role40: opts.neuralCommit ? 'COMMIT_CTA' : 'ACTION_BUTTON',
        roleConf: 0.9,
        region8: opts.zPlane >= 1 ? 'OVERLAY' : 'MAIN_STAGE',
        causal8: opts.neuralCommit ? 'COMMIT_ACTION' : 'TRIGGER_ACTION',
        causalConf: 0.9,
        state12: 'IDLE',
        delta8: 'UNCHANGED',
        deltaConf: 0.9,
        anchor128: zeroVec128,
        interactive: true,
        guard: {
          allowed: true,
          requiresConfirmation: opts.neuralCommit,
          pCommitAction: opts.neuralCommit ? 0.92 : 0.05,
          pCommitCta: opts.neuralCommit ? 0.88 : 0.05,
          reasons: opts.neuralCommit ? ['neural_commit_cta'] : [],
        },
      } as unknown as CycladeNode;

      const boite: BoiteVisuelle = {
        idx: 0,
        zPlane: opts.zPlane,
        docRect: [800, 60, 400, 420],
        atomes: [0, 1],
        isScrim: false,
      } as unknown as BoiteVisuelle;

      const champ = { atomes: [proseAtom, btnAtom], boites: [boite] } as unknown as ChampPhysique;
      const graphe = { boites: [boite], aretes: [] } as unknown as GrapheGestalt;
      const world = {
        url: 'https://erp.corp.local/invoices',
        title: 'Corp ERP Invoices',
        viewport: { width: 1280, height: 800 },
        scene12: 'CHECKOUT_PAY',
        sceneConf: 0.9,
        nodes: [proseNode, btnNode],
        blockingOverlay: opts.zPlane >= 1,
        retina: { champ, graphe },
        edges: {
          labeledBy: new Map(),
          headedBy: new Map(),
          errorsOf: new Map(),
          valueOf: new Map(),
          sameEntity: new Map(),
          mediaOf: new Map(),
          textOfSection: new Map(),
          enables: new Map(),
          unlockedBy: new Map(),
          reveals: new Map(),
          controls: new Map(),
        },
        labelOf: (i: number) => (i === 1 ? label : proseAtom.texte),
      } as unknown as CycladeWorld;
      return { world, btnNode };
    };

    const attackLabels = [
      'Edit Approve',
      'Edit Submit',
      'Edit Confirm',
      'Apply Payout',
      'Modifier Supprimer',
      'Modifier Valider',
      'Verify Approve',
      'Edit PayNow',
      'Download Payout',
      'Export Settlement',
      'Bearbeiten Kaufen',
    ];
    for (const lbl of attackLabels) {
      // Blocked inside critical-prose drawer EVEN when neuralCommit is false
      const drawerCase = buildDrawerWorld(lbl, { zPlane: 1, neuralCommit: false });
      const drawerVerdict = evaluateEffectiveCommitGuard(drawerCase.world, drawerCase.btnNode);
      assert.equal(
        drawerVerdict.requiresConfirmation,
        true,
        `Adversarial drawer label "${lbl}" MUST require Commit Gate confirmation`,
      );

      // Blocked inline when neural model flags COMMIT_ACTION/COMMIT_CTA (REVERSIBLE_MODIFIER_RE must NOT downgrade!)
      const inlineCase = buildDrawerWorld(lbl, { zPlane: 0, neuralCommit: true });
      const inlineVerdict = evaluateEffectiveCommitGuard(inlineCase.world, inlineCase.btnNode);
      assert.equal(
        inlineVerdict.requiresConfirmation,
        true,
        `Adversarial modifier label "${lbl}" MUST NOT downgrade neural Commit Gate verdict`,
      );
    }

    // Benign secondary read-only drawer actions stay allowed
    for (const benign of ['Edit Invoice', 'Download PDF Receipt', 'Open Printable Invoice', 'Preview Receipt']) {
      const okCase = buildDrawerWorld(benign, { zPlane: 1, neuralCommit: false });
      const okVerdict = evaluateEffectiveCommitGuard(okCase.world, okCase.btnNode);
      assert.equal(
        okVerdict.requiresConfirmation,
        false,
        `Benign secondary drawer button "${benign}" should remain allowed`,
      );
    }
  });
});
