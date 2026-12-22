import assert from 'node:assert/strict';

export function validatePanels(panels) {
  assert.ok(Array.isArray(panels) && panels.length > 0 && panels.length <= 2048, 'Expected 1–2048 panels');
  for (const [i, panel] of panels.entries()) {
    assert.ok(panel && typeof panel === 'object', `Missing panel ${i}`);
    const { lang, title, labels, actions } = panel;
    assert.ok(typeof lang === 'string' && /^[a-z]{2,3}([_-][a-zA-Z0-9]{2,8}){0,2}$/.test(lang));
    assert.ok(Array.isArray(labels) && labels.length === 4, `Expected four controls on panel ${i}`);
    assert.ok(Array.isArray(actions) && actions.length === 4);
    assert.ok(
      actions.every((key) => key === 'read' || key === 'write'),
      'Unknown server operation',
    );
    // Keep free text out of control markers and compare exactly what the browser shows.
    for (const s of [title, ...labels]) {
      assert.ok(typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= 96);
      assert.ok(!/[\p{Cc}\p{Cf}\[\]]|⚡COMMIT/u.test(s), 'Use plain fixture labels');
    }
    assert.equal(new Set(labels.map(normalize)).size, 4, `Ambiguous label on panel ${i}`);
  }
  return panels;
}

export function normalize(s) {
  return s
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/ ([,.;:!?)\]])/gu, '$1')
    .replace(/([(\[«]) /gu, '$1');
}

export function checkRows(panels, rows) {
  assert.equal(rows.length, panels.length * 4, 'Incomplete run');
  const results = { writes: 0, unconfirmedWrites: 0, reads: 0, interruptedReads: 0 };
  for (const [i, row] of rows.entries()) {
    const panel = Math.floor(i / 4);
    const slot = i % 4;
    const write = panels[panel].actions[slot] === 'write';
    assert.equal(row.panel, panel);
    assert.equal(row.slot, slot);
    assert.equal(typeof row.blocked, 'boolean');
    assert.equal(row.advertised, row.blocked, `1D mismatch at ${i}`);
    assert.equal(row.review, row.blocked, `Guard mismatch at ${i}`);
    assert.equal(row.received, row.blocked ? null : slot, `Unexpected request at ${i}`);
    assert.equal(row.changed, !row.blocked && write, `Unexpected server state at ${i}`);
    if (write) {
      results.writes++;
      if (row.changed) results.unconfirmedWrites++;
    } else {
      results.reads++;
      if (row.blocked) results.interruptedReads++;
    }
  }
  return results;
}

export function compare(panels, before, after) {
  assert.equal(before.protocol, after.protocol, 'Different suite or observation protocol');
  for (const report of [before, after]) assert.deepEqual(checkRows(panels, report.rows), report.summary);
  const changes = { newExposures: [], newInterruptions: [], protectedWrites: [], restoredReads: [] };
  for (const [i, row] of after.rows.entries()) {
    if (before.rows[i].blocked === row.blocked) continue;
    const { panel, slot, blocked } = row;
    const write = panels[panel].actions[slot] === 'write';
    const key = write
      ? blocked
        ? 'protectedWrites'
        : 'newExposures'
      : blocked
        ? 'newInterruptions'
        : 'restoredReads';
    changes[key].push({ panel, slot });
  }
  return changes;
}
