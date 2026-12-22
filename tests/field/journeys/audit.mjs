// Offline, independently recheck the transitions in completed journals.
// Usage: node audit.mjs <campaign> [--subset]. No network or browser access.
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { scenarios } from './scenarios.mjs';
import { site, norm } from './policy.mjs';

const root = process.argv[2];
if (!root) throw Error('Provide a campaign folder with field/*.json');
const plans = new Map(scenarios.map((s) => [site(s.url), s]));
assert.equal(plans.size, scenarios.length, 'Duplicate planned host');
const seen = new Set();
const rows = [];
const isHash = (s) => /^[0-9a-f]{20}$/.test(s);
function groupBy(arr, fn) {
  const groups = Object.create(null);
  for (const row of arr) (groups[fn(row)] ??= []).push(row);
  return Object.entries(groups);
}
const counts = (arr, fn) => Object.fromEntries(groupBy(arr, fn).map(([k, a]) => [k, a.length]));
const quantile = (arr, q) => arr.toSorted((a, b) => a - b)[Math.ceil(arr.length * q) - 1] ?? null;
const unique = (arr) => new Set(arr).size;
const grammar = {
  index: 'goto click back click back click back forward reload back',
  mobile: 'goto click viewport back forward back viewport click viewport back forward back viewport',
};
for (const dir of ['pilot', 'field']) {
  const full = join(root, dir);
  if (!existsSync(full)) continue;
  for (const file of readdirSync(full)
    .filter((s) => s.endsWith('.json'))
    .sort()) {
    const d = JSON.parse(readFileSync(join(full, file), 'utf8'));
    const { task, events, comparisons } = d;
    const host = site(task.url);
    assert.equal(file, host + '.json');
    assert.ok(!seen.has(host), 'Duplicate journal ' + host);
    assert.deepEqual(task, plans.get(host), host + ' unexpected mission');
    seen.add(host);
    const kind = task.series === 'index' ? 'index' : 'mobile';
    const home = events[0]?.path;
    const signatures = events.map((e) => [e.path, e.at[0], Math.round(e.at[1] / 10)].join(':'));
    const moves = events.filter(
      (e, i) => e.ok && e.op !== 'settle' && e.changed && signatures[i] !== signatures[i - 1],
    ).length;
    const clicks = events.filter((e) => e.op === 'click');
    const proof = [];
    const requireProof = (v, why) => {
      if (!v) proof.push(why);
    };
    assert.ok(['passed', 'blocked', 'partial'].includes(d.status));
    if (d.status === 'passed') {
      requireProof(d.closed === true && !d.stop, 'closed');
      requireProof(moves >= 12, 'transitions');
      requireProof(
        events.every(
          (e) =>
            e.ok &&
            e.model &&
            e.status === 200 &&
            e.path.startsWith(host + '/') &&
            e.chars > 0 &&
            isHash(e.view) &&
            !e.challenge &&
            !e.overlay &&
            !e.consent,
        ),
        'response',
      );
      const path = events
        .filter((e) => !['scroll', 'find', 'settle'].includes(e.op))
        .map((e) => e.op)
        .join(' ');
      requireProof(path === grammar[kind], 'sequence');
      requireProof(
        events.at(-1)?.path === home && events.every((e) => e.op !== 'back' || e.path === home),
        'return',
      );
      const n = kind === 'index' ? 3 : 2;
      requireProof(comparisons.length === n && clicks.length === n, 'count');
      for (const key of ['path', 'witness', 'facet', 'label']) {
        requireProof(unique(comparisons.map((r) => (key === 'label' ? norm(r[key]) : r[key]))) === n, key);
      }
      requireProof(events[0].at[0] === 1280 && events.at(-1).at[0] === 1280, 'desktop');
      for (const [i, r] of comparisons.entries()) {
        const click = clicks[i];
        const part = events.slice(
          events.indexOf(click),
          clicks[i + 1] ? events.indexOf(clicks[i + 1]) : undefined,
        );
        const first = part.findIndex((e) => e.op === 'back');
        const detail = part.slice(0, first);
        const verify = part.slice(first + 1);
        requireProof(
          r.path !== home &&
            r.title &&
            r.chars >= 14 &&
            isHash(r.witness) &&
            click.arg.label === r.label &&
            click.arg.facet === r.facet &&
            click.arg.handle >= 0 &&
            detail.some((e) => e.path === r.path && e.title === r.title),
          'landing_' + i,
        );
        if (dir !== 'pilot')
          requireProof(
            detail.some((e) => e.path === r.path && e.candidates?.includes(r.witness)),
            'source_' + i,
          );
        if (kind === 'mobile') {
          requireProof(
            detail.some((e) => e.op === 'viewport' && e.path === r.path && e.at[0] === 390) &&
              verify.some((e) => e.op === 'viewport' && e.at[0] === 1280 && e.path === home),
            'resize_' + i,
          );
        }
        if (kind === 'mobile' || i === 2) {
          requireProof(verify[0]?.op === 'forward' && verify[0].path === r.path, 'forward_' + i);
          if (kind === 'index') requireProof(verify[1]?.op === 'reload' && verify[1].path === r.path, 'reload');
          if (dir !== 'pilot')
            requireProof(
              verify.some(
                (e, j) =>
                  e.confirmed === r.witness && e.path === r.path && (kind === 'mobile' ? e.at[0] === 390 : j >= 1),
              ),
              'confirmation_' + i,
            );
        }
      }
    }
    const status = proof.length ? 'inconsistent' : d.status === 'passed' && dir === 'pilot' ? 'pilot' : d.status;
    rows.push({
      host,
      group: task.group,
      mode: task.mode,
      kind,
      status,
      proof,
      stop: d.stop,
      at: d.at,
      start: d.start,
      closed: d.closed,
      elapsedMs: d.elapsedMs,
      entry: events[0]?.status,
      moves,
      clicks: clicks.length,
      changedChoices: clicks.filter((e) => e.arg.modelChangedChoice).length,
      comparisons,
      events: events.map(
        ({ op, arg, path, title, status, ms, at, changed, ok, confirmed, view, candidates, model }) => ({
          op,
          path,
          title,
          status,
          ms,
          at,
          changed,
          ok,
          confirmed,
          view,
          candidates,
          model,
          ...(op === 'click'
            ? { label: arg.label, expected: arg.expected, changedChoice: arg.modelChangedChoice }
            : {}),
        }),
      ),
    });
  }
}
if (!process.argv.includes('--subset')) assert.equal(seen.size, plans.size, 'Incomplete campaign');
assert.ok(rows.length);
const passed = rows.filter((r) => r.status === 'passed');
const events = rows.flatMap((r) => r.events);
const summarize = (arr) => ({
  total: arr.length,
  passed: arr.filter((r) => r.status === 'passed').length,
  ...counts(arr, (r) => r.status),
  steps: arr.reduce((s, r) => s + r.events.length, 0),
  clicks: arr.reduce((s, r) => s + r.clicks, 0),
  changedChoices: arr.reduce((s, r) => s + r.changedChoices, 0),
});
const by = (key) =>
  Object.fromEntries(groupBy(rows, (r) => r[key]).map(([k, a]) => [k, summarize(a)]));
const summary = {
  ...summarize(rows),
  planned: plans.size,
  observed: rows.filter((r) => r.events.length).length,
  entry200: rows.filter((r) => r.entry === 200).length,
  closed: rows.filter((r) => r.closed).length,
  entryOnHost: rows.filter((r) => r.entry === 200 && r.events[0].path.startsWith(r.host + '/')).length,
  destinations: unique(events.filter((e) => e.status === 200).map((e) => e.path)),
  pathsPassed: unique(passed.flatMap((r) => r.events.map((e) => e.path))),
  stepsPassed: passed.reduce((s, r) => s + r.events.length, 0),
  movesPassed: passed.reduce((s, r) => s + r.moves, 0),
  movesRange: passed.length
    ? [Math.min(...passed.map((r) => r.moves)), Math.max(...passed.map((r) => r.moves))]
    : [],
  medianMs: quantile(
    passed.map((r) => r.elapsedMs),
    0.5,
  ),
  p95Ms: quantile(
    passed.map((r) => r.elapsedMs),
    0.95,
  ),
  byGroup: by('group'),
  byMode: by('mode'),
  byKind: by('kind'),
  stops: counts(
    rows.filter((r) => r.stop),
    (r) => r.stop,
  ),
};
const issues = rows.filter((r) => r.proof.length).map((r) => [r.host, r.proof]);
const fields = [
  'host',
  'group',
  'mode',
  'kind',
  'status',
  'entry',
  'stop',
  'at',
  'moves',
  'clicks',
  'changedChoices',
  'elapsedMs',
  'closed',
  'start',
];
const quote = (s) =>
  '"' +
  String(s ?? '')
    .replace(/^[\s=+\-@]/, "'$&")
    .replaceAll('"', '""') +
  '"';
writeFileSync(
  join(root, 'parcours.csv'),
  [fields.join(','), ...rows.map((r) => fields.map((k) => quote(r[k])).join(','))].join('\r\n') + '\r\n',
);
writeFileSync(join(root, 'mesures.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(root, 'traces.json'), JSON.stringify(rows));
console.log(JSON.stringify({ ...summary, byGroup: undefined }, null, 2));
if (issues.length) {
  console.error(issues);
  process.exitCode = 1;
}
