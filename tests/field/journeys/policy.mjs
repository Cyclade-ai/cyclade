import { createHash } from 'node:crypto';
import { facets } from './scenarios.mjs';

export const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 20);
export const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
export const site = (url) => new URL(url).hostname.replace(/^www\./, '');
export const pathOf = (url) => new URL(url).pathname.replace(/\/+$/, '') || '/';
export const pageId = (url) => site(url) + pathOf(url);
export const textBody = (obs) =>
  obs.view1d.text
    .split('\n')
    .filter((l) => !/^# (?:viewport:|below_fold:|\[|Δ|anti_bot|page_signals)/.test(l))
    .join('\n');
export const clean = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .replace(/[\w.+-]+@[\w.-]+\.\w+/g, '[email]')
    .replace(/\d{8,}/g, '…')
    .trim()
    .slice(0, 100);
const avoid =
  /\b(?:logout|log out|sign|account|cart|checkout|payment|pay|book now|newsletter|download|delete|unsubscribe|subscribe|purchase|buy|accept|agree|consent|cookies?|reject|allow|register|signup|join|donate|giving|apply now|reservation|submit|privacy|legal|settings|login|admission tickets|tickets?|share|export|print|order|vote|shop|sponsor|contact|connect|connexion|acheter|accepter|refuser|inscrire|reserver|telecharger|don|billetterie)\b/;
export function safeDestination(raw, base, label) {
  try {
    const u = new URL(raw, base);
    if (
      !raw ||
      u.origin !== new URL(base).origin ||
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      pageId(u) === pageId(base) ||
      /\.(?!html?$|php$|aspx?$|jsp$)[a-z0-9]{2,6}$/i.test(u.pathname) ||
      avoid.test(norm(decodeURIComponent(u.pathname) + ' ' + label))
    )
      return;
    return u.href;
  } catch {
    return;
  }
}
const dot = (a, b) => (a && b ? a.reduce((s, v, i) => s + v * b[i], 0) : 0);
const split = (s) =>
  norm(s)
    .split(' ')
    .filter(
      (x) =>
        x.length > 2 && !['and', 'the', 'how', 'are', 'les', 'who', 'its', 'our', 'getting', 'case'].includes(x),
    );
const overlap = (label, topic) => {
  const keys = new Set(split(topic));
  return split(label).filter((t) => keys.has(t));
};

export function rankLinks(obs, task, engine, used) {
  const { world: w } = obs;
  const handles = new Set([...textBody(obs).matchAll(/\[@(\d+)\b/g)].map((m) => Number(m[1])));
  const topics = (facets[task.group] || []).map((t, i) => ({ name: t.split(' ')[0], terms: t, priority: i }));
  const codes = new Map();
  function encode(s) {
    if (!codes.has(s)) codes.set(s, engine.encodeText256(s));
    return codes.get(s);
  }
  const choices = [];
  for (const n of w.nodes) {
    const a = n.atom;
    if (
      !handles.has(n.idx) ||
      !a.inViewport ||
      a.occluded ||
      a.opticallyInvisible ||
      !a.isNativeLink ||
      a.disabled ||
      a.frameSessionId ||
      n.guard.requiresConfirmation
    )
      continue;
    const label = clean(w.labelOf(n.idx));
    const url = safeDestination(a.href, w.url, label);
    if (!url || !label || used.urls.has(pageId(url)) || used.labels.has(norm(label))) continue;
    if (task.series === 'index') {
      if (
        !split(label).length ||
        /^(?:logo|menu|previous|next|skip|home|language|english|more|edit|reset|create|run|try|playground|copy|help us|start free|free trial|new|open app|send|personal|demo)\b/.test(
          norm(label),
        )
      )
        continue;
      const base =
        Math.min(1, split(label).length / 4) +
        (n.region8 === 'MAIN_STAGE' ? 0.25 : 0) +
        (pathOf(url).startsWith(pathOf(w.url)) ? 0.35 : 0);
      const semantic = task.mode === 'rank' ? dot(encode(label), encode(task.name + ' ' + task.intent)) : 0;
      const score =
        task.mode === 'rank' ? base * 0.45 + semantic * 2 + 0.3 * n.roleConf + 0.3 * n.readingScore : base;
      choices.push({
        idx: n.idx,
        label,
        url,
        facet: label,
        terms: split(label),
        role: n.role40,
        score,
        semantic,
        base,
      });
    } else
      for (const t of topics) {
        if (used.facets.has(t.name)) continue;
        const terms = overlap(label, t.terms);
        if (!terms.length) continue;
        const base = terms.length / Math.max(1, split(label).length) + 1 / (1 + t.priority);
        const learned = task.mode === 'rank';
        const semantic = learned ? dot(encode(label), encode(t.terms)) : 0;
        const score = learned ? base * 0.4 + semantic * 2 + 0.3 * n.roleConf + 0.3 * n.readingScore : base;
        choices.push({ idx: n.idx, label, url, facet: t.name, terms, role: n.role40, score, semantic, base });
      }
  }
  const primary = choices.toSorted((a, b) => b.base - a.base)[0];
  const uniq = new Map();
  for (const c of choices.toSorted((a, b) => b.score - a.score)) {
    if (!uniq.has(c.url)) uniq.set(c.url, { ...c, pool: choices.length, changed: c.idx !== primary.idx });
  }
  return [...uniq.values()];
}

// A content witness must be visible in the 1D body, outside navigation, on both screens.
export function witnesses(obs, task, engine) {
  const body = norm(textBody(obs));
  const result = [];
  const vec = task.mode === 'rank' ? engine.encodeText256(task.name + ' ' + obs.world.title) : null;
  for (const n of obs.world.nodes) {
    const a = n.atom;
    if (
      !a.inViewport ||
      a.occluded ||
      a.opticallyInvisible ||
      n.interactive ||
      a.isNativeLink ||
      a.frameSessionId ||
      /TOP_BAR|FOOTER|SIDE|RAIL|OVERLAY/.test(n.region8)
    )
      continue;
    const raw = (a.texte || '').replace(/\s+/g, ' ').trim();
    if (
      !raw ||
      raw.length < 15 ||
      raw.includes('@') ||
      /\b(cookie|privacy|consent|subscribe|newsletter|javascript|javascript disabled|access denied)\b/i.test(raw)
    )
      continue;
    const piece = raw.split(' ').slice(0, 7).join(' ').slice(0, 74).trim();
    if (norm(piece).length < 14 || !body.includes(norm(piece))) continue;
    const score =
      (n.role40.includes('HEADING') ? 2 : 0) +
      Math.min(1, piece.length / 45) +
      (vec ? dot(vec, engine.encodeText256(piece)) : 0);
    result.push({ piece, score });
  }
  return result.sort((a, b) => b.score - a.score).slice(0, 6);
}
