/**
 * L'évidence console — et le trou qu'elle avait.
 *
 * `Runtime.consoleAPICalled` ne porte QUE les appels explicites à `console.*`.
 * Une exception non rattrapée arrive par un autre événement,
 * `Runtime.exceptionThrown`, et n'était captée nulle part : le navigateur
 * l'affichait en rouge, le moteur ne la voyait pas.
 *
 * C'est pourtant l'erreur la plus grave qu'une page puisse produire — celle
 * qui interrompt un script au milieu et laisse la page à moitié montée. Une IA
 * qui demande la console d'une page cassée recevait le silence, et un test qui
 * cherche pourquoi un bouton n'a rien fait passait à côté de la réponse.
 *
 * Ces tests branchent un faux `WebContents` sur `CdpSession` et lui envoient
 * les événements CDP à la main : c'est le seul moyen d'exercer le tri des
 * événements sans un vrai navigateur.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CdpSession } from '@cyclade/cdp-core';
import { PassiveNetworkObserver } from '@cyclade/engine/browser';

type Poigne = (event: unknown, method: string, params: unknown, sessionId: string) => void;

/** Un `WebContents` réduit à ce que `attach()` touche, qui garde sous la main
 * la fonction d'écoute pour qu'on puisse lui livrer des événements. */
function faussesEntrailles(sendCommand: (method: string) => Promise<unknown> = async () => ({})):
  { cdp: CdpSession; envoyer: (method: string, params: unknown) => void } {
  let ecoute: Poigne | null = null;
  const wc = {
    debugger: {
      attach: () => {},
      isAttached: () => true,
      detach: () => {},
      sendCommand,
      on: (event: string, fn: Poigne) => {
        if (event === 'message') ecoute = fn;
      },
    },
    focus: () => {},
    sendInputEvent: () => {},
  };
  const cdp = new CdpSession(wc as never);
  cdp.attach();
  return { cdp, envoyer: (method, params) => ecoute?.(null, method, params, '') };
}

test('attach to an already loaded tab without fabricating a navigation', async () => {
  const { cdp, envoyer } = faussesEntrailles(async method => method === 'Page.getFrameTree'
    ? { frameTree: { frame: { id: 'existing' }, childFrames: [{ frame: { id: 'child' } }] } }
    : {});
  await cdp.enableDomains();
  assert.equal(cdp.getMainFrameId(), 'existing');
  assert.equal(cdp.hardNavEpoch, 0);
  envoyer('Page.frameNavigated', { frame: { id: 'child', parentId: 'existing' } });
  assert.equal(cdp.getMainFrameId(), 'existing');
  envoyer('Page.frameNavigated', { frame: { id: 'new' } });
  assert.equal(cdp.getMainFrameId(), 'new');
  assert.equal(cdp.hardNavEpoch, 1);
  cdp.detach();
});

test('navigation during attachment wins over a stale frame tree', async () => {
  const { cdp, envoyer } = faussesEntrailles(async method => {
    if (method !== 'Page.getFrameTree') return {};
    envoyer('Page.frameNavigated', { frame: { id: 'new' } });
    return { frameTree: { frame: { id: 'old' } } };
  });
  await cdp.enableDomains();
  assert.equal(cdp.getMainFrameId(), 'new');
  cdp.detach();
});

test('attachment never treats a child or an unavailable frame as the root', async () => {
  for (const frame of [null, { id: '' }, { id: 'child', parentId: 'parent' }]) {
    const { cdp } = faussesEntrailles(async method => {
      if (method !== 'Page.getFrameTree') return {};
      if (!frame) throw new Error('target changed');
      return { frameTree: { frame } };
    });
    await cdp.enableDomains();
    assert.equal(cdp.getMainFrameId(), null);
    cdp.detach();
  }
});

test('only an acknowledged bodyless fetch can finish on a cancelled stream', async () => {
  const { cdp, envoyer } = faussesEntrailles();
  const network = new PassiveNetworkObserver(cdp);
  const check = async (id: string, status: number | null, type = 'Fetch', extra = {}) => {
    const request = { url: 'https://app.test/check', method: 'POST' };
    envoyer('Network.requestWillBeSent', { requestId: id, type, request });
    const idle = network.waitForAppIdle(500);
    if (status !== null) envoyer('Network.responseReceived', { requestId: id, type, response: { status } });
    if (id === 'body') envoyer('Network.dataReceived', { requestId: id, dataLength: 10 });
    const failures = network.appFailureSeq;
    envoyer('Network.loadingFailed', { requestId: id, type, canceled: true, errorText: 'net::ERR_ABORTED', ...extra });
    assert.ok(await idle, id);
    assert.equal(network.inflightAppCount, 0);
    const entry = cdp.network.at(-1)!;
    assert.equal(entry.done, true);
    assert.equal(entry.error === null, id === 'complete', id);
    assert.equal(network.appFailureSeq - failures, id === 'complete' ? 0 : 1, id);
  };
  await check('complete', 204);
  await check('before', null);
  await check('possible body', 200);
  await check('denied', 422);
  await check('xhr', 204, 'XHR');
  await check('body', 204);
  await check('reset', 204, 'Fetch', { errorText: 'net::ERR_CONNECTION_RESET' });
  await check('blocked', 204, 'Fetch', { blockedReason: 'csp' });
  await check('cors', 204, 'Fetch', { corsErrorStatus: { corsError: 'DisallowedByMode' } });
  await check('transport', 204, 'Fetch', { canceled: false });
});

test('a worker handoff settles only its own script, never a parallel fetch', () => {
  const { cdp, envoyer } = faussesEntrailles();
  const network = new PassiveNetworkObserver(cdp);
  const request = (requestId: string, type: string, url: string) =>
    envoyer('Network.requestWillBeSent', { requestId, type, request: { url, method: 'GET' } });
  const attach = (type: string, targetId: string) =>
    envoyer('Target.attachedToTarget', { sessionId: 'target', targetInfo: { targetId, type } });
  request('a', 'Script', 'https://app.test/worker.js');
  request('b', 'Script', 'https://app.test/worker.js');
  request('c', 'Fetch', 'https://app.test/favicon.ico');
  request('d', 'Other', 'https://app.test/favicon.ico');
  request('e', 'Other', 'https://app.test/data');
  assert.equal(network.inflightCount, 5);
  assert.equal(network.inflightAppCount, 4);
  attach('worker', 'c');
  attach('worker', 'unrelated');
  attach('page', 'a');
  assert.equal(network.inflightAppCount, 4);
  attach('worker', 'a');
  attach('worker', 'a');
  envoyer('Network.loadingFinished', { requestId: 'a' });
  assert.equal(network.inflightAppCount, 3);
  assert.equal(network.inflightCount, 4);
  network.detach();
});

test('une exception NON RATTRAPÉE entre dans l’évidence console', () => {
  const { cdp, envoyer } = faussesEntrailles();
  envoyer('Runtime.exceptionThrown', {
    exceptionDetails: {
      text: 'Uncaught',
      exception: { description: "TypeError: Cannot read properties of null (reading 'panier')\n    at HTMLButtonElement.onclick (app.js:42)" },
      url: 'https://boutique.test/app.js',
      lineNumber: 41,
    },
  });
  assert.equal(cdp.console.length, 1);
  const e = cdp.console[0];
  assert.equal(e.level, 'Error');
  assert.match(e.text, /TypeError: Cannot read properties of null/);
  // L'origine tient sur la même ligne — et `lineNumber` est compté à partir de
  // zéro côté CDP, là où un humain lit « ligne 42 ».
  assert.match(e.text, /https:\/\/boutique\.test\/app\.js:42/);
});

test('la PILE d’appel n’est pas déversée dans le journal', () => {
  // Une pile complète noierait la console : on garde la première ligne, qui
  // porte le message, et l'origine qu'on ajoute suffit à retrouver le reste.
  const { cdp, envoyer } = faussesEntrailles();
  envoyer('Runtime.exceptionThrown', {
    exceptionDetails: { exception: { description: 'Error: boum\n    at a (x.js:1)\n    at b (y.js:2)\n    at c (z.js:3)' } },
  });
  assert.equal(cdp.console[0].text, 'Error: boum');
});

test('une exception SANS description reste lisible', () => {
  // `throw "chaîne"` ne produit pas de `description` : sans repli, on
  // enregistrerait « undefined » — un journal qui ment est pire qu'un vide.
  const { cdp, envoyer } = faussesEntrailles();
  envoyer('Runtime.exceptionThrown', { exceptionDetails: { exception: { value: 'jeton expiré' } } });
  envoyer('Runtime.exceptionThrown', { exceptionDetails: { text: 'Uncaught (in promise)' } });
  envoyer('Runtime.exceptionThrown', {});
  assert.deepEqual(
    cdp.console.map((e) => e.text),
    ['jeton expiré', 'Uncaught (in promise)', 'exception'],
  );
  assert.ok(cdp.console.every((e) => e.level === 'Error'));
});

test('les appels explicites à console.* passent toujours, avec leur niveau', () => {
  // Le chemin d'origine ne doit pas avoir été abîmé en ajoutant l'autre.
  const { cdp, envoyer } = faussesEntrailles();
  envoyer('Runtime.consoleAPICalled', { type: 'warning', args: [{ value: 'stock bas' }] });
  envoyer('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'panier' }, { value: 3 }] });
  assert.deepEqual(
    cdp.console.map((e) => `${e.level} ${e.text}`),
    ['Warn stock bas', 'Log panier 3'],
  );
});
