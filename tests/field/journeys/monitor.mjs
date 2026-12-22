// Four real, cross-site content checks. One disposable browser session per subject.
// References are inert. Only open a preset scenario, then follow a current, exact native link.
import { CycladeBrowser } from '@cyclade/engine';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenarios } from './scenarios.mjs';
import { clean, hash, pageId, site, norm, safeDestination, textBody, witnesses } from './policy.mjs';

const dest = process.argv[2];
if (!dest) throw Error('Provide an output folder');
mkdirSync(dest, { recursive: true });
const groups = JSON.parse(readFileSync(new URL('./monitor-targets.json', import.meta.url), 'utf8'));
const only = new Set(process.argv.slice(3));
const jobs = Object.entries(groups)
  .map(([name, sites]) => [name, sites.filter((t) => !only.size || only.has(site(t.url)))])
  .filter(([, sites]) => sites.length);
if (only.size && jobs.flatMap(([, sites]) => sites).length !== only.size) throw Error('Unknown monitor host');
const browser = await CycladeBrowser.launch({ threads: 1, onCommitGate: () => false });
const report = [];
const requireCheck = (value, reason) => {
  if (!value) throw Error(reason);
};
try {
  for (const [name, targets] of jobs) {
    const context = await browser.newContext();
    const batch = { name, sites: [], calls: 0, verified: 0, closed: false };
    report.push(batch);
    try {
      let page = await context.newPage({ confirmCommit: false, onCommitGate: () => false });
      for (const { url, home, checks } of targets) {
        const t = scenarios.find((s) => s.url === url);
        const host = site(url);
        const record = { host, steps: [], links: [], verified: 0 };
        batch.sites.push(record);
        const step = async (op, fn, path) => {
          const start = Date.now();
          batch.calls++;
          const obs = await fn();
          const w = obs.world;
          const s = w.pageSignals;
          const actual = w.url?.startsWith('https:') ? pageId(w.url) : 'invalid';
          const code = s?.httpStatus || obs.httpStatus;
          record.steps.push({
            op,
            path: actual,
            ms: Date.now() - start,
            ok: obs.ok !== false,
            code,
            view: hash(textBody(obs)),
          });
          requireCheck(!s?.antiBot?.blocked && !obs.botChallenge, 'challenge');
          requireCheck(!s?.consentWall && !w.blockingOverlay, 'overlay');
          requireCheck(code === 200 && obs.ok !== false && w.potionLoaded, 'response');
          requireCheck(site(w.url) === host && actual === path, 'destination');
          return obs;
        };
        try {
          requireCheck(t && checks.length === 2, 'plan');
          let index = await step('goto', () => page.goto(t.url), home);
          for (const check of checks) {
            const w = index.world;
            const visible = new Set([...textBody(index).matchAll(/\[@(\d+)\b/g)].map((m) => Number(m[1])));
            const hits = w.nodes.filter(({ idx, atom: a, guard }) => {
              if (
                !visible.has(idx) ||
                !a.inViewport ||
                a.occluded ||
                a.opticallyInvisible ||
                !a.isNativeLink ||
                a.disabled ||
                a.frameSessionId ||
                guard.requiresConfirmation
              )
                return false;
              const label = clean(w.labelOf(idx));
              const href = safeDestination(a.href, w.url, label);
              return href && pageId(href) === check.expected && label === check.label;
            });
            // A navigation bar and a card can point to the same resource. Only
            // coalesce native links with identical resolved URLs, down to the
            // trailing slash. This rule must never apply to form controls.
            const urls = new Set(hits.map((n) => new URL(n.atom.href, w.url).href));
            const roles = hits.filter((n) => n.role40 === check.role);
            record.links.push({
              label: check.label,
              candidates: hits.length,
              urls: urls.size,
              roleMatches: roles.length,
            });
            requireCheck(hits.length > 0, 'link_missing');
            requireCheck(urls.size === 1, 'distinct_urls');
            const target = roles.length === 1 ? roles[0] : hits[0];
            const detail = await step(
              'click',
              () => page.click('@' + target.idx, { forbidCommit: true, strict: true }),
              check.path,
            );
            requireCheck(new URL(detail.world.url).origin === new URL(w.url).origin, 'external_origin');
            requireCheck(clean(detail.world.title) === check.title, 'title_changed');
            const samples = (obs) => witnesses(obs, t, browser.engine).map((x) => hash(norm(x.piece)));
            const proof = samples(detail);
            if (detail.world.scroll.docHeight > detail.world.viewport.height + 150) {
              const scrolled = await step('scroll', () => page.scroll('down', 530), check.path);
              proof.push(...samples(scrolled));
            }
            requireCheck(proof.includes(check.witness), 'excerpt_changed');
            record.steps.at(-1).confirmed = check.witness;
            index = await step('back', () => page.back(), home);
            record.verified++;
            batch.verified++;
          }
        } catch (e) {
          record.stop = /^[a-z_]+$/.test(e.message) ? e.message : 'exception';
          process.exitCode = 1;
          // A stopped site is never retried. Discard its tab before continuing.
          await page.close();
          page = await context.newPage({ confirmCommit: false, onCommitGate: () => false });
        }
        console.log(host, record.verified, record.stop || 'ok');
        writeFileSync(join(dest, 'monitor-results.json'), JSON.stringify(report, null, 2));
      }
    } finally {
      await context.close();
      batch.closed = true;
    }
    writeFileSync(join(dest, 'monitor-results.json'), JSON.stringify(report, null, 2));
  }
} finally {
  await browser.close();
}
