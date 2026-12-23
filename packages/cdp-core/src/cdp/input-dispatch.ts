import type { NodeRef } from '@cyclade/shared-types';
import {
  bringIntoView,
  horsDeLaPage,
  libelleVisible,
  moletteVers,
  panneauFerme,
  scrollAncestorsXY,
  verifiedPoint,
} from './dom-eval';
import { callOnNode, resolveObject } from './frames-oopif';
import {
  _h,
  BlockedClickError,
  FieldFocusError,
  HORS_DE_LA_PAGE,
  KEY_MAP,
  KEY_MAP_LOWER,
  mkRef,
  modificateursCdp,
  PANNEAU_FERME,
  pointDrifted,
  sleep,
  type CdpHost,
} from './types';

/** Returns true when `el` is currently covered by a foreign `<dialog>`, `aria-modal="true"`, or `role="dialog"|"alertdialog"` (one that does NOT contain `el`). */
async function isBlockedByModalDialog(
  host: CdpHost,
  backend: number,
  sess?: string | null,
): Promise<boolean> {
  const blocked = await callOnNode(
    host,
    backend,
    `function(orig){
      const el=(orig&&orig.nodeType===3)?orig.parentElement:this;
      if(!el||!el.getBoundingClientRect) return false;
      const r=el.getBoundingClientRect();
      const vv = window === window.top ? window.visualViewport : null;
      const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
      const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
      const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : innerWidth;
      const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : innerHeight;
      const ix0 = Math.max(vvOx, r.left), iy0 = Math.max(vvOy, r.top);
      const ix1 = Math.min(vvOx + vvW, r.right), iy1 = Math.min(vvOy + vvH, r.bottom);
      const cx = ix1 > ix0
        ? Math.max(vvOx + 1, Math.min(vvOx + vvW - 1, (ix0 + ix1) * 0.5))
        : Math.max(vvOx + 1, Math.min(vvOx + vvW - 1, r.left + r.width * 0.5));
      const cy = iy1 > iy0
        ? Math.max(vvOy + 1, Math.min(vvOy + vvH - 1, (iy0 + iy1) * 0.5))
        : Math.max(vvOy + 1, Math.min(vvOy + vvH - 1, r.top + r.height * 0.5));
      const _pe=Object.getOwnPropertyDescriptor(Node.prototype,'parentElement')?.get;
      const up=(n)=>n?((_pe?_pe.call(n):n.parentElement)||(n.getRootNode&&n.getRootNode().host)||null):null;
      const containsEl=(anc)=>{
        for(let cur=el,h=0;cur&&h<64;cur=up(cur),h++){ if(cur===anc) return true; }
        return false;
      };
      const isForeignDialog=(n)=>{
        if(!n||n.nodeType!==1) return false;
        if(n.tagName==='DIALOG') return !containsEl(n);
        const am=(n.getAttribute&&n.getAttribute('aria-modal'))||'';
        if(am.toLowerCase()==='true') return !containsEl(n);
        const role=(n.getAttribute&&n.getAttribute('role'))||'';
        return /^(?:dialog|alertdialog)$/i.test(role) && !containsEl(n);
      };
      let hit=document.elementFromPoint(cx,cy);
      while(hit&&hit.shadowRoot){const inn=hit.shadowRoot.elementFromPoint(cx,cy);if(!inn||inn===hit)break;hit=inn;}
      for(let k=0;hit&&k<24;k++,hit=up(hit)){
        if(isForeignDialog(hit)) return true;
      }
      return false;
    }`,
    sess,
  ).catch(() => false);
  return blocked === true;
}

/** Scrolls past an edge-docked fixed/sticky bar (never a modal/dialog), including banners inside a `fixed; inset:0; pointer-events:none` portal shell. */
async function nudgePastFixedBlocker(
  host: CdpHost,
  backend: number,
  sess?: string | null,
): Promise<boolean> {
  const nudged = await callOnNode(
    host,
    backend,
    `function(orig){
      const el=(orig&&orig.nodeType===3)?orig.parentElement:this;
      if(!el||!el.getBoundingClientRect) return false;
      const r=el.getBoundingClientRect();
      const vv = window === window.top ? window.visualViewport : null;
      const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
      const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
      const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : innerWidth;
      const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : innerHeight;
      const cx=Math.max(vvOx+1,Math.min(vvOx+vvW-1,r.left+r.width/2));
      const cy=Math.max(vvOy+1,Math.min(vvOy+vvH-1,r.top+r.height/2));
      const _pe=Object.getOwnPropertyDescriptor(Node.prototype,'parentElement')?.get;
      const up=(n)=>n?((_pe?_pe.call(n):n.parentElement)||(n.getRootNode&&n.getRootNode().host)||null):null;
      const containsEl=(anc)=>{
        for(let cur=el,h=0;cur&&h<64;cur=up(cur),h++){ if(cur===anc) return true; }
        return false;
      };
      const isForeignDialog=(n)=>{
        if(!n||n.nodeType!==1) return false;
        if(n.tagName==='DIALOG') return !containsEl(n);
        const am=(n.getAttribute&&n.getAttribute('aria-modal'))||'';
        if(am.toLowerCase()==='true') return !containsEl(n);
        const role=(n.getAttribute&&n.getAttribute('role'))||'';
        return /^(?:dialog|alertdialog)$/i.test(role) && !containsEl(n);
      };
      let hit=document.elementFromPoint(cx,cy);
      while(hit&&hit.shadowRoot){const inn=hit.shadowRoot.elementFromPoint(cx,cy);if(!inn||inn===hit)break;hit=inn;}
      let bar=null;
      let lastInteractive=null;
      for(let k=0;hit&&k<16;k++,hit=up(hit)){
        if(isForeignDialog(hit)) return false;
        const cs=getComputedStyle(hit);
        if(cs.pointerEvents!=='none') lastInteractive=hit;
        if(cs.position==='fixed'||cs.position==='sticky'){bar=hit;break;}
      }
      if(!bar) return false;
      for(let anc=up(bar),aHop=0;anc&&aHop<8;aHop++,anc=up(anc)){ if(isForeignDialog(anc)) return false; }
      const blockerEl = getComputedStyle(bar).pointerEvents==='none' && lastInteractive ? lastInteractive : bar;
      if(isForeignDialog(blockerEl)) return false;
      const br=blockerEl.getBoundingClientRect();
      let scrollerY=null, scrollerX=null;
      for(let p=up(el),hop=0;p&&p!==document.body&&p!==document.documentElement&&hop<64;p=up(p),hop++){
        const cs=getComputedStyle(p);
        if(!scrollerY && /auto|scroll|overlay/i.test(cs.overflowY)&&p.scrollHeight>p.clientHeight+4) scrollerY=p;
        if(!scrollerX && /auto|scroll|overlay/i.test(cs.overflowX)&&p.scrollWidth>p.clientWidth+4) scrollerX=p;
        if(scrollerY && scrollerX) break;
      }
      const edgeDockedY = br.top <= vvOy + 8 || br.bottom >= vvOy + vvH - 8;
      if(edgeDockedY && br.height > 0 && br.height < vvH * 0.55){
        const midY = vvOy + vvH * 0.5;
        const barCenterY = (br.top + br.bottom) * 0.5;
        const srY = scrollerY ? scrollerY.getBoundingClientRect() : null;
        const minTop = srY ? Math.max(vvOy, srY.top) + 16 : vvOy + 16;
        const maxBot = srY ? Math.min(vvOy + vvH, srY.bottom) - 16 : vvOy + vvH - 16;
        let dy = barCenterY < midY
          ? -Math.max(24, (br.bottom - r.top) + 24)
          : Math.max(24, (r.bottom - br.top) + 24);
        if (dy > 0) dy = Math.min(dy, Math.max(0, r.top - minTop));
        else dy = Math.max(dy, -Math.max(0, maxBot - r.bottom));
        if (Math.abs(dy) >= 2) {
          const beforeY = scrollerY ? scrollerY.scrollTop : (window.scrollY || 0);
          if(scrollerY) scrollerY.scrollTo({top: scrollerY.scrollTop + dy, behavior: 'instant'}); else window.scrollBy({left: 0, top: dy, behavior: 'instant'});
          const afterY = scrollerY ? scrollerY.scrollTop : (window.scrollY || 0);
          if(Math.abs(afterY - beforeY) >= 2) return true;
        }
      }
      const edgeDockedX = br.left <= vvOx + 8 || br.right >= vvOx + vvW - 8;
      if(edgeDockedX && br.width > 0 && br.width < vvW * 0.55){
        const midX = vvOx + vvW * 0.5;
        const barCenterX = (br.left + br.right) * 0.5;
        const srX = scrollerX ? scrollerX.getBoundingClientRect() : null;
        const minLeft = srX ? Math.max(vvOx, srX.left) + 16 : vvOx + 16;
        const maxRight = srX ? Math.min(vvOx + vvW, srX.right) - 16 : vvOx + vvW - 16;
        let dx = barCenterX < midX
          ? -Math.max(24, (br.right - r.left) + 24)
          : Math.max(24, (r.right - br.left) + 24);
        if (dx > 0) dx = Math.min(dx, Math.max(0, r.left - minLeft));
        else dx = Math.max(dx, -Math.max(0, maxRight - r.right));
        if (Math.abs(dx) >= 2) {
          const beforeX = scrollerX ? scrollerX.scrollLeft : (window.scrollX || 0);
          if(scrollerX) scrollerX.scrollTo({left: scrollerX.scrollLeft + dx, behavior: 'instant'}); else window.scrollBy({left: dx, top: 0, behavior: 'instant'});
          const afterX = scrollerX ? scrollerX.scrollLeft : (window.scrollX || 0);
          if(Math.abs(afterX - beforeX) >= 2) return true;
        }
      }
      return false;
    }`,
    sess,
  ).catch(() => false);
  return nudged === true;
}

export async function clickNode(
  host: CdpHost,
  ref: NodeRef,
  etape: 'direct' | 'libelle' | 'panneau' = 'direct',
  beforePress?: () => Promise<void>,
): Promise<void> {
  const { backendId: backend, sessionId: sess } = _h(ref);
  const parLibelle = etape === 'libelle';

  // Resolve the remote object handle ONCE for the duration of this click so pre-hover and
  // post-hover `verifiedPoint` checks avoid a redundant `DOM.resolveNode` + `Runtime.releaseObject` round-trip.
  const reusedObjectId = await resolveObject(host, backend, sess).catch(() => undefined);
  try {
  // Fast-path: targets visible in the current viewport pass `verifiedPoint` immediately
  // without paying a separate `bringIntoView` round-trip.
  let pt = await verifiedPoint(host, backend, sess, reusedObjectId);
  if (!pt.ok) {
    let center = await bringIntoView(host, backend, sess);
    if (!center && !sess) {
      await moletteVers(host, backend);
      center = await bringIntoView(host, backend, sess);
    }
    if (!center) {
      if (beforePress) throw new BlockedClickError('Scoped control is no longer visible.', []);
      const libelle = parLibelle ? null : await libelleVisible(host, backend, sess);
      if (libelle != null) return clickNode(host, mkRef(libelle, sess ?? null), 'libelle');
      const pan = etape === 'direct' ? await panneauFerme(host, backend, sess) : null;
      if (pan) {
        if (pan.ouvreur == null) throw new Error(PANNEAU_FERME);
        await clickNode(host, mkRef(pan.ouvreur, sess ?? null), 'panneau');
        await sleep(450);
        return clickNode(host, ref, 'panneau');
      }
      if (await horsDeLaPage(host, backend, sess)) throw new Error(HORS_DE_LA_PAGE);
      throw new Error(
        'Element is no longer visible or remains out of view even after scrolling — transient menus or dropdowns may have closed; reopen it or re-locate the target with find()',
      );
    }
    pt = await verifiedPoint(host, backend, sess, reusedObjectId);
    const modalBlocked = !pt.ok && Boolean(pt.blocker) && (await isBlockedByModalDialog(host, backend, sess));
    if (!pt.ok && !modalBlocked) {
      await callOnNode(
        host,
        backend,
        "function(){try{this.scrollIntoView({block:'center',inline:'center',behavior:'instant'})}catch{this.scrollIntoView({block:'center',inline:'center'})}}",
        sess,
      ).catch(() => {});
      await scrollAncestorsXY(host, backend, sess);
      await sleep(80);
      pt = await verifiedPoint(host, backend, sess, reusedObjectId);
      if (!pt.ok && pt.blocker) {
        if (await nudgePastFixedBlocker(host, backend, sess)) {
          await sleep(80);
          pt = await verifiedPoint(host, backend, sess, reusedObjectId);
        }
      }
    }
    if (!pt.ok && !modalBlocked && !parLibelle && !beforePress) {
      const libelle = await libelleVisible(host, backend, sess);
      if (libelle != null) return clickNode(host, mkRef(libelle, sess ?? null), 'libelle');
    }
    if (!pt.ok) {
      const msg = pt.blocker
        ? `Element is occluded by ${pt.blocker} at the click point — that overlay receives clicks instead. Dismiss it (e.g., press Escape) or target the covering control directly.`
        : 'Element has no clickable surface on screen (zero size or invisible)';
      throw new BlockedClickError(msg, pt.blocker ? (pt.blockerBackends ?? []) : []);
    }
  }

  let { x, y } = pt;
  await host.dispatchMouse('mouseMoved', x, y);

  // Merged single post-hover verification: when `beforePress` is present, execute it right
  // after hover and run ONE `verifiedPoint` check instead of 2 back-to-back checks.
  // If hover triggered a one-time layout shift (e.g. sibling text widening a table column),
  // settle the new coordinates, re-hover, re-verify `beforePress`, and reject if still drifting.
  if (beforePress) {
    await beforePress();
    const current = await verifiedPoint(host, backend, sess, reusedObjectId);
    if (!current.ok) {
      const why = current.blocker
        ? `Page shifted during click and ${current.blocker} moved in front of the target (occluded)`
        : 'Page shifted during click and the target no longer has a visible clickable surface';
      throw new BlockedClickError(why, current.blocker ? (current.blockerBackends ?? []) : []);
    }
    if (pointDrifted({ x, y }, current)) {
      x = current.x;
      y = current.y;
      let stillMoving = true;
      for (let settleTry = 0; settleTry < 3; settleTry++) {
        await sleep(45);
        const nextPt = await verifiedPoint(host, backend, sess, reusedObjectId);
        if (!nextPt.ok) {
          const why = nextPt.blocker
            ? `Page shifted during click and ${nextPt.blocker} moved in front of the target (occluded)`
            : 'Page shifted during click and the target no longer has a visible clickable surface';
          throw new BlockedClickError(why, nextPt.blocker ? (nextPt.blockerBackends ?? []) : []);
        }
        stillMoving = pointDrifted({ x, y }, nextPt);
        x = nextPt.x;
        y = nextPt.y;
        if (!stillMoving) break;
      }
      if (stillMoving) {
        throw new BlockedClickError('Scoped control moved before dispatch.', []);
      }
      await host.dispatchMouse('mouseMoved', x, y);
      await beforePress();
      const confirmed = await verifiedPoint(host, backend, sess, reusedObjectId);
      if (!confirmed.ok) {
        const why = confirmed.blocker
          ? `Page shifted during click and ${confirmed.blocker} moved in front of the target (occluded)`
          : 'Page shifted during click and the target no longer has a visible clickable surface';
        throw new BlockedClickError(why, confirmed.blocker ? (confirmed.blockerBackends ?? []) : []);
      }
      if (pointDrifted({ x, y }, confirmed)) {
        throw new BlockedClickError('Scoped control moved before dispatch.', []);
      }
      x = confirmed.x;
      y = confirmed.y;
    } else {
      x = current.x;
      y = current.y;
    }
  } else {
    const again = await verifiedPoint(host, backend, sess, reusedObjectId);
    if (!again.ok) {
      const why = again.blocker
        ? `Page shifted during click and ${again.blocker} moved in front of the target (occluded)`
        : 'Page shifted during click and the target no longer has a visible clickable surface';
      throw new BlockedClickError(why, again.blocker ? (again.blockerBackends ?? []) : []);
    }
    if (pointDrifted({ x, y }, again)) {
      x = again.x;
      y = again.y;
      for (let settleTry = 0; settleTry < 3; settleTry++) {
        await sleep(45);
        const nextPt = await verifiedPoint(host, backend, sess, reusedObjectId);
        if (!nextPt.ok) {
          const why = nextPt.blocker
            ? `Page shifted during click and ${nextPt.blocker} moved in front of the target (occluded)`
            : 'Page shifted during click and the target no longer has a visible clickable surface';
          throw new BlockedClickError(why, nextPt.blocker ? (nextPt.blockerBackends ?? []) : []);
        }
        const stillMoving = pointDrifted({ x, y }, nextPt);
        x = nextPt.x;
        y = nextPt.y;
        if (!stillMoving) break;
      }
      await host.dispatchMouse('mouseMoved', x, y);
    }
  }

  await host.dispatchMouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
  await sleep(20);
  await host.dispatchMouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
  } finally {
    if (reusedObjectId) void host.via(sess)('Runtime.releaseObject', { objectId: reusedObjectId }).catch(() => {});
  }
}

export async function typeTextNode(
  host: CdpHost,
  ref: NodeRef,
  text: string,
  opts: { blur?: boolean; strictOcclusion?: boolean } = {},
): Promise<{ preBlurValue: string | null }> {
  const { backendId: backend, sessionId: sess } = _h(ref);
  const pose = await callOnNode(
    host,
    backend,
    `function(){
      const el = this;
      if (!el || el.tagName !== 'INPUT') return null;
      const t = String(el.type || '').toLowerCase();
      if (['date','time','datetime-local','month','week'].indexOf(t) < 0) return null;
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch (e) {}
      try { el.focus(); } catch (e) {}
      const prev = el.value;
      const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (d && d.set) d.set.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
      const tr = el._valueTracker; if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (${Boolean(opts.blur)}) { try { el.blur(); } catch (e) {} }
      return String(el.value);
    }`,
    sess,
  ).catch(() => null);
  if (typeof pose === 'string') {
    if (text !== '' && pose === '') {
      throw new Error(
        `Field rejected "${text.slice(0, 30)}": native date/time inputs only accept ISO format (YYYY-MM-DD, HH:MM, YYYY-MM-DDTHH:MM, YYYY-MM, YYYY-Www).`,
      );
    }
    return { preBlurValue: pose };
  }

  let vp = await verifiedPoint(host, backend, sess);
  let center: [number, number] | null = vp.ok ? [vp.x, vp.y] : null;
  if (!vp.ok) {
    center = await bringIntoView(host, backend, sess);
    vp = await verifiedPoint(host, backend, sess);
    if (!vp.ok && vp.blocker) {
      if (await isBlockedByModalDialog(host, backend, sess)) {
        throw new BlockedClickError(
          `Field is occluded by ${vp.blocker} — cannot focus without dismissing the covering overlay`,
          vp.blockerBackends ?? [],
        );
      }
      await scrollAncestorsXY(host, backend, sess);
      await sleep(50);
      vp = await verifiedPoint(host, backend, sess);
      if (!vp.ok && vp.blocker && (await nudgePastFixedBlocker(host, backend, sess))) {
        await sleep(60);
        vp = await verifiedPoint(host, backend, sess);
      }
      if (!vp.ok && opts.strictOcclusion) {
        throw new BlockedClickError(
          `Field is occluded by ${vp.blocker} — cannot focus without dismissing the covering overlay`,
          vp.blockerBackends ?? [],
        );
      }
    }
  }
  const focusPt: [number, number] | null = vp.ok ? [vp.x, vp.y] : center;
  if (focusPt) {
    const [x, y] = focusPt;
    await host.dispatchMouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    await sleep(15);
    await host.dispatchMouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
  }
  await host.via(sess)('DOM.focus', { backendNodeId: backend }).catch(() => {});

  const hadText = await callOnNode(
    host,
    backend,
    `function(){try{
      if(!this.isConnected || this.getRootNode().activeElement!==this)return null;
      if(this.isContentEditable){
        const prev=(this.textContent||'').trim();
        const r=document.createRange();r.selectNodeContents(this);
        const s=getSelection();s.removeAllRanges();s.addRange(r);
        return prev.length>0;
      }
      const prev=('value' in this && typeof this.value==='string') ? this.value : '';
      if(typeof this.setSelectionRange==='function'){
        try{this.setSelectionRange(0, prev.length);}catch{if(typeof this.select==='function')this.select();}
      } else if(typeof this.select==='function'){
        this.select();
      }
      return this.getRootNode().activeElement===this ? prev.length>0 : null;
    }catch(e){return null;}}`,
    sess,
  ).catch(() => null);
  if (typeof hadText !== 'boolean') throw new FieldFocusError();

  if (hadText && text !== '') {
    await pressKey(host, 'Backspace').catch(() => {});
    await callOnNode(
      host,
      backend,
      `function(){try{
        if(this.isContentEditable){
          if((this.textContent||'').length>0){try{document.execCommand('selectAll');document.execCommand('delete');}catch{}}
          return;
        }
        if('value' in this && typeof this.value==='string' && this.value.length>0){
          try{document.execCommand('selectAll');document.execCommand('delete');}catch{}
        }
      }catch{}}`,
      sess,
    ).catch(() => {});
  }
  if (text === '') {
    await pressKey(host, 'Delete').catch(() => {});
    await callOnNode(
      host,
      backend,
      `function(){try{
        if(this.isContentEditable){
          if((this.textContent||'')!==''){
            try { document.execCommand('selectAll'); document.execCommand('delete'); } catch(e){}
            if((this.textContent||'')!=='') this.textContent='';
          }
          return;
        }
        if(!('value' in this) || String(this.value)==='') return;
        const prev=this.value;
        const p=this.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        const d=Object.getOwnPropertyDescriptor(p,'value');
        if(d&&d.set) d.set.call(this,''); else this.value='';
        const tr=this._valueTracker; if(tr&&typeof tr.setValue==='function') tr.setValue(prev);
      }catch(e){}}`,
      sess,
    ).catch(() => {});
  } else if (text.length <= 64) {
    for (const ch of text) {
      if (ch === '\n') {
        await host.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: '\r',
        });
        await host.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      } else {
        const isDigit = ch >= '0' && ch <= '9';
        const isLower = ch >= 'a' && ch <= 'z';
        const isUpper = ch >= 'A' && ch <= 'Z';
        const isSpace = ch === ' ';
        const code = isDigit
          ? `Digit${ch}`
          : isLower
            ? `Key${ch.toUpperCase()}`
            : isUpper
              ? `Key${ch}`
              : isSpace
                ? 'Space'
                : undefined;
        const vk =
          isDigit || isSpace ? ch.charCodeAt(0) : isLower || isUpper ? ch.toUpperCase().charCodeAt(0) : undefined;
        const base = {
          key: ch,
          text: ch,
          unmodifiedText: ch,
          ...(code ? { code } : {}),
          ...(vk !== undefined ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
        };
        await host.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
        await host.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: ch,
          ...(code ? { code } : {}),
          ...(vk !== undefined ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}),
        });
      }
    }
  } else {
    await host.send('Input.insertText', { text });
  }

  const preBlur = await callOnNode(
    host,
    backend,
    `function(){try{
      if(${text.length > 64} && this.tagName==='TEXTAREA' && this.isConnected &&
          this.getRootNode().activeElement===this && this.value && !this.disabled && !this.readOnly){
        this.dispatchEvent(new KeyboardEvent('keyup',{key:'Unidentified',bubbles:true,composed:true}));
      }
      if(this.tagName!=='INPUT' && this.tagName!=='TEXTAREA'){
        this.dispatchEvent(new Event('change',{bubbles:true}));
      }
      const beforeBlur = this.isConnected
        ? (typeof this.value === 'string' ? this.value : (this.isContentEditable ? (this.innerText || '') : null))
        : null;
      if(${Boolean(opts.blur)} && this.getRootNode().activeElement===this) this.blur();
      return beforeBlur;
    }catch(e){return null;}}`,
    sess,
  ).catch(() => null);
  return { preBlurValue: typeof preBlur === 'string' ? preBlur : null };
}

export async function pressKey(host: CdpHost, key: string, sessionId?: string | null): Promise<void> {
  const sendKey = (params: Record<string, unknown>) =>
    sessionId ? host.sendTo(sessionId, 'Input.dispatchKeyEvent', params) : host.send('Input.dispatchKeyEvent', params);
  if (/[+]/.test(key) && key.length > 1) {
    const parts = key.split('+').map((p) => p.trim()).filter(Boolean);
    const mainKey = parts.pop() as string;
    const modifiers = modificateursCdp(parts);
    const km = KEY_MAP[mainKey] ?? KEY_MAP_LOWER[mainKey.toLowerCase()];
    const single = [...mainKey].length === 1 ? mainKey : null;
    const base = km
      ? { key: km.key, code: km.code, windowsVirtualKeyCode: km.vk, nativeVirtualKeyCode: km.vk }
      : single
        ? {
            key: single,
            code: `Key${single.toUpperCase()}`,
            windowsVirtualKeyCode: single.toUpperCase().charCodeAt(0),
            nativeVirtualKeyCode: single.toUpperCase().charCodeAt(0),
          }
        : null;
    if (!base) throw new Error(`Unsupported key combo: ${key}`);
    const cmdMod = (modifiers & (2 | 4)) !== 0;
    const shift = (modifiers & 8) !== 0;
    const kl = (single ?? '').toLowerCase();
    let editCommand: string | null = null;
    if (cmdMod) {
      if (kl === 'a') editCommand = 'selectAll';
      else if (kl === 'c') editCommand = 'copy';
      else if (kl === 'v') editCommand = 'paste';
      else if (kl === 'x') editCommand = 'cut';
      else if (kl === 'z') editCommand = shift ? 'redo' : 'undo';
      else if (kl === 'y') editCommand = 'redo';
    }
    const withText = modifiers === 0 || modifiers === 8;
    const down: Record<string, unknown> = {
      type: withText && single ? 'keyDown' : 'rawKeyDown',
      modifiers,
      ...base,
      ...(withText && single ? { text: modifiers === 8 ? single.toUpperCase() : single } : {}),
    };
    if (editCommand) down.commands = [editCommand];
    await sendKey(down);
    await sendKey({ type: 'keyUp', modifiers, ...base });
    return;
  }
  const k = KEY_MAP[key] ?? KEY_MAP_LOWER[key.toLowerCase()];
  if (k) {
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
    await sendKey({ type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text } : {}) });
    await sendKey({ type: 'keyUp', ...base });
    return;
  }
  if ([...key].length === 1) {
    const ch = key;
    await sendKey({ type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
    await sendKey({ type: 'keyUp', key: ch });
    return;
  }
  throw new Error(
    `Unsupported key: ${key} (use Enter, Tab, Escape, Backspace, Delete, Arrow*, Space, a single character, or a combo like "Cmd+A"/"Ctrl+C")`,
  );
}

export async function setFileInput(host: CdpHost, ref: NodeRef, paths: string[]): Promise<void> {
  const { backendId: backend, sessionId: sess } = _h(ref);
  await host.via(sess)('DOM.setFileInputFiles', { files: paths, backendNodeId: backend });
  await callOnNode(
    host,
    backend,
    "function(){try{this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));}catch(e){}}",
    sess,
  ).catch(() => {});
}

export async function wheelScroll(host: CdpHost, x: number, y: number, dy: number): Promise<void> {
  const scrollYQuiet = async (): Promise<number> => {
    const v = await host.evaluate('window.scrollY').catch(() => 0);
    return typeof v === 'number' ? v : 0;
  };
  const y0 = await scrollYQuiet();
  let settled = false;
  const synth = host
    .dispatchMouse('mouseWheel', x, y, { deltaX: 0, deltaY: dy })
    .then(() => {
      settled = true;
    })
    .catch(() => {
      settled = true;
    });
  await Promise.race([synth, sleep(1500)]);
  if (!settled) {
    const y1 = await scrollYQuiet();
    if (Math.abs(y1 - y0) < 4) {
      await host.evaluate(`window.scrollBy(0, ${Math.round(dy)})`).catch(() => {});
    }
  }
}
