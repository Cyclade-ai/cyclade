import { randomUUID } from 'node:crypto';
import { BlockedClickError, mkRef, type CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode } from '../brain/world';
import { declaredWrites } from '../retina/form-action';
import { pickerOwners } from '../retina/control-identity';
import { renderedControlText } from '../retina/rendered-text';

// This object stays in the renderer for one selection. An option is never
// nominated by a page-wide text search, a CSS class or its screen position.
const bindList = (pick: string) => String.raw`function(want, peer) {
  const choose = ${pick};
  const rendered = ${renderedControlText};
  const declared = ${declaredWrites};
  const target = this;
  const field = peer || target;
  const root = field.getRootNode();
  const role = field.getAttribute('role');
  const sibling = peer instanceof HTMLInputElement;
  const wrapped = sibling && field.parentElement?.previousElementSibling === target;
  const surface = wrapped ? field.parentElement : target;
  const peerMatches = () => {
    if (!field.matches('[aria-haspopup="true"]') || declared(field.tagName, k => field.getAttribute(k) ?? undefined)) return false;
    if (!wrapped) return field.previousElementSibling === target && field.parentElement.children.length === 2 &&
      field.matches('[inputmode="none"][aria-readonly="true"]');
    const wrap = field.parentElement;
    if (!wrap || wrap !== surface || wrap.previousElementSibling !== target || wrap.children.length !== 1 ||
        !wrap.matches('div:not([role]):not([tabindex]):not([onclick]):not([contenteditable])') ||
        declared(wrap.tagName, k => wrap.getAttribute(k) ?? undefined) || !visible(wrap) ||
        wrap.parentElement.children.length !== 2 || getComputedStyle(wrap).display !== 'grid' ||
        getComputedStyle(wrap.parentElement).display !== 'grid' || field.readOnly || field.value ||
        !field.matches('[aria-autocomplete="list"]:not([aria-readonly="true"])')) return false;
    const a=target.getBoundingClientRect(), b=field.getBoundingClientRect();
    const c=wrap.getBoundingClientRect();
    return b.width < c.width/2 && Math.abs(a.left-c.left) <= 4 && Math.abs(a.right-c.right) <= 4 &&
      Math.abs(a.top-c.top) <= 4 && Math.abs(a.bottom-c.bottom) <= 4 &&
      a.left <= b.left + 4 && a.right >= b.left && a.top < b.bottom && a.bottom > b.top;
  };
  const related = () => !peer || (role === 'combobox' && target.isConnected &&
    target.getRootNode() === root && (sibling ? peerMatches() :
      field.shadowRoot && target.parentElement === field && target.assignedSlot?.getRootNode() === field.shadowRoot &&
      field.getAttribute('aria-haspopup') === 'listbox'));
  const input = !peer && field instanceof HTMLInputElement;
  const readonly = input && field.readOnly;
  const editable = !peer && (input || field.isContentEditable) && !readonly;
  const clean = text => String(text ?? '').normalize('NFC').replace(/\s+/g,' ').trim();
  const caption = el => clean(rendered(el));
  const value = () => clean(input ? field.value : target.innerText);
  const optionValue = el => el.getAttribute('data-value') ?? el.getAttribute('value');
  const owner = () => clean(field.getAttribute('aria-controls') || field.getAttribute('aria-owns'));
  const expanded = () => field.getAttribute('aria-expanded');
  const initialOwner = owner();
  const initialValue = value();
  const blocked = (el, portal = false) => {
    const seen = new Set();
    for (let n = el; n; n = n.assignedSlot || n.parentElement || n.getRootNode().host) {
      if (seen.has(n) || n.matches(':disabled,[disabled],[aria-disabled="true" i],[inert],[hidden]') ||
          ((!portal || n === el) && n.matches('[aria-hidden="true" i]'))) return true;
      seen.add(n);
    }
    return false;
  };
  const visible = el => {
    if (!el.isConnected || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= (el === field && editable ? 2 : 6) && rect.height >= 6;
  };
  const valid = (portal = false) => field.isConnected && field.getRootNode() === root &&
    field.getAttribute('role') === role && (!input || field.readOnly === readonly) &&
    (!initialOwner || owner() === initialOwner) && !blocked(field, portal && expanded() === 'true' && !!owner()) &&
    related() && (sibling || !field.matches('[aria-readonly="true" i]') && visible(field)) &&
    (!peer || visible(target) && !blocked(target, portal && expanded() === 'true' && !!owner()));
  const eligible = role === 'combobox' || role === 'listbox' ||
    field.getAttribute('aria-haspopup') === 'listbox' || !!initialOwner && (input || field.hasAttribute('aria-haspopup'));
  // Some searchable widgets paint the selection next to an empty input
  // in the same grid cell. Never take evidence from arbitrary nearby text.
  const display = () => {
    if (!input || role !== 'combobox' || !field.parentElement) return '';
    const wrap = field.parentElement;
    const grid = wrap.parentElement;
    const item = wrap.previousElementSibling;
    if (!grid || grid.children.length !== 2 || wrap.children.length !== 1 || !item ||
        item.children.length || !item.matches('div:not([role]),span:not([role])') ||
        !visible(item) || blocked(item) || getComputedStyle(grid).display !== 'grid') return '';
    const a = item.getBoundingClientRect(), b = field.getBoundingClientRect();
    return a.left <= b.left + 4 && a.right >= b.left && a.top < b.bottom && a.bottom > b.top ? caption(item) : '';
  };
  const initialDisplay = display();
  // Opening the unfiltered list first avoids clearing an existing choice
  // (and firing an intermediate change) when the item is already there.
  const preview = editable && role === 'combobox' && expanded() === 'false' &&
    field.getAttribute('aria-autocomplete') === 'list' && !!(initialValue || initialDisplay);
  const mode = !eligible || !valid() ? 'stop' : preview ? 'preview' : editable ? 'type' :
    role === 'listbox' || expanded() === 'true' ? 'open' : 'click';
  const lists = ids => {
    if (role === 'listbox') return [field];
    if (ids) {
      const result = [];
      for (const id of new Set(ids.split(' '))) {
        const matches = root.querySelectorAll('#' + CSS.escape(id));
        if (matches.length !== 1) return [];
        result.push(matches[0]);
      }
      return result;
    }
    const local = Array.from(field.querySelectorAll('[role="listbox"]'));
    if (local.length) return local;
    if (field.id && root.querySelectorAll('#' + CSS.escape(field.id)).length === 1) {
      const byFieldId = Array.from(root.querySelectorAll('[role="listbox"][aria-labelledby]'))
        .filter(el => clean(el.getAttribute('aria-labelledby')).split(' ').includes(field.id));
      if (byFieldId.length) return byFieldId;
    }
    const lblIds = clean(field.getAttribute('aria-labelledby')).split(' ').filter(Boolean);
    if (lblIds.length) {
      const shared = Array.from(root.querySelectorAll('[role="listbox"][aria-labelledby]'))
        .filter(el => {
          const toks = clean(el.getAttribute('aria-labelledby')).split(' ');
          return lblIds.some(id => toks.includes(id));
        });
      if (shared.length === 1) return shared;
    }
    return [];
  };
  // Follow rendered children, including distributed options. Do not mix in
  // the unused fallback content of a slot or the options of another widget.
  const scan = roots => {
    const found = [], seen = new Set();
    const stack = [...roots];
    while (stack.length) {
      const el = stack.pop();
      if (seen.has(el)) continue;
      seen.add(el);
      if (seen.size > 20000) return [];
      if (el.matches('[role="option"],[role="menuitemradio"],[role="menuitem"],li[data-value]')) {
        let hidden = false;
        const hSeen = new Set();
        for (let cur = el; cur && !roots.includes(cur); cur = cur.assignedSlot || cur.parentElement || cur.getRootNode?.()?.host) {
          if (hSeen.has(cur) || cur.matches?.('[aria-hidden="true" i]')) { hidden = true; break; }
          hSeen.add(cur);
        }
        if (!hidden && visible(el)) found.push(el);
        continue;
      }
      if (!roots.includes(el) && el.matches('[role="listbox"],[role="combobox"]')) continue;
      const children = el instanceof HTMLSlotElement ? el.assignedElements({flatten:true}) :
        (el.shadowRoot || el).children;
      for (const child of children) stack.push(child);
    }
    return found;
  };
  // A just-opened menu can reveal "London East" before "London". Never
  // promote a substring observed during that transition into a choice.
  // Keep the legacy shorthand only for an already painted, unchanged set.
  const initialOptions = mode === 'open' || mode === 'type' && initialOwner && expanded() !== 'false'
    ? scan(lists(initialOwner)).map(el => ({el, name:caption(el), key:optionValue(el)})) : [];
  const pick = items => {
    const sameSet = items.length > 0 && items.length === initialOptions.length &&
      initialOptions.every(({el,name,key},i) => el === items[i] && caption(el) === name && optionValue(el) === key);
    return choose(items, want, caption, sameSet);
  };
  const safe = hit => {
    if (!hit || blocked(hit) || !caption(hit)) return false;
    const seen = new Set();
    for (let el=hit; el; el=el.assignedSlot || el.parentElement || el.getRootNode().host) {
      if (seen.has(el) || el.matches('a[href],input,button:not([type="button" i]),[aria-busy="true" i]') ||
          declared(el.tagName, key => el.getAttribute(key) ?? undefined)) return false;
      seen.add(el);
    }
    return true;
  };
  const selected = el => el.matches('[aria-selected="true"],[aria-checked="true"],[data-state="checked"],[selected]');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let chosen, label, key, prior, wasSelected, wasExpanded, ownership, bound;
  // Modal popups can mask the background from assistive technology while
  // leaving the named trigger there. Only the owned popup may receive input.
  const ready = () => valid(true) && value() === prior && owner() === ownership &&
    expanded() !== 'false' && field.getAttribute('aria-busy') !== 'true';
  const available = roots => roots.length && roots.every(el => el.isConnected &&
    !blocked(el) && !el.matches('[aria-busy="true" i]'));
  return {
    mode,
    surface,
    openable() {
      if (!valid() || value() !== initialValue || expanded() === 'true') return false;
      if (!wrapped) return true;
      const rect = surface.getBoundingClientRect();
      return root.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2) === surface;
    },
    async find(typedQuery, probing) {
      prior = value();
      if (typedQuery != null && prior !== clean(typedQuery)) return null;
      if ((!editable || probing) && input && prior !== initialValue) return null;
      // A popup can mount after a keystroke. Only wait for debounce replacement
      // when pre-existing options were already mounted; fresh popups poll immediately.
      if (editable && !probing && initialOptions.length > 0) await wait(340);
      for (const delay of probing ? [0, 50, 100] : [0, 40, 80, 120, 160, 240, 360]) {
        if (delay) await wait(delay);
        if (!valid(true) || value() !== prior) return null;
        ownership = owner();
        if (!ready()) continue;
        bound = lists(ownership);
        if (!available(bound)) continue;
        const options = scan(bound);
        if (!options.length) continue;
        chosen = pick(options);
        if (chosen === null) {
          // During a reveal animation only the first item may be painted.
          if (probing && delay === 100) return 'filter';
          continue;
        }
        if (!safe(chosen)) return null;
        label = caption(chosen);
        key = optionValue(chosen);
        wasSelected = selected(chosen);
        if (bound.some(el => el.matches('[aria-multiselectable="true" i]'))) return null;
        wasExpanded = expanded();
        return chosen;
      }
      if (probing && expanded() === 'false' && valid() && !blocked(field)) return 'filter';
      return null;
    },
    unchanged() {
      if (!chosen || !ready() || expanded() !== wasExpanded || !safe(chosen) ||
          caption(chosen) !== label || optionValue(chosen) !== key || selected(chosen) !== wasSelected) return false;
      const current = lists(ownership);
      return available(current) && current.length === bound.length && current.every((el,i) => el === bound[i])
        && pick(scan(current)) === chosen;
    },
    async receipt() {
      for (const delay of [50, 80, 120, 180]) {
        await wait(delay);
        if (!field.isConnected || field.getRootNode() !== root || !related()) return null;
        const now = value();
        const stripSym = s => clean(s).replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D•·‣⁃\-–—\s]+/u, '');
        const bareLabel = stripSym(label);
        const matches = now === label || (key != null && now === clean(key)) || (Boolean(bareLabel) && now === bareLabel);
        const explicit = chosen.isConnected && selected(chosen) && caption(chosen) === label &&
          optionValue(chosen) === key;
        // A searchable widget may close on an exact query without changing
        // its text. A read-only trigger closing alone proves nothing unless its
        // rendered text changed to contain the exact chosen option label.
        const closed = wasExpanded === 'true' && expanded() === 'false';
        const escapeRe = s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
        const hasExactLabel = (hay, needle) =>
          Boolean(needle) && new RegExp('(?:^|[\\s:\\u2013\\u2014\\-\\/|,()\\[\\]])' + escapeRe(needle) + '(?:$|[\\s:\\u2013\\u2014\\-\\/|,()\\[\\]])', 'i').test(hay);
        const acceptedTriggerText =
          closed &&
          Boolean(now) &&
          now !== prior &&
          (hasExactLabel(now, label) || (Boolean(bareLabel) && hasExactLabel(now, bareLabel))) &&
          !(hasExactLabel(prior, label) || (Boolean(bareLabel) && hasExactLabel(prior, bareLabel)));
        const acceptedDisplay = closed && !now && initialDisplay && initialDisplay !== label && display() === label;
        const acceptedQuery = editable && closed && matches &&
          now === clean(want) && !chosen.matches('[aria-selected="false"],[aria-checked="false"]');
        if ((explicit && (!wasSelected || matches)) || (matches && now !== prior) || acceptedTriggerText || acceptedDisplay || acceptedQuery) return label;
      }
      return null;
    },
  };
}`;

type PickResult = { ok: boolean; value: string; method: string };

export async function selectFromList(
  cdp: CdpSession, node: CycladeNode, option: string, pick: string,
  typeQuery: () => Promise<PickResult>, beforePress?: () => Promise<void>,
): Promise<PickResult> {
  const { backendId, frameSessionId: session, frameId } = node.atom;
  const objectGroup = 'cyclade-list-' + randomUUID();
  const method = 'combobox-option';
  const unavailable = { ok: false, value: '', method };
  const send = (name: string, params: Record<string, unknown>) =>
    session ? cdp.sendTo(session, name, params) : cdp.send(name, params);
  const changed = new Error('Selection changed before dispatch.');
  try {
    const { executionContextId } = await send('Page.createIsolatedWorld', {
      frameId: frameId || cdp.getMainFrameId(), worldName: 'cyclade-list',
    }) as { executionContextId: number };
    if (!executionContextId) return unavailable;
    const target = await send('DOM.resolveNode', {
      backendNodeId: backendId, executionContextId, objectGroup,
    }) as { object?: { objectId?: string } };
    if (!target.object?.objectId) return unavailable;
    const peer = pickerOwners.get(node.atom);
    const reference = peer && await send('DOM.resolveNode', {
      backendNodeId: peer, executionContextId, objectGroup,
    }) as { object?: { objectId?: string } };
    const peerId = reference && reference.object?.objectId;
    if (peer && !peerId) return unavailable;
    const call = async (objectId: string, functionDeclaration: string, byValue: boolean, args: unknown[] = [], extra?: string) => {
      const res = await send('Runtime.callFunctionOn', {
        objectGroup, objectId, functionDeclaration, returnByValue: byValue, awaitPromise: true,
        arguments: [...args.map(value => ({ value })), ...(extra ? [{ objectId: extra }] : [])],
      }) as { exceptionDetails?: unknown; result?: { objectId?: string; value?: unknown } };
      return res.exceptionDetails ? undefined : res.result;
    };
    const plan = (await call(target.object.objectId, bindList(pick), false, [option], peerId || undefined))?.objectId;
    if (!plan) return unavailable;
    const mode = (await call(plan, 'function(){return this.mode}', true))?.value;
    let query: string | null = null;
    if (mode === 'click' || mode === 'preview') {
      let trigger = backendId;
      if (peer) {
        // The input wrapper can occupy precisely the same painted grid cell.
        // Use CDP hit testing on that pinned surface, never the hidden input.
        const surface = await call(plan, 'function(){return this.surface}', false);
        if (!surface?.objectId) return unavailable;
        const desc = await send('DOM.describeNode', { objectId: surface.objectId, depth: 0 }) as {
          node?: { backendNodeId?: number };
        };
        if (!desc.node?.backendNodeId) return unavailable;
        trigger = desc.node.backendNodeId;
      }
      await cdp.clickNode(mkRef(trigger, session ?? null), 'direct', async () => {
        await beforePress?.();
        if ((await call(plan, 'function(){return this.openable()}', true))?.value !== true) throw changed;
      });
    } else if (mode !== 'open' && mode !== 'type') return unavailable;

    const find = 'function(query,probe){return this.find(query,probe)}';
    let hit = mode === 'preview' ? await call(plan, find, false, [null,true]) : undefined;
    if (mode === 'type' || hit?.value === 'filter') {
      await beforePress?.();
      const typed = await typeQuery();
      if (!typed.ok) return typed;
      if (node.atom.isNativeInput && typed.method !== 'cdp-keys-spawned-input') query = typed.value;
    }
    if (mode !== 'preview' || hit?.value === 'filter') hit = await call(plan, find, false, [query,false]);
    if (!hit?.objectId) return unavailable;
    const desc = await send('DOM.describeNode', { objectId: hit.objectId, depth: 0 }) as {
      node?: { backendNodeId?: number };
    };
    if (!desc.node?.backendNodeId) return unavailable;
    await cdp.clickNode(mkRef(desc.node.backendNodeId, session ?? null), 'direct', async () => {
      await beforePress?.();
      if ((await call(plan, 'function(){return this.unchanged()}', true))?.value !== true) throw changed;
    });
    // The option click has ALREADY been dispatched: navigation or context destruction during receipt
    // must return `combobox-unverified` (never throw raw CDP -32000 or report pre-dispatch failure).
    let text: unknown;
    try {
      text = (await call(plan, 'function(){return this.receipt()}', true))?.value;
    } catch {
      return { ok: false, value: '', method: 'combobox-unverified' };
    }
    return typeof text === 'string' && text
      ? { ok: true, value: text, method }
      : { ok: false, value: '', method: 'combobox-unverified' };
  } catch (error) {
    if (error === changed || error instanceof BlockedClickError) return unavailable;
    throw error;
  } finally {
    await send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}
