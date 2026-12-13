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

type Poigne = (event: unknown, method: string, params: unknown, sessionId: string) => void;

/** Un `WebContents` réduit à ce que `attach()` touche, qui garde sous la main
 * la fonction d'écoute pour qu'on puisse lui livrer des événements. */
function faussesEntrailles(): { cdp: CdpSession; envoyer: (method: string, params: unknown) => void } {
  let ecoute: Poigne | null = null;
  const wc = {
    debugger: {
      attach: () => {},
      isAttached: () => true,
      detach: () => {},
      sendCommand: async () => ({}),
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
