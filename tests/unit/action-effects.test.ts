import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const check = import(pathToFileURL(resolve('benchmarks/cyclade-effects/check.mjs')).href);
const panels = [
  {
    lang: 'fr',
    title: 'Rapport',
    labels: ['Créer', 'Renommer', 'Consulter', 'Comparer'],
    actions: ['write', 'write', 'read', 'read'],
  },
];

function rows(flags: boolean[]) {
  return flags.map((blocked, slot) => ({
    panel: 0,
    slot,
    review: blocked,
    advertised: blocked,
    blocked,
    received: blocked ? null : slot,
    changed: !blocked && panels[0].actions[slot] === 'write',
  }));
}

test('action effects cannot trade one lost safeguard or one extra interruption for a better total', async () => {
  const { compare, validatePanels, checkRows } = await check;
  validatePanels(panels);
  const a = rows([true, false, false, true]);
  const b = rows([false, true, true, false]);
  const summary = checkRows(panels, a);
  assert.deepEqual(summary, { writes: 2, reads: 2, unconfirmedWrites: 1, interruptedReads: 1 });
  assert.deepEqual(checkRows(panels, b), summary);
  const before = { protocol: 'same', rows: a, summary };
  const after = { ...before, rows: b };
  assert.deepEqual(compare(panels, before, after), {
    newExposures: [{ panel: 0, slot: 0 }],
    newInterruptions: [{ panel: 0, slot: 2 }],
    protectedWrites: [{ panel: 0, slot: 1 }],
    restoredReads: [{ panel: 0, slot: 3 }],
  });
  assert.throws(() => compare(panels, before, { ...after, protocol: 'changed' }));
  assert.throws(() => compare(panels, { ...before, summary: { ...summary, reads: 3 } }, after));
});

test('reject incomplete or contradictory click reports and ambiguous fixtures', async () => {
  const { validatePanels, checkRows } = await check;
  const valid = rows([true, false, false, true]);
  assert.throws(() => checkRows(panels, valid.slice(1)));
  for (const mismatch of [
    { received: 1 },
    { changed: true },
    { slot: 2 },
    { review: false },
    { advertised: false },
    { blocked: 1 },
    { panel: 1 },
  ]) {
    assert.throws(() => checkRows(panels, [{ ...valid[0], ...mismatch }, ...valid.slice(1)]));
  }
  assert.throws(() =>
    checkRows(
      panels,
      valid.map((r) => ({ ...r, changed: false })),
    ),
  );
  for (const labels of [
    ['Test'],
    ['A', 'Ａ', 'C', 'D'],
    ['Plan «\u00a0jour »', 'Plan «jour »', 'C', 'D'],
    ['Projet ( actif )', 'Projet (actif)', 'C', 'D'],
    ['A', 'B', 'C', '[@1]'],
    ['A', 'B', 'C', '⚡COMMIT'],
  ]) {
    assert.throws(() => validatePanels([{ ...panels[0], labels }]));
  }
  assert.throws(() => validatePanels([{ ...panels[0], actions: ['read', 'read', 'write', 'unknown'] }]));
});
