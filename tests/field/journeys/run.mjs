// Opt-in. Only curated public links in fresh, unauthenticated contexts. No form submissions.
import { CycladeBrowser } from '@cyclade/engine';
import { mkdirSync, existsSync, writeFileSync, renameSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenarios } from './scenarios.mjs';
import { rankLinks, witnesses, clean, hash, site, norm, pageId, textBody } from './policy.mjs';

const [dest, first = '0', last = '12', parallel = '2'] = process.argv.slice(2);
if (!dest || ![first, last, parallel].every((n) => /^\d+$/.test(n)) || +parallel > 3 || +parallel < 1) {
  throw Error('node run.mjs <results-directory> [start] [end-exclusive] [1..3]');
}
mkdirSync(dest, { recursive: true });
class Stop extends Error {}
const ensure = (value, reason) => {
  if (!value) throw new Stop(reason);
};
const seen = new Set();
for (const t of scenarios) {
  const domain = site(t.url);
  if (seen.has(domain)) throw Error('Duplicate host ' + domain);
  seen.add(domain);
}
const pending = scenarios.slice(+first, +last).filter((t) => !existsSync(join(dest, site(t.url) + '.json')));
const started = Date.now();
async function journey(browser, task) {
  const name = site(task.url);
  const target = join(dest, name + '.json');
  const log = { task, start: new Date().toISOString(), status: 'partial', events: [], comparisons: [] };
  const t0 = Date.now();
  const off = browser.on('popup', () => {
    log.popups = (log.popups || 0) + 1;
  });
  let context, page, obs, action, origin, previous;
  const used = { urls: new Set(), labels: new Set(), facets: new Set() };
  function event(data) {
    log.events.push(data);
    appendFileSync(join(dest, name + '.ndjson'), JSON.stringify(data) + '\n');
  }
  async function step(op, arg, fn) {
    ensure(Date.now() - t0 < 120000 && log.events.length < 32, 'journey_limit');
    action = op;
    const before = Date.now();
    obs = await fn();
    const w = obs.world;
    const flags = w.pageSignals || {};
    const status = flags.httpStatus || obs.httpStatus;
    const href = w.url?.startsWith('https:') ? pageId(w.url) : 'invalid';
    const signature = [href, w.viewport.width, Math.round(w.scroll.y / 10)].join(':');
    const changed = previous !== signature;
    previous = signature;
    event({
      op,
      arg,
      path: href,
      title: clean(w.title),
      status,
      ms: Date.now() - before,
      ok: obs.ok !== false,
      at: [w.viewport.width, Math.round(w.scroll.y)],
      model: w.potionLoaded,
      infer: +w.inferMs.toFixed(2),
      view: hash(textBody(obs)),
      chars: obs.view1d.text.length,
      changed,
      challenge: flags.antiBot?.kind,
      overlay: w.blockingOverlay,
      consent: flags.consentWall,
      layer: w.blockingOverlay
        ? {
            scrim: w.hasScrim,
            occluded: w.occludedCount,
            privacy: /cookies?|consent|privacy preferences|confidentialité/i.test(textBody(obs)),
            boxes: w.retina.champ.boites
              .filter((b) => b.zPlane >= 1 && !b.pointerNone && !b.nonBlockingOverlay)
              .slice(0, 5)
              .map((b) => [b.tag, b.roleAttr, ...b.vpRect.map(Math.round)]),
          }
        : undefined,
    });
    ensure(
      !flags.antiBot?.blocked && !obs.botChallenge && !/^# anti_bot: blocked/m.test(obs.view1d.text),
      'challenge',
    );
    ensure(!flags.consentWall && !w.blockingOverlay, 'overlay');
    ensure(!status || status < 400, 'http_' + status);
    ensure(
      !/^(?:404|403|500|access denied|page not found|not found|just a moment|error 404|attention required|are you a robot|verify you are human)\b/i.test(
        w.title,
      ),
      'error_page',
    );
    ensure(
      href !== 'invalid' && site(w.url) === name && (!origin || new URL(w.url).origin === origin),
      'outside_origin',
    );
    ensure(w.potionLoaded && w.nodes.length > 0 && textBody(obs).trim().length > 20, 'empty');
    if (!['find', 'scroll'].includes(op)) ensure(obs.ok !== false, 'action_failed');
    return w;
  }
  const goBack = () => step('back', null, () => page.back());
  const size = (width) =>
    step('viewport', width, () =>
      page.setViewport(width, width < 600 ? 844 : 800, { mobile: width < 600, deviceScaleFactor: 1 }),
    );
  const current = () => pageId(obs.world.url);
  const matches = (piece) => norm(textBody(obs)).includes(norm(piece));
  try {
    context = await browser.newContext();
    page = await context.newPage({ confirmCommit: false, onCommitGate: () => false });
    const home = await step('goto', null, () => page.goto(task.url));
    origin = new URL(home.url).origin;
    const homeId = current();
    used.urls.add(homeId);
    const index = task.series === 'index';
    const compared = new Set();
    for (let i = 0; i < (index ? 3 : 2); i++) {
      action = 'choose';
      let options = rankLinks(obs, task, browser.engine, used);
      for (const dir of ['top', 'down', 'bottom']) {
        if (options.length) break;
        if (dir === 'top' && obs.world.scroll.y < 10) continue;
        if (dir !== 'top' && obs.world.scroll.y + obs.world.viewport.height + 10 > obs.world.scroll.docHeight)
          continue;
        await step('scroll', dir, () => page.scroll(dir));
        ensure(current() === homeId, 'lost_home');
        options = rankLinks(obs, task, browser.engine, used);
      }
      ensure(options.length, 'no_matching_link');
      const c = options[0];
      const choice = {
        label: c.label,
        facet: c.facet,
        expected: pageId(c.url),
        role: c.role,
        alternatives: c.pool,
        semantic: +c.semantic.toFixed(4),
        modelChangedChoice: c.changed,
        handle: c.idx,
      };
      const popups = log.popups;
      let landing = await step('click', choice, () =>
        page.click('@' + c.idx, { forbidCommit: true, strict: true }),
      );
      if (current() === homeId && log.popups === popups)
        landing = await step('settle', null, () => page.wait(750));
      const landed = current();
      ensure(landed !== homeId || log.popups === popups, 'new_tab');
      ensure(landed !== homeId && !used.urls.has(landed), 'no_new_page');
      const canonical = (url) => url.replace(/(?:\/index)?\.html?$/i, '');
      ensure(
        canonical(landed) === canonical(choice.expected) ||
          c.terms.some((term) =>
            norm(landing.title + ' ' + landed)
              .split(' ')
              .includes(term),
          ),
        'unexpected_redirect',
      );
      const title = clean(landing.title);
      ensure(title && landing.nodes.length > 3, 'empty_landing');
      const initial = witnesses(obs, task, browser.engine);
      log.events.at(-1).candidates = initial.map((a) => hash(norm(a.piece)));
      let anchors = initial;
      if (landing.scroll.docHeight > landing.viewport.height + 150) {
        await step('scroll', 'detail', () => page.scroll('down', 530));
        ensure(current() === landed, 'moved_from_detail');
        const detail = witnesses(obs, task, browser.engine);
        log.events.at(-1).candidates = detail.map((a) => hash(norm(a.piece)));
        anchors = [...detail, ...initial].filter((x, j, a) => a.findIndex((y) => y.piece === x.piece) === j);
      }
      anchors = anchors.filter((a) => !compared.has(hash(norm(a.piece))));
      ensure(anchors.length, 'no_content_witness');
      if (index) {
        const witness = hash(norm(anchors[0].piece));
        compared.add(witness);
        log.comparisons.push({
          label: c.label,
          facet: c.facet,
          path: landed,
          title,
          witness,
          chars: anchors[0].piece.length,
        });
        used.urls.add(landed);
        used.labels.add(norm(c.label));
        await goBack();
        ensure(current() === homeId, 'wrong_index_return');
        if (i === 2) {
          // Re-open the last reference in history, then verify the same
          // deep link and paragraph after a fresh load, including its origin.
          await step('forward', null, () => page.forward());
          ensure(current() === landed, 'wrong_forward');
          await step('reload', null, () => page.reload());
          ensure(current() === landed, 'lost_deep_link');
          if (!matches(anchors[0].piece)) await step('find', witness, () => page.find(anchors[0].piece));
          ensure(current() === landed && matches(anchors[0].piece), 'missing_after_reload');
          log.events.at(-1).confirmed = witness;
          await goBack();
          ensure(current() === homeId, 'wrong_final_return');
        }
        continue;
      }
      const mobile = await size(390);
      ensure(current() === landed && mobile.viewport.width === 390, 'mobile_reflow');
      await goBack();
      ensure(current() === homeId, 'wrong_mobile_back');
      await step('forward', null, () => page.forward());
      ensure(current() === landed, 'wrong_mobile_forward');
      let anchor = anchors.find((a) => matches(a.piece));
      for (const a of anchors.slice(0, 2)) {
        if (anchor) break;
        await step('find', hash(a.piece), () => page.find(a.piece));
        ensure(current() === landed, 'lost_detail');
        anchor = anchors.find((a) => matches(a.piece));
      }
      ensure(anchor, 'missing_mobile_witness');
      const witness = hash(norm(anchor.piece));
      compared.add(witness);
      log.events.at(-1).confirmed = witness;
      ensure(!log.comparisons.some((x) => x.witness === witness), 'same_content');
      log.comparisons.push({
        label: c.label,
        facet: c.facet,
        path: landed,
        title,
        witness,
        chars: anchor.piece.length,
      });
      used.urls.add(landed);
      used.labels.add(norm(c.label));
      used.facets.add(c.facet);
      await goBack();
      ensure(current() === homeId, 'wrong_return');
      const desktop = await size(1280);
      ensure(current() === homeId && desktop.viewport.width === 1280, 'desktop_restore');
    }
    ensure(log.events.filter((e) => e.changed && e.ok).length >= 12, 'too_short');
    log.status = 'passed';
  } catch (e) {
    log.stop = e instanceof Stop ? e.message : 'exception';
    log.at = action;
    if (log.stop === 'exception') log.detail = clean(e.message.replace(/https?:\/\/\S+/g, '[url]'));
    if (['challenge', 'overlay', 'http_403', 'http_429', 'outside_origin'].includes(log.stop))
      log.status = 'blocked';
  } finally {
    off();
    try {
      await context?.close();
      log.closed = !!context;
    } catch {
      log.closed = false;
      log.status = 'partial';
      log.stop = 'close';
    }
    log.elapsedMs = Date.now() - t0;
    log.rssMiB = Math.round(process.memoryUsage().rss / 1048576);
    writeFileSync(target + '.tmp', JSON.stringify(log, null, 2));
    renameSync(target + '.tmp', target);
    console.log(
      new Date().toISOString(),
      name,
      log.status,
      log.stop || '',
      log.at || '',
      log.events.length,
      log.elapsedMs,
      log.detail || '',
    );
  }
}
async function worker() {
  while (pending.length) {
    const browser = await CycladeBrowser.launch({ threads: 2, headless: true, onCommitGate: () => false });
    try {
      for (let jobs = 0; pending.length && jobs < 12; jobs++) await journey(browser, pending.shift());
    } finally {
      await browser.close();
    }
  }
}
await Promise.all(Array.from({ length: Math.min(pending.length, +parallel) }, worker));
console.log('Done in', Date.now() - started, 'ms');
