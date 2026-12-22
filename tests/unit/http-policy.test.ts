import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { CdpMessageListener, CdpTransport } from '@cyclade/cdp-core';
import { installHttpPolicy, type HttpPolicy } from '../../packages/cdp-core/src/http-policy';

function transport(fail?: string) {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  let listener: CdpMessageListener | undefined;
  const cdp = {
    onMessage(fn: CdpMessageListener) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    },
    async sendCommand(method: string, params: Record<string, unknown>) {
      sent.push({ method, params });
      if (method === fail) throw new Error('test failure');
    },
  } as CdpTransport;
  const emit = (method: string, session?: string) =>
    listener?.(
      'Fetch.requestPaused',
      {
        requestId: 'r' + sent.length,
        resourceType: 'XHR',
        redirectedRequestId: 'first',
        request: {
          url: 'https://example.test/lookup',
          method,
          headers: { Authorization: 'secret' },
          postData: 'private',
        },
      },
      session,
    );
  return { cdp, sent, emit };
}

test('HTTP policy rejects missing or unrecognized methods and ignores other CDP sessions', async () => {
  const { cdp, emit, sent } = transport();
  const stats = await installHttpPolicy(cdp, 'safe-methods');
  emit('POST', 'child');
  for (const method of [
    'GET',
    'HEAD',
    'OPTIONS',
    'PUT',
    'PATCH',
    'DELETE',
    'POST',
    'TRACE',
    'OTHER',
    'get',
    '',
  ])
    emit(method);
  assert.equal(sent[0].method, 'Fetch.enable');
  assert.deepEqual(
    sent.slice(1, 4).map((r) => r.method),
    Array(3).fill('Fetch.continueRequest'),
  );
  assert.deepEqual(
    sent.slice(4).map((r) => r.method),
    Array(8).fill('Fetch.failRequest'),
  );
  assert.deepEqual(stats, { checked: 11, blocked: 8, policyErrors: 1, commandErrors: 0 });
  assert.doesNotMatch(JSON.stringify({ stats, sent }), /secret|private|lookup/);
});

test('only a boolean true authorizes a request, even with throwing or asynchronous host handlers', async () => {
  const { cdp, emit, sent } = transport();
  const decisions = [
    () => true,
    () => false,
    () => undefined,
    () => 1,
    () => {
      throw new Error('private');
    },
    async () => true,
    async () => {
      throw new Error('rejected');
    },
  ];
  const requests: unknown[] = [];
  const policy = ((request: unknown) => {
    requests.push(request);
    return decisions.shift()!();
  }) as HttpPolicy;
  const stats = await installHttpPolicy(cdp, policy);
  for (let i = 0; i < 7; i++) emit('POST');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(requests[0], {
    url: 'https://example.test/lookup',
    method: 'POST',
    resourceType: 'XHR',
    redirected: true,
  });
  assert.equal(sent.filter((s) => s.method === 'Fetch.continueRequest').length, 1);
  assert.deepEqual(stats, { checked: 7, blocked: 6, policyErrors: 5, commandErrors: 0 });
});

test('installation failure aborts setup and a canceled denial cannot become a continuation', async () => {
  const a = transport('Fetch.enable');
  await assert.rejects(installHttpPolicy(a.cdp, 'safe-methods'), /could not enable/);
  a.emit('GET');
  assert.equal(a.sent.length, 1);
  const b = transport('Fetch.failRequest');
  const stats = await installHttpPolicy(b.cdp, 'safe-methods');
  b.emit('DELETE');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    b.sent.map((x) => x.method),
    ['Fetch.enable', 'Fetch.failRequest'],
  );
  assert.equal(stats.commandErrors, 1);
});
