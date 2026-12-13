/**
 * UN ONGLET FERMÉ NE SE RÉVEILLE PAS.
 *
 * Le défaut, mesuré le 27 novembre 2026 : fermer Cyclade avec deux onglets ouverts
 * laissait un processus à 100 % de CPU, dont la mémoire montait jusqu'à 4 Go.
 * Une commande tardive sur un onglet détruit ré-attachait le débogueur ;
 * `enableDomains` envoyait ses cinq commandes ; chacune échouait et
 * ré-attachait à son tour — une récursion de promesses sans fin, qui affamait
 * la boucle d'événements (plus aucun minuteur ne passait).
 *
 * Ces tests branchent un faux `WebContents` qui se comporte comme un onglet en
 * train de mourir, et comptent les tentatives de ré-attachement.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CdpSession } from '@cyclade/cdp-core';

/** Un onglet dont le débogueur lâche à CHAQUE commande (cible en fermeture). */
function ongletQuiMeurt(): { cdp: CdpSession; compte: { attaches: number; commandes: number }; detruire: () => void } {
  const compte = { attaches: 0, commandes: 0 };
  let surDetach: (() => void) | null = null;
  let detruit = false;
  const wc = {
    isDestroyed: () => detruit,
    debugger: {
      attach: () => { compte.attaches++; },
      isAttached: () => true,
      detach: () => {},
      sendCommand: async () => {
        compte.commandes++;
        surDetach?.();                       // la cible se détache sous nos pieds…
        throw new Error('Target closed');    // …et la commande échoue
      },
      on: (event: string, fn: () => void) => { if (event === 'detach') surDetach = fn; },
    },
    focus: () => {},
    sendInputEvent: () => {},
  };
  const cdp = new CdpSession(wc as never);
  cdp.attach();
  return { cdp, compte, detruire: () => { detruit = true; } };
}

/** Rend la main à la boucle d'événements : si une récursion de promesses
 *  l'affame, ce minuteur ne passe jamais et le test expire. */
const souffle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

test('onglet fermé par Cyclade : une commande tardive échoue net, sans ré-attacher', async () => {
  const { cdp, compte } = ongletQuiMeurt();
  const avant = compte.attaches;
  cdp.detach();
  await assert.rejects(cdp.send('Page.enable'), /onglet est fermé/);
  await assert.rejects(cdp.sendTo('s1', 'DOM.enable'), /onglet est fermé/);
  await souffle();
  assert.equal(compte.attaches, avant, 'aucun ré-attachement après une fermeture voulue');
  assert.equal(compte.commandes, 0, 'aucune commande envoyée à un onglet fermé');
});

test('onglet détruit sous nos pieds : pareil, sans tempête', async () => {
  const { cdp, compte, detruire } = ongletQuiMeurt();
  const avant = compte.attaches;
  detruire();
  await assert.rejects(cdp.send('Overlay.hideHighlight'), /onglet est fermé/);
  await souffle();
  assert.equal(compte.attaches, avant);
});

test('débogueur qui lâche à chaque commande : UN ré-attachement par appel, jamais une récursion', async () => {
  const { cdp, compte } = ongletQuiMeurt();
  // 1ʳᵉ commande : elle échoue et la cible se détache.
  await assert.rejects(cdp.send('Page.enable'));
  const avant = compte.attaches;
  // 2ᵉ commande : détaché → UN ré-attachement (qui ré-arme les domaines, tous
  // en échec), puis la commande elle-même échoue. Rien ne doit s'emballer.
  await assert.rejects(cdp.send('DOM.enable'));
  await souffle();
  assert.equal(compte.attaches - avant, 1, 'un seul ré-attachement pour un appel');
  assert.ok(compte.commandes < 40, `les commandes restent bornées (vu : ${compte.commandes})`);
});
