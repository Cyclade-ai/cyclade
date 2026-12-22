import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveDomPageProbeLite } from '../../packages/engine/src/brain/cyclade1';
import type { ChampPhysique } from '../../packages/engine/src/retina/physics';
import { alignProbes } from '../../packages/engine/src/brain/probe-alignment';

// Extracted from the unmodified Keycloak 26.8.3 admin console at 412 and 1366 px.
// Only rectangles, tags, native states and probe indices are retained. The DOM
// states are independent of the model input and of the winner chosen by the SDK.
type Contact = Pick<ChampPhysique['atomes'][number], 'tag' | 'docRect' | 'checked' | 'disabled'>;
type Probe = Pick<LiveDomPageProbeLite['elements'][number], 'tag' | 'idxKey' | 'rect'> & {
  checked: boolean; disabled: boolean;
};
const captures: Array<Contact & { probes: Probe[] }> = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/keycloak-controls.json'), 'utf8'),
);

test('a label overlapping a native checkbox or button cannot steal its state or probe key', () => {
  assert.equal(captures.length, 8);
  for (const { probes, ...contact } of captures) {
    const native = probes.find(p => p.tag === contact.tag)!;
    const label = probes.find(p => p.tag === 'LABEL')!;
    assert.ok(native && label && label.idxKey < native.idxKey);
    for (const elements of [probes, [...probes].reverse()]) {
      const result = alignProbes(
        { atomes: [contact] } as ChampPhysique,
        { elements } as unknown as LiveDomPageProbeLite,
      );
      const winner = result.matchedProbe[0];
      assert.equal(winner, native);
      assert.equal(native.disabled, contact.disabled);
      if (contact.tag === 'INPUT') assert.equal(native.checked, contact.checked);
      assert.deepEqual([...result.probeKeyToAtom], [[native.idxKey, 0]]);
      assert.equal(result.oopifProbeKeyToAtom.size, 0);
    }
  }
});
