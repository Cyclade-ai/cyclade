import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NavigationError } from '../../packages/engine/src/browser/errors';
import { executeNavigateTo } from '../../packages/engine/src/browser/navigation';
import { waitForFirstContentHydration } from '../../packages/engine/src/hands/stabilizer';

describe('waitForFirstContentHydration — client-side JS redirect & reload survival', () => {
  it('1. Retries after execution context destruction during a client-side JS redirect and resolves true when target hydrates', async () => {
    let evalCalls = 0;
    let navEpoch = 1;
    let hardNavEpoch = 1;
    let loading = false;

    const fakeCdp = {
      get navEpoch() { return navEpoch; },
      get hardNavEpoch() { return hardNavEpoch; },
      lastUrl: 'https://example.test/landing',
      transport: {
        isLoadingMainFrame: () => loading,
      },
      send: async (method: string, params: { expression?: string }) => {
        if (method !== 'Runtime.evaluate') return {};
        evalCalls++;
        if (evalCalls === 1) {
          // Simulate a blank JS cookie-setter stub executing window.location.reload() mid-wait
          navEpoch = 2;
          hardNavEpoch = 2;
          loading = true;
          throw new Error('Execution context was destroyed.');
        }
        if (params.expression?.includes('domContentLoadedEventEnd')) {
          // documentReadiness check after redirect completes
          loading = false;
          return {
            result: {
              value: {
                content: true,
                dynamic: true,
                age: 20,
                href: 'https://example.test/landing',
                populated: true,
                stable: true,
                table: false,
              },
            },
          };
        }
        // Second hydration attempt on the real redirected document succeeds
        return { result: { value: true } };
      },
    };

    const hydrated = await waitForFirstContentHydration(fakeCdp as never, { maxMs: 1200 });
    assert.equal(hydrated, true);
    assert.ok(evalCalls >= 3, `Expected retry across redirect (saw ${evalCalls} evaluate calls)`);
  });

  it('2. Stops immediately on attempt 1 and returns false when a static empty page times out without redirecting', async () => {
    let evalCalls = 0;
    const fakeCdp = {
      navEpoch: 1,
      hardNavEpoch: 1,
      lastUrl: 'https://example.test/empty',
      transport: {
        isLoadingMainFrame: () => false,
      },
      send: async (method: string) => {
        if (method === 'Runtime.evaluate') evalCalls++;
        return { result: { value: false } };
      },
    };

    const hydrated = await waitForFirstContentHydration(fakeCdp as never, { maxMs: 450 });
    assert.equal(hydrated, false);
    assert.equal(evalCalls, 1, 'Static empty shell without redirect must not burn extra retry attempts');
  });

  it('3. Returns true when a redirect is still in flight at the deadline so navigation.ts re-settles and re-checks SSRF', async () => {
    let navEpoch = 1;
    let hardNavEpoch = 1;
    const fakeCdp = {
      get navEpoch() { return navEpoch; },
      get hardNavEpoch() { return hardNavEpoch; },
      lastUrl: 'https://example.test/bounce',
      transport: {
        isLoadingMainFrame: () => true,
      },
      send: async () => {
        await new Promise((r) => setTimeout(r, 360));
        navEpoch = 2;
        hardNavEpoch = 2;
        throw new Error('Execution context was destroyed.');
      },
    };

    const hydrated = await waitForFirstContentHydration(fakeCdp as never, { maxMs: 420 });
    assert.equal(hydrated, true);
  });

  it('4. Survives a 3-hop JS redirect chain within budget and probes the 4th final document until it hydrates', async () => {
    let navEpoch = 1;
    let hardNavEpoch = 1;
    let hydrationProbes = 0;

    const fakeCdp = {
      get navEpoch() { return navEpoch; },
      get hardNavEpoch() { return hardNavEpoch; },
      lastUrl: 'https://example.test/hop-final',
      transport: {
        isLoadingMainFrame: () => false,
      },
      send: async (method: string, params: { expression?: string }) => {
        if (method !== 'Runtime.evaluate') return {};
        if (params.expression?.includes('domContentLoadedEventEnd')) {
          return {
            result: {
              value: {
                content: false,
                dynamic: true,
                age: 10,
                href: 'https://example.test/hop-final',
                populated: false,
                stable: true,
                table: false,
              },
            },
          };
        }
        hydrationProbes++;
        if (hydrationProbes <= 3) {
          navEpoch++;
          hardNavEpoch++;
          throw new Error('Execution context was destroyed.');
        }
        // 4th probe hits the final landed document and hydrates!
        return { result: { value: true } };
      },
    };

    const hydrated = await waitForFirstContentHydration(fakeCdp as never, { maxMs: 2000 });
    assert.equal(hydrated, true);
    assert.equal(hydrationProbes, 4, 'Must probe the final document after 3 redirect hops instead of stopping at 3');
  });

  it('5. Respects tight deadline budget strictly (does not add +600ms tail beyond maxMs)', async () => {
    const t0 = Date.now();
    const fakeCdp = {
      navEpoch: 1,
      hardNavEpoch: 1,
      lastUrl: 'https://example.test/busy',
      transport: { isLoadingMainFrame: () => false },
      send: async () => {
        await new Promise((r) => setTimeout(r, 180));
        return { result: { value: true } };
      },
    };
    const hydrated = await waitForFirstContentHydration(fakeCdp as never, {
      maxMs: 250,
      getInflightRequests: () => 2,
    });
    const elapsed = Date.now() - t0;
    assert.equal(hydrated, true);
    assert.ok(elapsed < 450, `Expected strict adherence to maxMs=250, elapsed=${elapsed}ms`);
  });

  it('6. Strictly enforces maxMs even when a CDP call stalls or a post-redirect readiness probe is slow', async () => {
    let navEpoch = 1;
    let hardNavEpoch = 1;
    let calls = 0;
    const t0 = Date.now();
    const fakeCdp = {
      get navEpoch() { return navEpoch; },
      get hardNavEpoch() { return hardNavEpoch; },
      lastUrl: 'https://example.test/stalled',
      transport: { isLoadingMainFrame: () => false },
      send: async () => {
        calls++;
        if (calls === 1) {
          await new Promise((r) => setTimeout(r, 90));
          navEpoch = 2;
          hardNavEpoch = 2;
          throw new Error('Execution context was destroyed.');
        }
        // Simulate a stalled readiness probe that never resolves in time
        await new Promise((r) => setTimeout(r, 2000));
        return { result: { value: null } };
      },
    };
    const hydrated = await waitForFirstContentHydration(fakeCdp as never, { maxMs: 260 });
    const elapsed = Date.now() - t0;
    assert.equal(hydrated, true);
    assert.ok(elapsed < 340, `Expected strict deadline cap near 260ms, got ${elapsed}ms`);
  });

  const makeNavHost = (opts: {
    secondUrlCheckDelayMs?: number;
    secondObserveDelayMs?: number;
  }) => {
    let navEpoch = 1;
    let hardNavEpoch = 1;
    let urlChecks = 0;
    let observes = 0;
    let hydrationStarted = false;
    const emptyObs = {
      world: {
        url: 'http://127.0.0.1:4321/stub',
        nodes: [],
        viewport: { width: 1280, height: 800 },
        blockingOverlay: false,
        pageSignals: {},
      },
      view1d: { text: '' },
    };
    return {
      opts: { allowLocalhost: true, captureCrops: false },
      navGuardOpts: {},
      lastWorld: { url: 'http://127.0.0.1:4321/prev' },
      lastView: { text: '' },
      lastBlockedSsrf: null,
      guardOriginUrl: '',
      lastFocusedBackendId: 0,
      lastInteractedPoint: null,
      taintedBackendIds: new Set<number>(),
      pendingAction: null,
      engine: {},
      network: { clear: () => {}, inflightAppCount: 0, appRequestSeq: 0 },
      cdp: {
        lastMainDocStatus: 200,
        lastMainDocError: null,
        get navEpoch() { return navEpoch; },
        get hardNavEpoch() { return hardNavEpoch; },
        lastUrl: 'http://127.0.0.1:4321/stub',
        downloads: [],
        downloadSeq: 0,
        oopifSessions: () => [],
        transport: { isLoadingMainFrame: () => false },
        send: async (method: string, params?: { expression?: string }) => {
          if (method === 'Page.navigate') return {};
          if (method === 'Runtime.evaluate') {
            if (params?.expression?.includes('domContentLoadedEventEnd')) {
              return {
                result: {
                  value: {
                    content: false,
                    dynamic: false,
                    age: 100,
                    href: 'http://127.0.0.1:4321/stub',
                    populated: false,
                    stable: true,
                    table: false,
                  },
                },
              };
            }
            if (params?.expression?.includes('MutationObserver') && !hydrationStarted) {
              hydrationStarted = true;
              await new Promise((r) => setTimeout(r, 200));
              navEpoch = 2;
              hardNavEpoch = 2;
              return { result: { value: true } };
            }
            return { result: { value: true } };
          }
          return {};
        },
      },
      getUrlChecks: () => urlChecks,
      getObserves: () => observes,
      guardPolicy: async () => {},
      ensureNavigationGuardReady: async () => {},
      consumeBlockedSsrf: async () => {},
      enforceLandedUrlSafe: async () => {
        urlChecks++;
        if (urlChecks >= 2 && opts.secondUrlCheckDelayMs) {
          await new Promise((r) => setTimeout(r, opts.secondUrlCheckDelayMs));
        }
        return 'http://127.0.0.1:4321/stub';
      },
      observe: async () => {
        observes++;
        if (observes >= 2 && opts.secondObserveDelayMs) {
          await new Promise((r) => setTimeout(r, opts.secondObserveDelayMs));
        }
        return emptyObs;
      },
      observeWithPaint: async () => emptyObs,
      sleepAbortable: async () => {},
      notifyDone: () => {},
    };
  };

  it('7. executeNavigateTo fails closed within navTimeout when post-redirect enforceLandedUrlSafe stalls', async () => {
    const t0 = Date.now();
    const host = makeNavHost({ secondUrlCheckDelayMs: 2_000 });
    await assert.rejects(
      () => executeNavigateTo(host as never, 'http://127.0.0.1:4321/stub', { timeoutMs: 1_800 }),
      (err: unknown) => err instanceof NavigationError && /post-redirect URL verification/.test(err.message),
    );
    const elapsed = Date.now() - t0;
    assert.equal(host.getUrlChecks(), 2, 'Expected second post-redirect enforceLandedUrlSafe call');
    assert.ok(elapsed < 2_050, `Expected goto to fail closed within ~1800ms navTimeout, got ${elapsed}ms`);
  });

  it('8. executeNavigateTo fails closed within navTimeout when post-hydration observe() stalls', async () => {
    const t0 = Date.now();
    const host = makeNavHost({ secondObserveDelayMs: 2_000 });
    await assert.rejects(
      () => executeNavigateTo(host as never, 'http://127.0.0.1:4321/stub', { timeoutMs: 1_800 }),
      (err: unknown) => err instanceof NavigationError && /post-hydration observe/.test(err.message),
    );
    const elapsed = Date.now() - t0;
    assert.equal(host.getObserves(), 2, 'Expected second post-hydration observe() call');
    assert.ok(elapsed < 2_050, `Expected goto to fail closed within ~1800ms navTimeout, got ${elapsed}ms`);
  });
});
