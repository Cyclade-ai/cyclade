import type { ContactNodeState, NodeRef } from '@cyclade/shared-types';
import {
  backendChainAt,
  callOnNode,
  callOnResolvedObject,
  frameDelta,
  nodeEnglobe,
  oopifOffset,
  resolveObject,
} from './frames-oopif';
import { _h, HIT_OK, sleep, type CdpHost } from './types';

export type VerifiedPointResult =
  | { ok: true; x: number; y: number }
  | { ok: false; blocker: string | null; blockerBackends?: number[] };

/** Défile explicitement TOUS les ancêtres scrollables en X et en Y. */
export async function scrollAncestorsXY(
  host: CdpHost,
  backend: number,
  sess?: string | null,
): Promise<void> {
  await callOnNode(
    host,
    backend,
    `function(orig){
      const el = (orig && orig.nodeType === 3) ? orig.parentElement : this;
      if (!el || !el.getBoundingClientRect) return;
      const _pe = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')?.get;
      const up = (n) => n ? ((_pe ? _pe.call(n) : n.parentElement) || (n.getRootNode && n.getRootNode().host) || null) : null;
      let p = up(el);
      for (let hop = 0; p && p !== document.documentElement && p !== document.body && hop < 64; hop++) {
        const cs = getComputedStyle(p);
        const ox = cs.overflowX, oy = cs.overflowY;
        const canX = p.scrollWidth > p.clientWidth + 2 && /auto|scroll|overlay/i.test(ox);
        const canY = p.scrollHeight > p.clientHeight + 2 && /auto|scroll|overlay/i.test(oy);
        if (canX || canY) {
          const r = el.getBoundingClientRect();
          const pr = p.getBoundingClientRect();
          if (canX) p.scrollTo({ left: p.scrollLeft + (r.left + r.width * 0.5) - (pr.left + pr.width * 0.5), behavior: 'instant' });
          if (canY) p.scrollTo({ top: p.scrollTop + (r.top + r.height * 0.5) - (pr.top + pr.height * 0.5), behavior: 'instant' });
        }
        p = up(p);
      }
      const r = el.getBoundingClientRect();
      const vv = window === window.top ? window.visualViewport : null;
      const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
      const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
      const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : innerWidth;
      const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : innerHeight;
      const dx = (r.left + r.width * 0.5) - (vvOx + vvW * 0.5);
      const dy = (r.top + r.height * 0.5) - (vvOy + vvH * 0.5);
      if (Math.abs(dx) > vvW * 0.35 || Math.abs(dy) > vvH * 0.35 || r.left < vvOx || r.right > vvOx + vvW || r.top < vvOy || r.bottom > vvOy + vvH) {
        window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      }
    }`,
    sess,
  ).catch(() => {});
}

async function immobile(
  host: CdpHost,
  c: [number, number] | null,
  mesurer: () => Promise<[number, number] | null>,
  backend?: number,
  sess?: string | null,
): Promise<[number, number] | null> {
  let dernier: [number, number] | null = c;
  let calme = 0;
  for (let i = 0; i < 9; i++) {
    await sleep(60);
    const m = await mesurer();
    const pareil =
      m && dernier ? Math.abs(m[0] - dernier[0]) < 0.5 && Math.abs(m[1] - dernier[1]) < 0.5 : m === dernier;
    calme = pareil ? calme + 1 : 0;
    dernier = m;
    if (calme >= 2) break;
  }
  if (!dernier || backend == null) return dernier;
  const sansPrise = async (): Promise<boolean> =>
    (await callOnNode(
      host,
      backend,
      "function(){return this.nodeType===1&&getComputedStyle(this).pointerEvents==='none'}",
      sess,
    ).catch(() => false)) === true;
  let attendu = false;
  for (let i = 0; i < 4 && (await sansPrise()); i++) {
    attendu = true;
    await sleep(70);
  }
  return attendu ? ((await mesurer()) ?? dernier) : dernier;
}

export async function bringIntoView(
  host: CdpHost,
  backend: number,
  sess?: string | null,
): Promise<[number, number] | null> {
  const inViewport = async (): Promise<[number, number] | null> => {
    const c = (await callOnNode(
      host,
      backend,
      `function(orig){
        let r; if(orig&&orig.nodeType===3){const g=document.createRange();g.selectNode(orig);r=g.getBoundingClientRect();}else{r=this.getBoundingClientRect();}
        const top = window === window.top;
        const vv = top ? window.visualViewport : null;
        const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
        const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
        const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : innerWidth;
        const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : innerHeight;
        const vvX1 = vvOx + vvW, vvY1 = vvOy + vvH;
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
        const visible = r.width > 0 && r.height > 0 && r.right > vvOx + 2 && r.left < vvX1 - 2 && r.bottom > vvOy + 2 && r.top < vvY1 - 2;
        if (!visible) return null;
        const vx = Math.max(vvOx + 1, Math.min(vvX1 - 1, cx));
        const vy = Math.max(vvOy + 1, Math.min(vvY1 - 1, cy));
        return [vx, vy, r.x, r.y, top, vvOx, vvOy];
      }`,
      sess,
    ).catch(() => null)) as [number, number, number, number, boolean, number, number] | null;
    if (!c) return null;
    if (!sess && c[4]) return [c[0] - c[5], c[1] - c[6]];
    const [fdx, fdy] = await frameDelta(host, backend, c[2], c[3], sess);
    const [ox, oy] = sess ? await oopifOffset(host, sess) : [0, 0];
    // `DOM.getContentQuads` already returns coordinates in top-level visualViewport space.
    const gx = c[0] + fdx + ox;
    const gy = c[1] + fdy + oy;
    const mv = (await host
      .evaluate(
        '(()=>{const v=window.visualViewport;return [v&&Number.isFinite(v.width)&&v.width>0?v.width:innerWidth,v&&Number.isFinite(v.height)&&v.height>0?v.height:innerHeight]})()',
      )
      .catch(() => null)) as number[] | null;
    const [mvw, mvh] = Array.isArray(mv) && mv.length >= 2 ? mv : [1e9, 1e9];
    if (!(gx >= 0 && gy >= 0 && gx <= mvw && gy <= mvh)) return null;
    return [gx, gy];
  };
  const scrollChain = async () => {
    await host.via(sess)('DOM.scrollIntoViewIfNeeded', { backendNodeId: backend }).catch(() => {});
    let cur = sess ?? null;
    for (let hop = 0; cur && hop < 4; hop++) {
      const owner = host.oopifOwnerCache.get(cur);
      if (!owner) break;
      await host.via(owner.ownerSess)('DOM.scrollIntoViewIfNeeded', { backendNodeId: owner.owner }).catch(() => {});
      cur = owner.ownerSess;
    }
  };
  let c = await inViewport();
  if (c) return c;
  await scrollChain();
  await sleep(30);
  c = await immobile(host, await inViewport(), inViewport, backend, sess);
  if (c) return c;
  await callOnNode(
    host,
    backend,
    "function(){try{this.scrollIntoView({block:'center',inline:'center',behavior:'instant'})}catch{this.scrollIntoView({block:'center',inline:'center'})}}",
    sess,
  ).catch(() => {});
  await sleep(60);
  c = await immobile(host, await inViewport(), inViewport, backend, sess);
  if (c) return c;
  await scrollAncestorsXY(host, backend, sess);
  await sleep(80);
  return immobile(host, await inViewport(), inViewport, backend, sess);
}

/** Point de clic vérifié au pixel près (Shadow DOM ouvert/fermé + OOPIF + diagnostic bloqueur). */
export async function verifiedPoint(
  host: CdpHost,
  backend: number,
  sess?: string | null,
  reusedObjectId?: string,
): Promise<VerifiedPointResult> {
  const fn = `function(orig){
    if(!this || !this.isConnected) return {ok:false,blocker:null};
    const topLevel = window === window.top;
    let rs,r0;
    if(orig&&orig.nodeType===3){const g=document.createRange();g.selectNode(orig);rs=[...g.getClientRects()];r0=g.getBoundingClientRect();}
    else{rs=[...this.getClientRects()];r0=this.getBoundingClientRect();}
    if(!rs.length){ if(r0.width>0&&r0.height>0) rs.push(r0); else return {ok:false,blocker:null}; }
    const big=rs.reduce((a,b)=>(b.width*b.height>a.width*a.height?b:a),rs[0]);
    const pts=[];
    if(!(orig&&orig.nodeType===3)&&this.nodeType===1){
      try{
        const g2=document.createRange();g2.selectNodeContents(this);
        const trs=[...g2.getClientRects()].filter(q=>q.width>1&&q.height>1&&q.height<=big.height*0.75);
        if(trs.length){
          const tb=trs.reduce((a,b)=>(b.height>a.height||(b.height===a.height&&b.width*b.height>a.width*a.height)?b:a),trs[0]);
          pts.push([tb.x+tb.width/2,tb.y+tb.height/2]);
        }
      }catch(e){}
    }
    pts.push([big.x+big.width/2,big.y+big.height/2]);
    for(const r of rs) pts.push([r.x+r.width/2,r.y+r.height/2]);
    pts.push([r0.x+r0.width/2,r0.y+r0.height/2]);
    const vw=innerWidth,vh=innerHeight;
    const vv = topLevel ? window.visualViewport : null;
    const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
    const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
    const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : vw;
    const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : vh;
    const vvX1 = vvOx + vvW, vvY1 = vvOy + vvH;
    const ix0 = Math.max(big.x, vvOx), iy0 = Math.max(big.y, vvOy);
    const ix1 = Math.min(big.x + big.width, vvX1), iy1 = Math.min(big.y + big.height, vvY1);
    if (ix1 - ix0 >= 4 && iy1 - iy0 >= 4 && (ix0 > big.x + 1 || ix1 < big.x + big.width - 1 || iy0 > big.y + 1 || iy1 < big.y + big.height - 1)) {
      pts.push([(ix0 + ix1) / 2, (iy0 + iy1) / 2]);
    }
    pts.push([big.x+Math.min(12,big.width/3),big.y+big.height/2]);
    pts.push([big.x+big.width-Math.min(12,big.width/3),big.y+big.height/2]);
    if (big.height >= 16) {
      const vInset = Math.min(8, big.height / 4);
      pts.push([big.x + big.width / 2, big.y + vInset]);
      pts.push([big.x + big.width / 2, big.y + big.height - vInset]);
    }
    const csT=this.nodeType===1?getComputedStyle(this):null;
    const _pe = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')?.get;
    const _pn = Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode')?.get;
    const upEl = (x) => x ? ((_pe ? _pe.call(x) : x.parentElement) || (x.getRootNode && x.getRootNode().host) || null) : null;
    let effO=1;{let n=this;for(let hop=0;n&&n.nodeType===1&&effO>0&&hop<64;hop++){const op=parseFloat(getComputedStyle(n).opacity);if(Number.isFinite(op))effO*=op;n=upEl(n);}}
    const UNHIT=!!csT&&(csT.visibility!=='visible'||csT.pointerEvents==='none'||effO===0);
    const anc=(a,b)=>{let n=b;for(let hop=0;n&&hop<64;hop++){if(n===a)return true;n=(_pn?_pn.call(n):n.parentNode)||n.host;}return false;};
    const viaLabel=(h,t)=>{const lh=h&&h.closest?h.closest('label'):null;const lt=t&&t.closest?t.closest('label'):null;return (!!lh&&(lh.control===t||anc(lh,t)))||(!!lt&&lt.control===h);};
    const ownWrapper=(h,t,x,y)=>{
      if(!h||h.nodeType!==1||t.nodeType!==1||h===t||!anc(h,t)) return false;
      if(/^(BODY|HTML|MAIN|DIALOG|NAV|HEADER|FOOTER|SECTION|FORM|UL|OL|TABLE)$/.test(h.tagName)) return false;
      const hr=(h.getAttribute&&h.getAttribute('role'))||'';
      if(/^(dialog|alertdialog|menu|listbox|navigation|region|main)$/i.test(hr)) return false;
      const hcs=getComputedStyle(h);
      if(/auto|scroll|overlay/.test(hcs.overflowY)&&h.scrollHeight>h.clientHeight+8) return false;
      if(/auto|scroll|overlay/.test(hcs.overflowX)&&h.scrollWidth>h.clientWidth+8) return false;
      const a=h.getBoundingClientRect(),b=r0;
      const sa=a.width*a.height,sb=b.width*b.height;
      if(!sa||!sb||sa>3.2*sb||a.width-b.width>36||a.height-b.height>28) return false;
      const other=h.querySelectorAll('a[href],button,input,select,textarea,[role="button"],[role="link"],[role="option"],[role="tab"],[role="checkbox"],[role="radio"]');
      for(let i=0;i<other.length;i++){const o=other[i];if(o!==t&&!t.contains(o)&&!o.contains(t)) return false;}
      if(typeof document.elementsFromPoint==='function'){
        const stack=document.elementsFromPoint(x,y);
        for(let i=0;i<stack.length;i++){
          const s=stack[i];
          if(s===t||t.contains(s)) return true;
          if(s!==h&&!anc(s,t)) return false;
        }
      }
      return false;
    };
    const jumeau=(h,t,x,y)=>{
      if(!h||h.nodeType!==1||t.nodeType!==1) return false;
      const isTwinCtrl=/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(h.tagName)||/^(button|combobox|textbox|searchbox)$/.test((h.getAttribute&&h.getAttribute('role'))||'');
      const hcs=getComputedStyle(h);
      const isRippleOverlay=!isTwinCtrl&&/^(SPAN|DIV|I|SVG)$/.test(h.tagName)&&!(h.getAttribute&&h.getAttribute('role'))&&hcs.position!=='fixed'&&hcs.position!=='sticky'&&!(h.textContent||'').trim();
      if(!isTwinCtrl&&!isRippleOverlay) return false;
      const a=h.getBoundingClientRect(),b=r0;
      const ix=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)),iy=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
      const sa=a.width*a.height,sb=b.width*b.height;
      if(!sa||!sb||ix*iy<0.6*Math.min(sa,sb)||sa>(isRippleOverlay?2.5:4)*sb) return false;
      if(isRippleOverlay&&typeof document.elementsFromPoint==='function'){
        const stack=document.elementsFromPoint(x,y);
        let under=false;
        for(let i=0;i<stack.length;i++){const s=stack[i];if(s===t||t.contains(s)){under=true;break;}if(s!==h&&!anc(s,t)&&!anc(s,h))break;}
        if(!under) return false;
      }
      let p=upEl(t);
      const maxHops=isRippleOverlay?2:4;
      for(let i=0;i<maxHops&&p;i++){ if(p.contains(h)||anc(p,h)) return true; p=upEl(p); }
      return false;
    };
    let blocker=null,blockerPt=null;
    for(const [x,y] of pts){
      if(!(x>=vvOx&&y>=vvOy&&x<vvX1&&y<vvY1)) continue;
      let h=document.elementFromPoint(x,y);
      if(!h) continue;
      while(h.shadowRoot){const i=h.shadowRoot.elementFromPoint(x,y);if(!i||i===h)break;h=i;}
      if(${HIT_OK}) return {ok:true,x,y,topLevel,rx:r0.x,ry:r0.y,vvOx,vvOy};
      if(this.getRootNode&&this.getRootNode()!==this.ownerDocument){
        let cur=this,r=cur.getRootNode&&cur.getRootNode(),okChain=true,reached=false;
        for(let sd=0;sd<8&&r&&r.host;sd++){
          if(typeof r.elementFromPoint==='function'){
            const rh=r.elementFromPoint(x,y);
            if(!rh||(rh!==cur&&!(cur.contains&&cur.contains(rh)))){okChain=false;break;}
          }
          cur=r.host;
          if(cur===h){reached=true;break;}
          r=cur.getRootNode&&cur.getRootNode();
        }
        if(okChain&&reached) return {ok:true,x,y,topLevel,rx:r0.x,ry:r0.y,vvOx,vvOy,via:'closed-shadow'};
      }
      if(viaLabel(h,this)) return {ok:true,x,y,topLevel,rx:r0.x,ry:r0.y,vvOx,vvOy,via:'label'};
      if(UNHIT&&anc(h,this)) return {ok:true,x,y,topLevel,rx:r0.x,ry:r0.y,vvOx,vvOy,via:'delegation'};
      if(ownWrapper(h,this,x,y)) return {ok:true,x,y,topLevel,rx:r0.x,ry:r0.y,vvOx,vvOy,via:'own-wrapper'};
      if(jumeau(h,this,x,y)) return {ok:true,x,y,topLevel,rx:r0.x,ry:r0.y,vvOx,vvOy,via:'jumeau'};
      if(!blocker){
        const id=h.id?'#'+h.id:'';
        const cls=(typeof h.className==='string'&&h.className)?'.'+h.className.split(/\\s+/).filter(Boolean).slice(0,2).join('.'):'';
        const txt=(h.getAttribute&&(h.getAttribute('aria-label')||h.getAttribute('placeholder'))||h.textContent||'').replace(/\\s+/g,' ').trim().slice(0,40);
        blocker=(h.tagName||'?').toLowerCase()+id+cls+(txt?(' « '+txt+' »'):'');
        blockerPt=[x,y];
      }
    }
    return {ok:false,blocker,blockerPt,topLevel,rx:r0.x,ry:r0.y,sx:scrollX||0,sy:scrollY||0,vvOx,vvOy,
      cands:pts.filter(function(p){return p[0]>=vvOx&&p[1]>=vvOy&&p[0]<vvX1&&p[1]<vvY1;})};
  }`;
  const v = (await (reusedObjectId
    ? callOnResolvedObject(host, reusedObjectId, fn, sess)
    : callOnNode(host, backend, fn, sess)
  ).catch(() => null)) as {
    ok?: boolean;
    topLevel?: boolean;
    x?: number;
    y?: number;
    rx?: number;
    ry?: number;
    sx?: number;
    sy?: number;
    vvOx?: number;
    vvOy?: number;
    blocker?: string | null;
    blockerPt?: [number, number] | null;
    cands?: Array<[number, number]>;
  } | null;

  if (v && v.ok !== true && Array.isArray(v.cands)) {
    const sx = Number.isFinite(v.sx) ? (v.sx as number) : 0;
    const sy = Number.isFinite(v.sy) ? (v.sy as number) : 0;
    for (const c of v.cands) {
      const cx = Array.isArray(c) ? c[0] : NaN;
      const cy = Array.isArray(c) ? c[1] : NaN;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
      const nf = (await host
        .via(sess)('DOM.getNodeForLocation', {
          x: Math.round(cx + sx),
          y: Math.round(cy + sy),
          includeUserAgentShadowDOM: true,
        })
        .catch(() => null)) as { backendNodeId?: number } | null;
      const hb = nf?.backendNodeId;
      if (typeof hb !== 'number') continue;
      if (!(await nodeEnglobe(host, backend, hb, sess))) continue;
      v.ok = true;
      v.x = cx;
      v.y = cy;
      break;
    }
  }

  if (v && v.ok === true && typeof v.x === 'number' && typeof v.y === 'number') {
    if (!sess && v.topLevel) {
      return { ok: true, x: v.x - (v.vvOx ?? 0), y: v.y - (v.vvOy ?? 0) };
    }
    const [fdx, fdy] = await frameDelta(host, backend, v.rx ?? 0, v.ry ?? 0, sess);
    // `DOM.getContentQuads` (used by `frameDelta` and `oopifOffset`) already yields top-level visualViewport coords.
    v.x += fdx;
    v.y += fdy;
    const topVv = (await host
      .evaluate(
        '(()=>{const vv=window.visualViewport;return [scrollX||0,scrollY||0,vv&&Number.isFinite(vv.offsetLeft)?vv.offsetLeft:0,vv&&Number.isFinite(vv.offsetTop)?vv.offsetTop:0,vv&&Number.isFinite(vv.width)&&vv.width>0?vv.width:innerWidth,vv&&Number.isFinite(vv.height)&&vv.height>0?vv.height:innerHeight]})()',
      )
      .catch(() => [0, 0, 0, 0, 1e9, 1e9])) as [number, number, number, number, number, number];
    const [msx, msy, topVvOx, topVvOy, topVvW, topVvH] =
      Array.isArray(topVv) && topVv.length >= 6 ? topVv : [0, 0, 0, 0, 1e9, 1e9];
    if (!sess) {
      if (!(v.x >= 0 && v.y >= 0 && v.x < topVvW && v.y < topVvH)) {
        return { ok: false, blocker: null };
      }
      return { ok: true, x: v.x, y: v.y };
    }
    const [ox, oy] = await oopifOffset(host, sess);
    const gx = v.x + ox;
    const gy = v.y + oy;
    if (!(gx >= 0 && gy >= 0 && gx < topVvW && gy < topVvH)) {
      return { ok: false, blocker: null };
    }
    const layoutX = gx + topVvOx;
    const layoutY = gy + topVvOy;
    const nfp = (await host
      .send('DOM.getNodeForLocation', {
        x: Math.round(layoutX + msx),
        y: Math.round(layoutY + msy),
        includeUserAgentShadowDOM: true,
      })
      .catch(() => null)) as { backendNodeId?: number; frameId?: string } | null;
    if (nfp?.frameId && typeof nfp.backendNodeId === 'number') {
      let curSess: string | null = sess;
      for (let d = 0; d < 5 && curSess; d++) {
        if (host.oopif.get(curSess) === nfp.frameId) return { ok: true, x: gx, y: gy };
        const own = host.oopifOwnerCache.get(curSess);
        if (!own) break;
        const surLeChemin =
          (await nodeEnglobe(host, nfp.backendNodeId, own.owner, own.ownerSess)) ||
          (await nodeEnglobe(host, own.owner, nfp.backendNodeId, own.ownerSess));
        if (surLeChemin) return { ok: true, x: gx, y: gy };
        curSess = own.ownerSess;
      }
    }
    const over = (await host
      .evaluate(
        `(() => { const h = document.elementFromPoint(${layoutX}, ${layoutY}); if (!h) return null;` +
          ` if (h.tagName === 'IFRAME') return { iframe: true };` +
          ` const id = h.id ? '#' + h.id : ''; const cls = (typeof h.className === 'string' && h.className) ? '.' + h.className.split(/\\s+/).filter(Boolean).slice(0, 2).join('.') : '';` +
          ` return { iframe: false, blocker: (h.tagName || '?').toLowerCase() + id + cls }; })()`,
      )
      .catch(() => null)) as { iframe?: boolean; blocker?: string } | null;
    if (over && over.iframe === false) {
      return { ok: false, blocker: over.blocker ?? null, blockerBackends: await backendChainAt(host, layoutX, layoutY) };
    }
    return { ok: true, x: gx, y: gy };
  }

  let blockerBackends: number[] = [];
  if (v?.blockerPt) {
    const [bx, by] = v.blockerPt;
    if (!sess && v.topLevel) {
      blockerBackends = await backendChainAt(host, bx, by);
    } else {
      const [fdx, fdy] = await frameDelta(host, backend, v.rx ?? 0, v.ry ?? 0, sess);
      const [ox, oy] = sess ? await oopifOffset(host, sess) : [0, 0];
      const topOff = (await host
        .evaluate(
          '(()=>{const vv=window.visualViewport;return [vv&&Number.isFinite(vv.offsetLeft)?vv.offsetLeft:0,vv&&Number.isFinite(vv.offsetTop)?vv.offsetTop:0]})()',
        )
        .catch(() => [0, 0])) as [number, number];
      const [topVvOx, topVvOy] = Array.isArray(topOff) && topOff.length >= 2 ? topOff : [0, 0];
      blockerBackends = await backendChainAt(host, bx + fdx + ox + topVvOx, by + fdy + oy + topVvOy);
    }
  }
  return { ok: false, blocker: v?.blocker ?? null, blockerBackends };
}

export async function moletteVers(host: CdpHost, backend: number): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const m = (await callOnNode(
      host,
      backend,
      `function(orig){
        const el=(orig&&orig.nodeType===3)?orig.parentElement:this; if(!el||!el.getBoundingClientRect) return null;
        const r=el.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) return null;
        const _pe=Object.getOwnPropertyDescriptor(Node.prototype,'parentElement')?.get;
        const up=(n)=>n?((_pe?_pe.call(n):n.parentElement)||(n.getRootNode&&n.getRootNode().host)||null):null;
        let p=up(el),b=null;
        for(let hop=0;p&&hop<64;hop++){const cs=getComputedStyle(p); if(/(auto|scroll|hidden|clip)/.test(cs.overflowY+' '+cs.overflowX)){const q=p.getBoundingClientRect(); if(q.width>0&&q.height>0&&(p.scrollHeight>p.clientHeight+2||p.scrollWidth>p.clientWidth+2)){b=q;break;}} p=up(p);}
        const vv = window.visualViewport;
        const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
        const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
        const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : innerWidth;
        const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : innerHeight;
        const l=Math.max(vvOx,b?b.left:vvOx),t=Math.max(vvOy,b?b.top:vvOy),ri=Math.min(vvOx+vvW,b?b.right:vvOx+vvW),bo=Math.min(vvOy+vvH,b?b.bottom:vvOy+vvH);
        return [r.x+r.width/2,r.y+r.height/2,(l+ri)/2 - vvOx,(t+bo)/2 - vvOy,l,t,ri,bo];
      }`,
    ).catch(() => null)) as number[] | null;
    if (!Array.isArray(m)) return;
    const [cx, cy, px, py, l, t, r, b] = m;
    if (!(r > l && b > t)) return;
    if (cy >= t + 6 && cy <= b - 6 && cx >= l + 2 && cx <= r - 2) return;
    const borne = (v: number, max: number): number => Math.max(-max, Math.min(max, v));
    const dy = borne(cy - (t + b) / 2, Math.max(120, (b - t) * 0.8));
    const dx = borne(cx - (l + r) / 2, Math.max(120, (r - l) * 0.8));
    const horizontal = (cx < l + 2 || cx > r - 2) && !(cy < t + 6 || cy > b - 6);
    await host
      .dispatchMouse('mouseWheel', px, py, { deltaX: horizontal ? dx : 0, deltaY: horizontal ? 0 : dy })
      .catch(() => {});
    await sleep(140);
  }
}

export async function horsDeLaPage(host: CdpHost, backend: number, sess?: string | null): Promise<boolean> {
  const v = await callOnNode(
    host,
    backend,
    `function(orig){
      let r; if(orig&&orig.nodeType===3){const g=document.createRange();g.selectNode(orig);r=g.getBoundingClientRect();}else{r=this.getBoundingClientRect();}
      return r.width>0&&r.height>0&&((r.right+scrollX)<=0||(r.bottom+scrollY)<=0);
    }`,
    sess,
  ).catch(() => false);
  return v === true;
}

export async function libelleVisible(host: CdpHost, backend: number, sess?: string | null): Promise<number | null> {
  let objectId: string | undefined;
  let oid: string | undefined;
  try {
    objectId = await resolveObject(host, backend, sess);
    const r = (await host.via(sess)('Runtime.callFunctionOn', {
      objectId,
      returnByValue: false,
      functionDeclaration: `function(){
        const el=this; if(!el||el.nodeType!==1) return null;
        const voit=(x)=>{ if(!x||x===el) return false; const r=x.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) return false;
          const cs=getComputedStyle(x); if(cs.visibility!=='visible'||cs.display==='none') return false;
          return (r.right+scrollX)>0&&(r.bottom+scrollY)>0; };
        const ls=[...(el.labels||[])];
        const parent=el.closest&&el.closest('label'); if(parent&&ls.indexOf(parent)<0) ls.push(parent);
        return ls.find(voit)||null;
      }`,
    })) as { result?: { objectId?: string; subtype?: string } };
    oid = r?.result?.objectId;
    if (!oid || r.result?.subtype === 'null') return null;
    const d = (await host.via(sess)('DOM.describeNode', { objectId: oid })) as { node?: { backendNodeId?: number } };
    const b = d?.node?.backendNodeId;
    return typeof b === 'number' && b !== backend ? b : null;
  } catch {
    return null;
  } finally {
    if (oid) void host.via(sess)('Runtime.releaseObject', { objectId: oid }).catch(() => {});
    if (objectId) void host.via(sess)('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

export async function panneauFerme(
  host: CdpHost,
  backend: number,
  sess?: string | null,
): Promise<{ ouvreur: number | null; nom: string } | null> {
  let objectId: string | undefined;
  let oid: string | undefined;
  try {
    objectId = await resolveObject(host, backend, sess);
    const r = (await host.via(sess)('Runtime.callFunctionOn', {
      objectId,
      returnByValue: false,
      functionDeclaration: `function(){
        const el=this; if(!el||el.nodeType!==1) return null;
        const large=document.documentElement.clientWidth, defileX=document.documentElement.scrollWidth>large+4;
        const hors=(x)=>{ const r=x.getBoundingClientRect(); if(!(r.width>0&&r.height>0)) return false;
          return (r.right+scrollX)<=0 || (r.bottom+scrollY)<=0 || (!defileX && r.left>=large); };
        const _pe=Object.getOwnPropertyDescriptor(Node.prototype,'parentElement')?.get;
        const up=(n)=>n?((_pe?_pe.call(n):n.parentElement)||(n.getRootNode&&n.getRootNode().host)||null):null;
        let pan=null;
        for(let p=up(el),h1=0; p&&p!==document.body&&p!==document.documentElement&&h1<64; p=up(p),h1++){
          if(hors(p) && p.querySelectorAll('input,button,select,textarea,a[href],[role=checkbox],[role=radio],[role=option]').length>=3) pan=p;
        }
        if(!pan) return null;
        const vu=(x)=>{ const r=x.getBoundingClientRect(); return r.width>0&&r.height>0&&!hors(x)&&getComputedStyle(x).visibility==='visible'; };
        const ids=[]; for(let p=el,h2=0; p&&p!==document.body&&h2<64; p=up(p),h2++){ if(p.id) ids.push(p.id); if(p===pan) break; }
        for(const id of ids){
          const o=[...document.querySelectorAll('[aria-controls]')].find((b)=>(b.getAttribute('aria-controls')||'').split(/\\s+/).indexOf(id)>=0 && vu(b) && b.getAttribute('aria-expanded')!=='true' && !pan.contains(b));
          if(o) return o;
        }
        return 'panneau';
      }`,
    })) as { result?: { objectId?: string; subtype?: string; value?: unknown } };
    if (r?.result?.value === 'panneau') return { ouvreur: null, nom: '' };
    oid = r?.result?.objectId;
    if (!oid || r.result?.subtype === 'null') return null;
    const d = (await host.via(sess)('DOM.describeNode', { objectId: oid })) as { node?: { backendNodeId?: number } };
    const nom = (await host
      .via(sess)('Runtime.callFunctionOn', {
        objectId: oid,
        returnByValue: true,
        functionDeclaration:
          "function(){return (this.getAttribute('aria-label')||this.innerText||this.value||'').replace(/\\s+/g,' ').trim().slice(0,40);}",
      })
      .catch(() => null)) as { result?: { value?: string } } | null;
    const b = d?.node?.backendNodeId;
    return typeof b === 'number' ? { ouvreur: b, nom: String(nom?.result?.value ?? '') } : { ouvreur: null, nom: '' };
  } catch {
    return null;
  } finally {
    if (oid) void host.via(sess)('Runtime.releaseObject', { objectId: oid }).catch(() => {});
    if (objectId) void host.via(sess)('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

/** Proprioception au point de contact : lit l'état DOM complet d'un contrôle en UN appel CDP (Light/Shadow/OOPIF). */
export async function readControlContactState(host: CdpHost, ref: NodeRef): Promise<ContactNodeState | null> {
  const { backendId: backend, sessionId: sess } = _h(ref);
  const fn = `function(){
    const raw = this;
    if (!raw || !raw.isConnected) return null;
    const root = (raw.getRootNode && raw.getRootNode()) || document;
    const byId = (id) => (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
    const ctrl = (raw.tagName === 'LABEL' && raw.control) ? raw.control
      : (raw.tagName === 'LABEL' && raw.getAttribute('for') && byId(raw.getAttribute('for'))) ? byId(raw.getAttribute('for'))
      : raw;
    const clean = (t) => String(t || '').replace(/[\\s\\u00a0\\u202f]+/g, ' ').trim();
    let labelledBy = '';
    const lb = ctrl.getAttribute && ctrl.getAttribute('aria-labelledby');
    if (lb) labelledBy = lb.trim().split(/\\s+/).map(id => { const n = byId(id); return n ? clean(n.textContent) : ''; }).filter(Boolean).join(' ');
    let labelFor = '';
    if (ctrl.labels && ctrl.labels.length) labelFor = [...ctrl.labels].map(l => clean(l.textContent)).filter(Boolean).join(' ');
    const ariaLabel = clean(ctrl.getAttribute && ctrl.getAttribute('aria-label'));
    const title = clean(ctrl.getAttribute && ctrl.getAttribute('title'));
    const ph = clean(ctrl.getAttribute && ctrl.getAttribute('placeholder'));
    const ownTxt = clean(ctrl.innerText || ctrl.textContent);
    const tag = ctrl.tagName || '';
    const isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const computedName = (isField
      ? (labelledBy || ariaLabel || labelFor || title || ph || '')
      : (labelledBy || ariaLabel || ownTxt || title || '')
    ).slice(0, 320);
    let selVal = '', selTxt = '';
    if (tag === 'SELECT') {
      selVal = String(ctrl.value || '');
      const o = ctrl.selectedOptions && ctrl.selectedOptions[0];
      selTxt = o ? clean(o.textContent || o.label || o.value) : selVal;
    }
    let checked = null;
    if (typeof ctrl.checked === 'boolean' && (tag === 'INPUT' && (ctrl.type === 'checkbox' || ctrl.type === 'radio'))) {
      checked = ctrl.checked;
    } else {
      const ac = ctrl.getAttribute && ctrl.getAttribute('aria-checked');
      if (ac === 'true') checked = true; else if (ac === 'false') checked = false;
    }
    const ae = ctrl.getAttribute && ctrl.getAttribute('aria-expanded');
    const ap = ctrl.getAttribute && ctrl.getAttribute('aria-pressed');
    const indeterminate = ctrl.indeterminate === true ||
      ctrl.getAttribute?.('aria-checked') === 'mixed' || ap === 'mixed';
    const asel = ctrl.getAttribute && ctrl.getAttribute('aria-selected');
    let act = document.activeElement;
    while (act && act.shadowRoot && act.shadowRoot.activeElement) act = act.shadowRoot.activeElement;
    const val = tag === 'SELECT' ? (selTxt || selVal)
      : ('value' in ctrl && typeof ctrl.value === 'string') ? ctrl.value
      : ctrl.isContentEditable ? String(ctrl.innerText ?? ctrl.textContent ?? '')
      : '';
    return {
      connected: true,
      tag,
      inputType: String(ctrl.type || '').toLowerCase(),
      role: String((ctrl.getAttribute && ctrl.getAttribute('role')) || '').toLowerCase(),
      domName: String((ctrl.getAttribute && ctrl.getAttribute('name')) || ''),
      domId: String(ctrl.id || ''),
      value: val,
      selectedValue: selVal,
      selectedText: selTxt,
      checked: indeterminate ? null : checked,
      ...(indeterminate ? { indeterminate: true } : {}),
      selected: asel === 'true' ? true : asel === 'false' ? false : null,
      expanded: ae === 'true' ? true : ae === 'false' ? false : null,
      pressed: indeterminate ? null : ap === 'true' ? true : ap === 'false' ? false : null,
      disabled: Boolean(ctrl.disabled || (ctrl.getAttribute && ctrl.getAttribute('aria-disabled') === 'true')),
      readOnly: Boolean(ctrl.readOnly || (ctrl.getAttribute && ctrl.getAttribute('aria-readonly') === 'true')),
      required: Boolean(ctrl.required || (ctrl.getAttribute && ctrl.getAttribute('aria-required') === 'true')),
      invalid: Boolean((ctrl.getAttribute && ctrl.getAttribute('aria-invalid') === 'true') || (typeof ctrl.validity === 'object' && ctrl.validity && !ctrl.validity.valid && ctrl.validationMessage)),
      validationMessage: String(ctrl.validationMessage || ''),
      isContentEditable: Boolean(ctrl.isContentEditable),
      focused: act === ctrl || act === raw,
      ariaValuenow: String((ctrl.getAttribute && ctrl.getAttribute('aria-valuenow')) || ''),
      ariaValuetext: String((ctrl.getAttribute && ctrl.getAttribute('aria-valuetext')) || ''),
      computedName,
      textContent: ownTxt.slice(0, 240),
    };
  }`;
  const v = await callOnNode(host, backend, fn, sess).catch(() => null);
  return v && typeof v === 'object' ? (v as ContactNodeState) : null;
}
