/**
 * Run with `pnpm exec tsx examples/05-reactive-search.ts`.
 * The search input may be replaced when the suggestion widget loads.
 * Each run uses a fresh context. No automatic retry after a refused action.
 */
import { CycladeBrowser } from '@cyclade/engine';

const articles = [
  ['https://fr.wikivoyage.org/wiki/Accueil', 'Kyoto'],
  ['https://en.wikibooks.org/wiki/Main_Page', 'Python Programming'],
  ['https://rosettacode.org/wiki/Rosetta_Code', 'FizzBuzz'],
] as const;

async function readArticle(start: string, query: string) {
  const browser = await CycladeBrowser.launch({
    threads: 2,
    httpPolicy: ({ url, method }) =>
      url.startsWith('https://') && ['GET', 'HEAD', 'OPTIONS'].includes(method),
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const nav = await page.goto(start);
    if (!nav.ok || nav.botChallenge || nav.url !== start) throw new Error('Check the landing page.');

    async function visibleSearch() {
      const { world } = await page.observe({ incremental: false });
      const matches = world.nodes.filter(({ atom: a }) =>
        a.tag === 'INPUT' && a.inputType === 'search' && a.inViewport &&
        !a.occluded && !a.opticallyInvisible && !a.disabled);
      if (matches.length !== 1) throw new Error('Expected one visible search input.');
      return matches[0];
    }

    const field = await visibleSearch();
    const edit = await page.type(`@${field.idx}`, query, { submit: false, forbidCommit: true });
    if (!edit.ok || edit.blocked) throw new Error('Check the input before continuing.');

    // Discard the old handle. Require the exact query in the focused search
    // field and check the effective destination of implicit submission.
    const current = await visibleSearch();
    const ready = await page.evaluate<boolean>(`(() => {
      const el = document.activeElement;
      if (location.href !== ${JSON.stringify(start)} || !(el instanceof HTMLInputElement) ||
          el.type !== 'search' || el.value !== ${JSON.stringify(query)} ||
          !el.checkVisibility() || el.disabled || el.readOnly || !el.form) return false;
      const form = el.form;
      const button = Array.from(document.querySelectorAll('button,input')).find(
        b => b.form === form && ['submit', 'image'].includes(b.type));
      const method = button?.getAttribute('formmethod') ?? form.method;
      const action = button?.getAttribute('formaction') ?? form.action;
      return method.toLowerCase() === 'get' &&
        new URL(action, document.baseURI).origin === location.origin;
    })()`);
    if (!ready) throw new Error('Search changed. Stop and inspect the page.');

    const submit = await page.press('Enter', { forbidCommit: true });
    if (!submit.ok) throw new Error('Search was not confirmed.');
    const expected = new URL('/wiki/' + encodeURIComponent(query.replaceAll(' ', '_')), start);
    const article = await page.evaluate<{ url: string; title: string }>(
      '({url: location.href, title: document.title})',
    );
    const result = new URL(article.url);
    if (result.origin !== expected.origin || result.pathname !== expected.pathname ||
        !article.title.includes(query)) throw new Error('Article destination not verified.');
    return { article: query, host: result.hostname, replaced: field.atom.backendId !== current.atom.backendId };
  } finally {
    await browser.close();
  }
}

async function main() {
  for (const [url, query] of articles) console.log(await readArticle(url, query));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
