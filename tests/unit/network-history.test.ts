import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { CdpSession, CdpNetworkTap } from '@cyclade/cdp-core';
import { PassiveNetworkObserver } from '../../packages/engine/src/browser/network';

test('compact JSON history preserves filters, ignores late reads after clear and isolates callers', async () => {
  let tap!: CdpNetworkTap;
  let reply = '{"name":"Café ☕"}';
  const network = new PassiveNetworkObserver({
    setNetworkTap(t: CdpNetworkTap) { tap = t; },
    async send() { return {body:reply}; },
  } as unknown as CdpSession);
  async function add(id: string, status = 200) {
    tap.onRequest?.(id, 'https://test.invalid/' + id, 'GET', undefined, 'Fetch');
    tap.onResponse?.(id, status, 'application/json');
    tap.onFinished?.(id);
    await new Promise(resolve => setImmediate(resolve));
  }
  const stale = add('stale');
  network.clear();
  await stale;
  assert.equal(network.allResponses().length,0);
  await add('first', 422);
  await add('second');
  reply = 'invalid';
  await add('ignored');
  const records = network.recentJson(1, {onlyErrors:true});
  assert.deepEqual(records[0].data,{name:'Café ☕'});
  (records[0].data as {name:string}).name = 'mutated';
  assert.deepEqual(network.allResponses()[0].data,{name:'Café ☕'});
  assert.equal(network.allResponses({urlContains:'first'},1,()=>'<masked>').length,0);
  assert.equal(network.recentJson(1)[0].url,'https://test.invalid/second');
  network.detach();
  assert.equal(network.allResponses().length,0);
});
