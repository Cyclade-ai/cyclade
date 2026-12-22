import type { CycladeWorld } from '../brain/world';
import { pageNavigation } from '../retina/control-identity';

/** Structural metadata comes from Lens, never from parsing page-authored text. */
export interface ViewLine {
  text: string;
  ids: number[];
  words?: string[];
  table?: { prefix: string };
  /** Alternative separator for a compact navigation bar. */
  join?: string;
}

export interface ViewSection {
  title: string;
  area: 'overlay' | 'main' | 'bar' | 'rail' | 'footer';
  lines: ViewLine[];
}

/** Only indices in the current audited observation can affect the ranking. */
export interface ActionContext {
  target?: number;
  proof?: number;
}

interface Candidate {
  section: ViewSection;
  line: ViewLine;
  order: number;
  score: number;
  context?: ViewLine;
  match?: number;
  lead?: boolean;
}

function normalize(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Score once per distinct query term. Repetition in page content earns no extra weight. */
function relevance(candidates: Candidate[], query: string): number[] {
  const phrase = normalize(query);
  if (!phrase) return [];
  const literal = query.normalize('NFKC').toLowerCase();
  const terms = [...new Set(phrase.split(' '))];
  // A column name or caption can disambiguate otherwise identical rows.
  const headings = new Map<ViewLine['table'], string>();
  const text = candidates.map(({ line }) => {
    if (line.table && !headings.has(line.table)) headings.set(line.table, normalize(line.table.prefix));
    return ' ' + (headings.get(line.table) || '') + ' ' + normalize(
      line.text.replace(/@\d+\b/g, ' ').replace(/https?:\/\/\S+/gi, ' '),
    ) + ' ';
  });
  const weights = terms.map(term => {
    const pattern = ' ' + term + ' ';
    const hits = text.reduce((n, s) => n + Number(s.includes(pattern)), 0);
    return Math.log1p((text.length + 1) / (hits + 1));
  });
  const total = weights.reduce((sum, n) => sum + n, 0);
  return text.map((s, i) => {
    // Preserve punctuation-sensitive identifiers such as Array() and C++.
    if (s.includes(' ' + phrase + ' ')) {
      return candidates[i].line.text.normalize('NFKC').toLowerCase().includes(literal) ? 1 : 0.92;
    }
    let mass = 0;
    for (let i = 0; i < terms.length; i++) {
      if (s.includes(' ' + terms[i] + ' ')) mass += weights[i];
    }
    // Permit a fragment in languages whose words need not be space-delimited.
    if (!mass && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(phrase) &&
        s.includes(phrase)) return 0.85;
    return 0.9 * mass / total;
  });
}

function rank(world: CycladeWorld, sections: ViewSection[], query: string, action?: ActionContext): Candidate[] {
  const changes = new Set(world.controlChanges?.map(c => c.nodeIdx));
  const remounts = new Set(world.remountedControlChanges?.map(c => c.nodeIdx));
  const article = world.scene12 === 'ARTICLE_DOC';
  const candidates: Candidate[] = [];
  const byNode = new Map<number, Candidate>();
  for (const section of sections) {
    // Keep filters and grouped actions reachable when repeated selectable
    // rows would otherwise exhaust the view. Never split or relabel a row.
    const selectable = new Set<ViewLine['table']>();
    const hasSelection = !query && section.area === 'main' && section.lines.some(line => {
      if (!line.table || !line.ids.some(id => {
        const a = world.nodes[id].atom;
        return a.isNativeCheckRadio && a.inputType === 'checkbox' && !a.disabled;
      })) return false;
      if (selectable.has(line.table)) return true;
      selectable.add(line.table);
      return false;
    });
    let heading: ViewLine | undefined;
    let leadFound = false;
    for (const line of section.lines) {
      let priority = 0;
      let salience = 0;
      let actions = 0;
      let buttons = 0;
      const candidate: Candidate = { section, line, order: candidates.length, score: 0, context: heading };
      for (const id of line.ids) {
        const node = world.nodes[id];
        const a = node.atom;
        byNode.set(id, candidate);
        if (changes.has(id)) priority = Math.max(priority, node.validationIssue ? 920 : 800);
        if (node.validationIssue || a.roleAttr === 'alert') priority = Math.max(priority, 670);
        if (remounts.has(id)) priority = Math.max(priority, 520);
        if (action) {
          // Give the outcome and the edited field their own place even when
          // the next subject occurs repeatedly elsewhere in a dense view.
          if (id === action.proof) priority = Math.max(priority, 3000);
          if (id === action.target) priority = Math.max(priority, 2400);
          if (node.validationIssue || a.roleAttr === 'alert') priority = Math.max(priority, changes.has(id) ? 2100 : 1700);
          if (a.roleAttr === 'status') priority = Math.max(priority, 1500);
        }
        if (node.interactive) actions++;
        if (hasSelection && !line.table && a.inViewport && !a.occluded && !a.opticallyInvisible) {
          if (a.isNativeButton) buttons++;
          if (buttons >= 2 || (a.isNativeCheckRadio && a.inputType === 'radio')) {
            priority = Math.max(priority, 52);
          }
        }
        if (a.checked || a.selected || a.expanded) priority = Math.max(priority, article ? 12 : 55);
        // Keep a useful introduction when compacting documentation. Dense
        // navigation should not displace the article the user came to read.
        if (article && section.area === 'main' && !leadFound && !line.table &&
            node.role40 === 'PROSE_BLOCK' && a.tag === 'P' && !node.interactive && a.texte.length >= 70) {
          priority = Math.max(priority, 150);
          leadFound = true;
          candidate.lead = true;
        }
        if (node.role40 === 'SEARCH_INPUT' || a.inputType === 'search') priority = Math.max(priority, 75);
        if (node.interactive && node.state12.focused >= 0.8) priority = Math.max(priority, 200);
        if (node.role40 === 'OBSTACLE_EXIT' && section.area === 'overlay') priority = Math.max(priority, 580);
        if (a.tag === 'H1' || (section.area === 'main' && node.role40 === 'HEADING_MAIN')) {
          priority = Math.max(priority, 170);
        }
        if (!line.table && /^H[1-4]$/.test(a.tag)) heading = line;
        if (!line.table && Number.isFinite(node.readingScore)) {
          salience = Math.max(salience, Math.min(16, node.readingScore));
        }
      }
      const area = section.area === 'overlay' ? (world.blockingOverlay ? 4000 : 140)
        : section.area === 'main' ? 45 : section.area === 'bar' ? 15 : 0;
      // Prefer useful controls per character when no stronger signal applies.
      // Keep equivalent table rows in reading order regardless of label length.
      const density = line.table
        ? Math.min(42, 12 * actions)
        : Math.min(42, 900 * actions / (line.text.length + 12));
      const solo = line.ids.length === 1 ? world.nodes[line.ids[0]] : undefined;
      const footnote = article && solo?.atom.isNativeLink && solo.atom.texte.trim().length <= 2;
      candidate.score = area + priority + (line.table ? 8 : salience) + (footnote ? 0 : density);
      candidates.push(candidate);
    }
  }

  const scores = relevance(candidates, query);
  const wanted = action && normalize(query);
  const related = new Set<ViewLine>();
  for (const c of candidates) {
    const match = scores[c.order] ?? 0;
    c.match = match;
    if (match) {
      const exactControl = wanted && match >= 0.92 && c.line.ids.some(id =>
        world.nodes[id].interactive && normalize(world.labelOf(id)) === wanted);
      c.score += exactControl ? 2300 : 1300 * match * match;
    }
    if (match < 0.7 && !c.line.ids.some(id => changes.has(id))) continue;
    if (c.context && c.line.ids.length && c.context.ids.length) {
      const a = world.nodes[c.line.ids[0]].atom;
      const b = world.nodes[c.context.ids[0]].atom;
      if (a.frameId === b.frameId && a.frameSessionId === b.frameSessionId &&
          a.zPlane === b.zPlane && a.fixedRootId === b.fixedRootId) related.add(c.context);
    }
    // Expand only to already-rendered neighbours in the same section and
    // browsing context. Never pull a hidden atom into an otherwise safe view.
    for (const id of c.line.ids) {
      const a = world.nodes[id].atom;
      for (const edges of [world.edges.headedBy, world.edges.textOfSection, world.edges.labeledBy, world.edges.valueOf]) {
        for (const other of edges.get(id) ?? []) {
          const peer = byNode.get(other);
          if (!peer || peer === c || peer.section !== c.section || peer.line.table) continue;
          const b = world.nodes[other].atom;
          if (a.frameId === b.frameId && a.frameSessionId === b.frameSessionId &&
              a.zPlane === b.zPlane && a.fixedRootId === b.fixedRootId) related.add(peer.line);
        }
      }
    }
  }
  for (const c of candidates) if (related.has(c.line)) c.score += 100;
  return candidates.sort((a, b) => b.score - a.score || a.order - b.order);
}

/** Adjacent whole words, with any embedded link and its commit warning kept indivisible. */
function excerpt(words: string[], query: string, limit: number): string | undefined {
  if (limit < 100) return undefined;
  const phrase = normalize(query);
  let start = 0, end = 0;
  if (phrase) {
    const terms = new Set(phrase.split(' '));
    let best = 0;
    const offsets: number[] = [];
    let text = ' ';
    for (let i = 0; i < words.length; i++) {
      const part = normalize(words[i].replace(/@\d+\b/g, ' '));
      offsets.push(text.length);
      if (!part) continue;
      text += part + ' ';
      const hits = part.split(' ').filter(term => terms.has(term)).length;
      if (hits > best) { best = hits; start = end = i; }
    }
    const pos = text.indexOf(' ' + phrase + ' ');
    if (pos >= 0) {
      // Keep the entire match, even when the first term also occurs earlier.
      for (let i = 0; i < offsets.length; i++) {
        if (offsets[i] <= pos + 1) start = i;
        if (offsets[i] <= pos + phrase.length) end = i;
      }
    } else if (!best) return undefined;
  }
  let length = words.slice(start, end + 1).join(' ').length;
  if (length + 4 > limit) return undefined;
  // Prefer a little more context after the hit than before it.
  while (start && length + words[start - 1].length + 1 <= limit * 0.45) {
    length += words[--start].length + 1;
  }
  while (end + 1 < words.length && length + words[end + 1].length + 5 <= limit) {
    length += words[++end].length + 1;
  }
  while (start && length + words[start - 1].length + 5 <= limit) {
    length += words[--start].length + 1;
  }
  return (start ? '… ' : '') + words.slice(start, end + 1).join(' ') + (end + 1 < words.length ? ' …' : '');
}

function render(header: string, sections: ViewSection[], selected?: Set<ViewLine>): string {
  let text = header;
  for (const section of sections) {
    let started = false;
    if (section.area === 'overlay') text += '\n\n' + section.title;
    let table: ViewLine['table'];
    for (const line of section.lines) {
      if (selected && !selected.has(line)) continue;
      if (!started && section.area !== 'overlay') text += '\n\n' + section.title;
      text += started ? (line.join ?? '\n') : '\n';
      if (line.table && line.table !== table) {
        if (table) text += '\n';
        if (line.table.prefix) text += line.table.prefix + '\n';
      }
      text += line.text;
      table = line.table;
      started = true;
    }
  }
  return text;
}

/** Move intact navigation lines after ranking. Keep content, tables and overlays in place. */
function navigationLayout(world: CycladeWorld, sections: ViewSection[]): ViewSection[] | undefined {
  const main = sections.find(s => s.area === 'main');
  if (!main || world.blockingOverlay) return;
  const links = main.lines.filter(line => !line.table && !line.words &&
    line.ids.some(id => world.nodes[id].atom.isNativeLink) && line.ids.every(id => {
      const { atom: a, role40 } = world.nodes[id];
      if (a.tag === 'INPUT' && a.inputType !== 'search' && a.roleAttr !== 'searchbox' && role40 !== 'SEARCH_INPUT') {
        return false;
      }
      return pageNavigation.has(a) && !a.occluded && !a.opticallyInvisible && a.zPlane === 0;
    }));
  if (!links.length) return;
  const bar = sections.find(s => s.area === 'bar');
  const moving = new Set(links);
  const result = sections.slice();
  const index = sections.indexOf(main);
  result[index] = { ...main, lines: main.lines.filter(line => !moving.has(line)) };
  if (bar) result[sections.indexOf(bar)] = { ...bar, lines: [...bar.lines, ...links] };
  else result.splice(index, 0, { area: 'bar', title: '## TOP_BAR', lines: links });
  return result;
}

/** Rank only on overflow. A new section must never displace a selected reference. */
export function fitView(
  world: CycladeWorld, sections: ViewSection[], header: string, optional: string,
  radar: string, shortRadar: string, maxChars: number, focus: string, scrub: (s: string) => string,
  action?: ActionContext,
): string {
  const layout = navigationLayout(world, sections);
  const suffix = radar ? '\n\n' + radar : '';
  const full = scrub(render(header + optional, sections) + suffix);
  if (full.length <= maxChars) {
    if (!layout) return full;
    const grouped = scrub(render(header + optional, layout) + suffix);
    return grouped.length <= maxChars ? grouped : full;
  }
  const marker = '\n... [truncated at ' + maxChars + ' chars — use focus or a larger budget]';
  const fixed = sections.filter(s => s.area === 'overlay');
  const reserved = header.length + fixed.reduce((size, section) => size + section.title.length + 2, 0);
  const tail = shortRadar && reserved + shortRadar.length + marker.length + 2 <= maxChars - 180
    ? '\n\n' + shortRadar : '';
  let room = maxChars - reserved - marker.length - tail.length;
  const selected = new Set<ViewLine>();
  const started = new Set<ViewSection>(fixed);
  const tables = new Set<ViewLine['table']>();
  const ranked = rank(world, sections, focus, action);
  for (const { line, section, match, lead } of ranked) {
    // A row always pays for its own caption, column labels and separator.
    // Charge a conservative separator for bars and adjacent tables because
    // ranking order and output order can differ.
    let cost = line.text.length + (line.join?.length ?? 1);
    if (!started.has(section)) cost += 2 + section.title.length;
    if (line.table && !tables.has(line.table)) {
      cost += 1 + (line.table.prefix ? line.table.prefix.length + 1 : 0);
    }
    if (line.words && (lead || match)) {
      const limit = Math.min(room - (cost - line.text.length), Math.floor(maxChars * (match ? 0.42 : 0.14)));
      if (line.text.length > limit) {
        const shorter = excerpt(line.words, match ? focus : '', limit);
        if (shorter) {
          cost += shorter.length - line.text.length;
          line.text = shorter;
        }
      }
    }
    if (cost > room) continue;
    room -= cost;
    started.add(section);
    if (line.table) tables.add(line.table);
    selected.add(line);
  }
  const prefix = header + (room >= optional.length ? optional : '');
  if (layout) {
    const grouped = scrub(render(prefix, layout, selected) + tail + marker);
    if (grouped.length <= maxChars) return grouped;
  }
  return scrub(render(prefix, sections, selected) + tail + marker);
}
