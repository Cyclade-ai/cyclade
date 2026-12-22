import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { CdpSession, CdpNetworkTap } from '@cyclade/cdp-core';
import { PassiveNetworkObserver } from '../../packages/engine/src/browser/network';

function fixture() {
  let tap!: CdpNetworkTap;
  const network = new PassiveNetworkObserver({
    setNetworkTap(t: CdpNetworkTap) {
      tap = t;
    },
  } as unknown as CdpSession);
  const start = (id: string, url = 'app.invalid/check') =>
    tap.onRequest(id, 'https://' + url, 'POST', undefined, 'Fetch');
  return { tap, network, start };
}

test('telemetry recognition respects host boundaries and preserves application validation', () => {
  const { tap, network, start } = fixture();
  for (const url of ['api.segment.io/v1', 'www.facebook.com/tr/?x', 'cdn.amplitude.com/']) {
    start(url, url);
  }
  assert.equal(network.appRequestSeq, 0);
  for (const url of [
    'app.invalid/?company=amplitude',
    'app.invalid/segment.io',
    'facebook.com/travel',
    'app.invalid/?ref=google-analytics.com',
    'segment.io.example.org/',
    'notsegment.io/',
  ]) {
    start(url, url);
    assert.equal(network.inflightAppCount, 1, url);
    tap.onResponse(url, 422, 'text/plain');
    tap.onFinished(url);
  }
  assert.equal(network.appFailureSeq, 6);
  assert.equal(network.inflightAppCount, 0);
});

test('idle observes the final response, including failures, for all listeners', async () => {
  const { tap, network, start } = fixture();
  assert.ok(await network.waitForAppIdle(100));
  start('one');
  start('two');
  const first = network.waitForAppIdle(1000);
  const second = network.waitForAppIdle(1000);
  tap.onFinished('two');
  assert.equal(await network.waitForAppIdle(5), false);
  tap.onFailed('one');
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(network.appFailureSeq, 1);
  assert.equal(network.appRequestSeq, 2);
});

test('losing evidence on eviction, navigation or detach cancels outstanding waits', async () => {
  for (const mode of ['navigate', 'detach', 'evict']) {
    const { tap, network, start } = fixture();
    start('pending');
    const waiting = network.waitForAppIdle(500);
    if (mode === 'navigate') tap.onNavigation();
    if (mode === 'detach') network.detach();
    if (mode === 'evict') {
      for (let i = 0; i < 200; i++) start(String(i));
      assert.equal(network.appFailureSeq, 1);
      assert.equal(network.inflightAppCount, 200);
      tap.onNavigation();
    }
    assert.equal(await waiting, false, mode);
    assert.equal(await network.waitForAppIdle(50), mode !== 'detach');
  }
});
