/**
 * Unit Regression Suite — SSRF DNS Resolver Isolation, Cancellation & Concurrency Cap.
 *
 * Verifies:
 *   1. Hung lookups cancel their per-lookup c-ares resolver immediately on deadline timeout
 *      instead of leaking 25-second zombie retries into the local stub resolver.
 *   2. Dual-stack fail-closed invariant: if either A or AAAA times out (ETIMEOUT/ECANCELLED)
 *      OR fails transiently (ESERVFAIL/EAI_AGAIN/EREFUSED), partial single-family records are
 *      NEVER accepted or cached.
 *   3. Definitive negative answers (ENODATA/ENOTFOUND/ENOTIMP) on one family allow the other
 *      family's records with TTL capped at <= 5000ms.
 *   4. Bounded concurrency caps simultaneous distinct-host lookups and never leaks semaphore
 *      slots when queued waiters time out.
 *   5. OS resolver fallback strictly obeys the remaining total deadline, keeps its concurrency
 *      slot until the underlying OS lookup settles on timeout, fails closed on EAI_AGAIN, and
 *      only returns `not_found` for definitive absence (ENOTFOUND/EAI_NONAME).
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  assertSafeNavigationUrlWithDns,
  createDnsConcurrencyLimiter,
  resolveDnsRecordsWithTtlUncached,
  type DnsResolverLike,
} from '../../packages/engine/src/browser/security';
import { SsrfBlockedError } from '../../packages/engine/src/browser/errors';

function makeCodeError(code: string): Error & { code: string } {
  const err = new Error(code) as Error & { code: string };
  err.code = code;
  return err;
}

describe('SSRF DNS resolver isolation, cancellation & bounded concurrency', () => {
  it('1. Cancels the per-lookup resolver immediately on outer timeout without unhandled rejections', async () => {
    let cancelCount = 0;
    let reject4!: (err: Error) => void;
    let reject6!: (err: Error) => void;

    const createResolver = (): DnsResolverLike => ({
      resolve4: () => new Promise((_, rej) => { reject4 = rej; }),
      resolve6: () => new Promise((_, rej) => { reject6 = rej; }),
      cancel: () => {
        cancelCount++;
        reject4?.(makeCodeError('ECANCELLED'));
        reject6?.(makeCodeError('ECANCELLED'));
      },
    });

    const outcome = await resolveDnsRecordsWithTtlUncached('stalled.example.test', undefined, {
      createResolver,
      timeoutMs: 40,
      limiter: createDnsConcurrencyLimiter(4),
    });

    assert.equal(outcome, 'timeout');
    assert.equal(cancelCount, 1, 'Timed-out lookup must invoke resolver.cancel() exactly once');
  });

  it('2. Fails closed when one address family returns a public IP while the other hits ETIMEOUT or inconclusive ESERVFAIL/ENOTIMP/EAI_AGAIN', async () => {
    for (const [code, expected] of [
      ['ETIMEOUT', 'timeout'],
      ['ESERVFAIL', 'transient'],
      ['ENOTIMP', 'transient'],
      ['EAI_AGAIN', 'transient'],
      ['EREFUSED', 'transient'],
    ] as const) {
      const outV6Fail = await resolveDnsRecordsWithTtlUncached(`v6-${code}.example.test`, undefined, {
        createResolver: () => ({
          resolve4: async () => [{ address: '93.184.216.34', ttl: 300 }],
          resolve6: async () => { throw makeCodeError(code); },
          cancel: () => {},
        }),
        timeoutMs: 200,
        limiter: createDnsConcurrencyLimiter(4),
      });
      const outV4Fail = await resolveDnsRecordsWithTtlUncached(`v4-${code}.example.test`, undefined, {
        createResolver: () => ({
          resolve4: async () => { throw makeCodeError(code); },
          resolve6: async () => [{ address: '2606:2800:220:1:248:1893:25c8:1946', ttl: 300 }],
          cancel: () => {},
        }),
        timeoutMs: 200,
        limiter: createDnsConcurrencyLimiter(4),
      });

      assert.equal(outV6Fail, expected, `AAAA ${code} must fail closed as ${expected} even when A resolved public`);
      assert.equal(outV4Fail, expected, `A ${code} must fail closed as ${expected} even when AAAA resolved public`);
    }
  });

  it('3. Accepts IPv4-only hosts when AAAA returns definitive c-ares absence (ENODATA/ENOTFOUND) and caps TTL at 5s', async () => {
    for (const code of ['ENODATA', 'ENOTFOUND']) {
      const outcome = await resolveDnsRecordsWithTtlUncached(`v4only-${code}.example.test`, undefined, {
        createResolver: () => ({
          resolve4: async () => [{ address: '198.202.176.111', ttl: 600 }],
          resolve6: async () => { throw makeCodeError(code); },
          cancel: () => {},
        }),
        timeoutMs: 200,
        limiter: createDnsConcurrencyLimiter(4),
      });

      assert.ok(typeof outcome === 'object', `Expected resolved records for ${code}, got ${String(outcome)}`);
      assert.deepEqual(outcome.records, [{ address: '198.202.176.111' }]);
      assert.equal(outcome.cacheableTtlMs, 5_000);
    }
  });

  it('4. Bounds concurrent distinct-host lookups to the limiter capacity', async () => {
    const limiter = createDnsConcurrencyLimiter(3);
    let inFlight = 0;
    let peak = 0;

    const createResolver = (): DnsResolverLike => ({
      resolve4: async (h) => {
        inFlight++;
        if (inFlight > peak) peak = inFlight;
        await new Promise((r) => setTimeout(r, 12));
        inFlight--;
        return [{ address: `198.51.100.${(h.length % 200) + 1}`, ttl: 30 }];
      },
      resolve6: async () => { throw makeCodeError('ENODATA'); },
      cancel: () => {},
    });

    const hosts = Array.from({ length: 15 }, (_, i) => `cdn-${i}.example.test`);
    const results = await Promise.all(
      hosts.map((h) =>
        resolveDnsRecordsWithTtlUncached(h, undefined, {
          createResolver,
          timeoutMs: 1_000,
          limiter,
        }),
      ),
    );

    assert.ok(peak <= 3, `Expected at most 3 concurrent lookups, observed peak=${peak}`);
    assert.equal(peak, 3, 'Expected limiter to saturate up to its configured concurrency');
    assert.equal(inFlight, 0, 'All semaphore slots must be released after completion');
    for (const r of results) {
      assert.equal(typeof r, 'object');
    }
  });

  it('5. Times out queued waiters cleanly without leaking semaphore slots', async () => {
    const limiter = createDnsConcurrencyLimiter(1);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });

    const first = resolveDnsRecordsWithTtlUncached('holder.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => {
          await firstGate;
          return [{ address: '93.184.216.34', ttl: 10 }];
        },
        resolve6: async () => { throw makeCodeError('ENODATA'); },
        cancel: () => {},
      }),
      timeoutMs: 500,
      limiter,
    });

    const second = await resolveDnsRecordsWithTtlUncached('waiter.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => [{ address: '93.184.216.34', ttl: 10 }],
        resolve6: async () => { throw makeCodeError('ENODATA'); },
        cancel: () => {},
      }),
      timeoutMs: 30,
      limiter,
    });
    assert.equal(second, 'timeout');

    releaseFirst();
    const firstRes = await first;
    assert.equal(typeof firstRes, 'object');

    const third = await resolveDnsRecordsWithTtlUncached('after.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => [{ address: '93.184.216.34', ttl: 10 }],
        resolve6: async () => { throw makeCodeError('ENODATA'); },
        cancel: () => {},
      }),
      timeoutMs: 200,
      limiter,
    });
    assert.equal(typeof third, 'object');
  });

  it('6. OS lookup fallback honors remaining total deadline, holds its slot until settled on timeout, and fails closed on EAI_AGAIN', async () => {
    // 6a. Definitive absence -> OS lookup succeeds with cacheableTtlMs === 0
    const okOutcome = await resolveDnsRecordsWithTtlUncached('corp-hosts-entry', undefined, {
      createResolver: () => ({
        resolve4: async () => { throw makeCodeError('ENOTFOUND'); },
        resolve6: async () => { throw makeCodeError('ENOTFOUND'); },
        cancel: () => {},
      }),
      osLookup: async () => [{ address: '10.10.0.5' }],
      timeoutMs: 200,
      limiter: createDnsConcurrencyLimiter(4),
    });
    assert.ok(typeof okOutcome === 'object');
    assert.deepEqual(okOutcome.records, [{ address: '10.10.0.5' }]);
    assert.equal(okOutcome.cacheableTtlMs, 0);

    // 6b. Transient OS lookup error (EAI_AGAIN) MUST fail closed as 'transient' (not 'not_found')
    const eaiAgain = await resolveDnsRecordsWithTtlUncached('flaky-os.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => { throw makeCodeError('ENOTFOUND'); },
        resolve6: async () => { throw makeCodeError('ENOTFOUND'); },
        cancel: () => {},
      }),
      osLookup: async () => { throw makeCodeError('EAI_AGAIN'); },
      timeoutMs: 200,
      limiter: createDnsConcurrencyLimiter(4),
    });
    assert.equal(eaiAgain, 'transient', 'EAI_AGAIN in OS fallback must fail closed instead of returning not_found');

    // 6c. OS lookup ENOTFOUND is ambiguous per Node docs (can indicate EMFILE / fd exhaustion) -> fail closed
    const osNotFound = await resolveDnsRecordsWithTtlUncached('missing-os.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => { throw makeCodeError('ENOTFOUND'); },
        resolve6: async () => { throw makeCodeError('ENOTFOUND'); },
        cancel: () => {},
      }),
      osLookup: async () => { throw makeCodeError('ENOTFOUND'); },
      timeoutMs: 200,
      limiter: createDnsConcurrencyLimiter(4),
    });
    assert.equal(osNotFound, 'transient', 'Ambiguous OS lookup ENOTFOUND must fail closed as transient');

    // 6c2. Custom dnsLookup rejecting with EAI_AGAIN or ambiguous ENOTFOUND fails closed via assertSafeNavigationUrlWithDns
    for (const code of ['EAI_AGAIN', 'ENOTFOUND']) {
      await assert.rejects(
        () =>
          assertSafeNavigationUrlWithDns(`https://flaky-custom-${code}.example.test/`, 'about:blank', false, {
            dnsLookup: async () => { throw makeCodeError(code); },
          }),
        SsrfBlockedError,
        `Custom dnsLookup rejection (${code}) must throw SsrfBlockedError`,
      );
    }

    // 6d. Strict total deadline: 100ms budget with 60ms DNS + 90ms OS lookup MUST time out within budget
    const t0 = Date.now();
    const deadlineOut = await resolveDnsRecordsWithTtlUncached('slow-fallback.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => {
          await new Promise((r) => setTimeout(r, 60));
          throw makeCodeError('ENOTFOUND');
        },
        resolve6: async () => { throw makeCodeError('ENOTFOUND'); },
        cancel: () => {},
      }),
      osLookup: async () => {
        await new Promise((r) => setTimeout(r, 90));
        return [{ address: '10.10.0.5' }];
      },
      timeoutMs: 100,
      limiter: createDnsConcurrencyLimiter(4),
    });
    const elapsed = Date.now() - t0;
    assert.equal(deadlineOut, 'timeout', 'OS fallback must strictly obey remaining deadline');
    assert.ok(elapsed < 145, `Expected timeout near 100ms budget, took ${elapsed}ms`);

    // 6e. OS fallback uses an isolated concurrency pool: a stalled OS lookup holds its OS slot
    //     without blocking healthy c-ares queries on the primary limiter!
    const oneDnsSlot = createDnsConcurrencyLimiter(1);
    const oneOsSlot = createDnsConcurrencyLimiter(1);
    let pendingOs = 0;
    let peakOs = 0;
    const resolvers: Array<() => void> = [];
    const slowOs = () =>
      new Promise<Array<{ address: string }>>((resolve) => {
        pendingOs++;
        if (pendingOs > peakOs) peakOs = pendingOs;
        resolvers.push(() => {
          pendingOs--;
          resolve([{ address: '10.10.0.5' }]);
        });
      });

    const notFoundResolver = (): DnsResolverLike => ({
      resolve4: async () => { throw makeCodeError('ENOTFOUND'); },
      resolve6: async () => { throw makeCodeError('ENOTFOUND'); },
      cancel: () => {},
    });

    const firstTimeout = await resolveDnsRecordsWithTtlUncached('hang1.example.test', undefined, {
      createResolver: notFoundResolver,
      osLookup: slowOs,
      timeoutMs: 30,
      limiter: oneDnsSlot,
      osLimiter: oneOsSlot,
    });
    assert.equal(firstTimeout, 'timeout');
    assert.equal(pendingOs, 1);

    // Healthy c-ares query MUST still succeed immediately even while the OS fallback slot is stalled
    const healthyDns = await resolveDnsRecordsWithTtlUncached('healthy.example.test', undefined, {
      createResolver: () => ({
        resolve4: async () => [{ address: '93.184.216.34', ttl: 60 }],
        resolve6: async () => { throw makeCodeError('ENODATA'); },
        cancel: () => {},
      }),
      timeoutMs: 100,
      limiter: oneDnsSlot,
      osLimiter: oneOsSlot,
    });
    assert.ok(typeof healthyDns === 'object', 'Stalled OS fallback must never block healthy c-ares queries');

    // Subsequent OS fallbacks while first OS lookup is still pending MUST NOT spawn additional OS lookups
    const secondTimeout = await resolveDnsRecordsWithTtlUncached('hang2.example.test', undefined, {
      createResolver: notFoundResolver,
      osLookup: slowOs,
      timeoutMs: 30,
      limiter: oneDnsSlot,
      osLimiter: oneOsSlot,
    });
    assert.equal(secondTimeout, 'timeout');
    assert.equal(peakOs, 1, `1-slot OS limiter must never exceed 1 pending OS lookup (observed peak=${peakOs})`);

    // Once the first OS lookup settles, the OS slot is released and a new OS fallback succeeds cleanly
    for (const r of resolvers) r();
    await new Promise((r) => setTimeout(r, 10));
    const afterSettle = await resolveDnsRecordsWithTtlUncached('recovered.example.test', undefined, {
      createResolver: notFoundResolver,
      osLookup: async () => [{ address: '10.10.0.5' }],
      timeoutMs: 100,
      limiter: oneDnsSlot,
      osLimiter: oneOsSlot,
    });
    assert.ok(typeof afterSettle === 'object', 'OS slot must be freed once timed-out OS lookup settles');
  });
});
