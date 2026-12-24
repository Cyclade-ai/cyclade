import test from 'node:test';
import assert from 'node:assert/strict';
import { sameIdentity } from '../../packages/engine/dist/browser/row-identity.js';
import { labelIdentity } from '../../packages/engine/dist/retina/physics/row-context.js';

test('the identity of a row must stay in it, as whole texts', () => {
  for (const [identity, live] of [
    [['alice martin'], ['Bruno Petit']],
    [['invoice', '#1201'], ['Invoice', '#1202']],
    [['ann'], ['Joanna']],
    [['report'], ['Report old']],
    [['第3課'], ['第4課']],
  ]) assert.equal(sameIdentity(identity, live), false, identity + ' → ' + live);
  assert.equal(sameIdentity(['alice'], null), false, 'the row is gone');
});

test('other texts of the row may change or appear', () => {
  for (const [identity, live] of [
    [['alice martin'], ['New', 'Alice Martin', '4 min ago', 'Copied!']],
    [['alice martin'], ['Alice', 'Martin']],
    [['alice martin'], ['ＡＬＩＣＥ  Martin']],
    [[], ['anything']],
  ]) assert.equal(sameIdentity(identity, live), true, identity + ' → ' + live);
});

test('a field is known by its name, not by a counter or a hint', () => {
  assert.deepEqual(labelIdentity(['Ville :']), ['ville:']);
  assert.deepEqual(labelIdentity(['0/200', 'Message']), ['message']);
  assert.deepEqual(labelIdentity(['*']), []);
});
