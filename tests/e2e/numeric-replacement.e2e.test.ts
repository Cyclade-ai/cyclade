import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CycladeBrowser } from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8"><div id="mount"></div><script>
  const [layout,mode]=location.pathname.slice(1).split('/');
  const root=layout==='shadow'?mount.attachShadow({mode:'open'}):mount;
  root.innerHTML='<form><label for="q">Stock</label><input id="q" type="number" step="any" value="173"><input id="n" value="other"></form>';
  const f=root.querySelector('#q'), n=root.querySelector('#n');
  if(layout==='text') f.type='text';
  const events=[];
  window.read=()=>[f.value,n.value,events];
  window.enter=[];
  root.addEventListener('keydown',e=>{ if(e.key==='Enter'){ enter.push(e.target.id);e.preventDefault() } });
  f.form.onsubmit=e=>{e.preventDefault();events.push('submit')};
  f.onfocus=()=>{ if(mode==='escape') n.focus() };
  f.onbeforeinput=e=>{
    events.push('before:'+e.data);
    if(mode==='veto') e.preventDefault();
    if(mode==='redirect') n.focus();
    if(mode==='disable') f.readOnly=true;
    if(mode==='replace') f.replaceWith(f.cloneNode(true));
    if(mode==='revise') f.value='36';
    if(mode==='declare') f.setAttribute('hx-post','/write');
  };
  f.oninput=e=>{
    events.push('input:'+f.value+':'+e.isTrusted);
    if(mode==='revert') f.value='173';
    if(mode==='later') setTimeout(()=>f.value='199',45);
    if(mode==='next') n.focus();
  };
  f.onchange=e=>events.push('change:'+f.value+':'+e.isTrusted);
  f.onblur=()=>{ if(mode==='blur') f.value='235' };
</script>`;

test('one numerical edit, no fallback on refusal', {timeout: 60000}, async t => {
  const server = createServer((q,s) => {
    s.setHeader('content-type','text/html;charset=utf-8');
    s.end(q.url === '/frame/edit' ? '<iframe src="/native/edit"></iframe>' : fixture);
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const browser = await CycladeBrowser.launch({ allowLocalhost:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const open = (path: string) => page.goto('http://127.0.0.1:'+addr.port+'/'+path);
  for (const [layout, value] of [['native','-27.52'],['shadow','1e-2'],['frame','008'],['native','']]) {
    await t.test(layout+' replaces 173 with '+JSON.stringify(value),async () => {
      await open(layout+'/edit');
      const r = await page.type('Stock',value,{strict:true});
      assert.ok(r.ok,r.blocked);
      const state = await page.evaluate(layout==='frame'?'frames[0].read()':'read()');
      assert.deepEqual(state,[value,'other',['before:'+value,'input:'+value+':true','change:'+value+':true']]);
    });
  }
  await t.test('defer change until blur and preserve an identical value',async () => {
    await open('shadow/edit');
    assert.ok((await page.type('Stock','173')).ok);
    assert.deepEqual(await page.evaluate('read()'),['173','other',[]]);
    assert.ok((await page.type('Stock','24',{blur:false})).ok);
    const expected = ['before:24','input:24:true'];
    assert.deepEqual(await page.evaluate('read()'),['24','other',expected]);
    assert.deepEqual(await page.evaluate('(f.blur(),read())'),['24','other',[...expected,'change:24:true']]);
  });
  await t.test('invalid literals leave the original intact',async () => {
    await open('native/edit');
    for (const value of ['3,14','1r3','12\n3',' +7','1e999']) {
      const r = await page.type('Stock',value,{submit:false});
      assert.equal(r.ok,false,value);
      assert.deepEqual(await page.evaluate('read()'),['173','other',[]]);
    }
  });
  for (const mode of ['escape','veto','redirect','disable','replace','revise','declare','revert','blur','later']) {
    await t.test(mode+' cannot cause a second edit or false success',async () => {
      await open('shadow/'+mode);
      const r = await page.type('Stock','345',{submit:mode==='veto'});
      assert.equal(r.ok,false);
      assert.equal(r.value,'');
      const [value,next,events] = await page.evaluate('read()') as [string,string,string[]];
      assert.equal(value,({revise:'36',blur:'235',later:'199'} as Record<string,string>)[mode] ?? '173');
      assert.equal(next,'other');
      assert.equal(events.filter(x=>x.startsWith('input:')).length,['revert','blur','later'].includes(mode)?1:0);
      assert.equal(events.includes('submit'),false);
    });
  }
  await t.test('focus transfer during an ordinary text focus also stops the edit',async () => {
    await open('text/escape');
    assert.equal((await page.type('Stock','345')).ok,false);
    assert.deepEqual(await page.evaluate('read()'),['173','other',[]]);
  });
  await t.test('only send an explicit Enter to the verified original field',async () => {
    for (const mode of ['edit','next','revert']) {
      await open('native/'+mode);
      const r = await page.type('Stock','345',{submit:true});
      assert.equal(r.ok,mode==='edit',mode);
      assert.deepEqual(await page.evaluate('enter'),mode==='edit'?['q']:[]);
    }
  });
});
