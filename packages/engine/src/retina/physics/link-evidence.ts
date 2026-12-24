import type { DocFullState } from './doc-helpers';

// A manual can list "Delete" among its pages. Accept only a plain link to a
// documentation address: applications also use /articles, /wiki and /issues.
const MANUAL_HOST = /^(?:docs?|developers?|api-?docs)\./;
const MANUAL_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:docs?|documentation|api-?docs?|reference|manual|help|support)\/./;

const inManual = (url: URL) => MANUAL_HOST.test(url.hostname) || MANUAL_PATH.test(url.pathname.toLowerCase() + '/');

export function isManualUrl(href: string, base: string): boolean {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(url.protocol) || url.search || !inManual(url)) return false;
  const segments = url.pathname.toLowerCase().split('/').filter(Boolean);
  // An application can also serve /docs/12/delete or /docs/old-1/delete. A
  // version ("v2", "3.12") is the only number expected above a manual page.
  if (segments.slice(0, -1).some((s) => /\d/.test(s) && !/^(?:v\d+|\d+)(?:\.\d+)+$|^v\d+$/.test(s))) return false;
  // Any application can serve /docs/my-report/delete. A path that ends with one
  // bare word is a command, except on a host that only holds a manual.
  return MANUAL_HOST.test(url.hostname) || /[a-z]{3,}[-_.][a-z]/.test(segments.at(-1) ?? '');
}

/** Two facts about links for the Commit Gate. Neither reaches a view. */
export function populateLinkEvidence(d: DocFullState): void {
  const { doc, strAt, tagOf, parentOf, parseAttrs, raws } = d;
  const base = strAt(doc.baseURL) || strAt(doc.documentURL);
  const hrefOf = (ni: number) => (tagOf(ni) === 'A' ? parseAttrs(ni).href?.trim() : undefined);
  for (const r of raws) {
    const href = hrefOf(r.ni);
    if (href) {
      if (href.length <= 2048 && isManualUrl(href, base)) r.manualLink = true;
      continue;
    }
    for (let ni = parentOf(r.ni), hop = 0; ni >= 0 && hop < 6; hop++, ni = parentOf(ni)) {
      if (tagOf(ni) === 'A') {
        if (hrefOf(ni)) r.inlineInLink = true;
        break;
      }
    }
  }
}
