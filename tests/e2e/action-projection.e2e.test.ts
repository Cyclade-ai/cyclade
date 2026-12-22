import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CycladeBrowser } from '@cyclade/engine';

const focus = 'Store 179 level';
const panel = `<!doctype html><meta charset="utf-8"><title>Stock</title>
<style>body,input,button,select{font:15px Arial}section{display:grid;grid-template-columns:repeat(5,1fr);gap:4px}
label{line-height:30px;white-space:nowrap}input:not([type=checkbox]){width:44px}</style>
<button id="check">Check levels</button><button id="slow">Check later</button>
<label>Region <select><option>North</option><option>South</option></select></label>
<label>Notify <input type="checkbox"></label>
<section>${Array.from({ length: 80 }, (_, i) =>
  `<label>Store ${100 + i} level <input id="f${i}" value="${i === 17 ? 'hidden-id' : '6'}"></label>`).join('')}</section>
<p id="issue" hidden>Minimum is 3</p><p id="result" hidden>Stock checked</p>
<p>private-echo</p><p>later-mask</p>
<script>
  window.audit=[];
  const log = event => { audit.push(event);fetch('/event/'+event); };
  function complete() {
    f72.setAttribute('aria-invalid','true');
    f72.setAttribute('aria-errormessage','issue');
    issue.hidden=false;result.hidden=false;
  }
  check.onclick=()=>{log('check');complete()};
  slow.onclick=()=>{log('slow');setTimeout(complete,600)};
  document.onchange=e=>log(e.target.id || e.target.tagName);
  document.onkeydown=e=>{if(e.key==='Escape')log('escape')};
</script>`;

test('one projection after the action', { timeout: 60000 }, async t => {
  const events: string[] = [];
  const server = createServer((q,s) => {
    if (q.url?.startsWith('/event/')) { events.push(q.url); s.writeHead(204).end(); return; }
    s.setHeader('content-type','text/html;charset=utf-8');
    s.end(panel);
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const contains = (text: string, label: string, budget=1200) => {
    assert.ok(text.length<=budget, 'oversize '+text.length);
    assert.ok(text.includes('"'+label+'"'), text);
  };
  await t.test('a successful SDK gesture keeps the result, reason, changed field and next handle together', async () => {
    const initial = await page.goto(url);
    assert.ok(initial.view1d.text.length>2400);
    const r = await page.click('Check levels', { focus, until:'Stock checked' });
    assert.equal(r.until?.status,'visible');
    assert.equal(r.until?.reads,0);
    assert.equal(page.view1d,r.view1d);
    contains(r.view1d.text,focus);
    contains(r.view1d.text,'Store 172 level');
    assert.match(r.view1d.text,/Stock checked/);
    assert.match(r.view1d.text,/Minimum is 3/);
    assert.match(r.view1d.text,/ERROR_APPEARED/);
    const handle = r.view1d.text.match(/\[(@\d+) [^\]]*?"Store 179 level"/)?.[1];
    assert.ok(handle);
    const next = await page.type(handle,'K',{focus:'Store 127 level',maxChars:1400});
    assert.ok(next.ok);
    contains(next.view1d.text,'Store 127 level',1400);
    assert.match(next.view1d.text,/"Store 179 level" = "K"/);
    assert.deepEqual(await page.evaluate('[f79.value,f78.value,audit]'), ['K','6',['check','f79']]);
  });
  await t.test('local reformatting does not recapture, scroll, focus the page or drop masks', async () => {
    const p = await browser.newPage();
    assert.equal(p.projectLast({ focus }),null);
    const initial = await p.goto(url);
    const id = initial.world.nodes.find(n => n.atom.domId==='f17')!.atom.backendId;
    const taintedBackendIds = new Set([id]), taintedValues = new Set(['private-echo']);
    const { world,view1d } = await p.observe({taintedBackendIds,taintedValues});
    taintedValues.clear();taintedBackendIds.clear();
    p.registerTaintedSecret('later-mask');
    await p.evaluate("document.getElementById('f17').focus();document.title='different-title'");
    const local = p.projectLast({focus:'Store 117 level',maxChars:12000});
    assert.ok(local);
    assert.match(local.text,/Store 117 level/);
    assert.doesNotMatch(local.text,/private-echo|hidden-id|later-mask|different-title/);
    assert.equal(p.world,world);
    assert.equal(p.view1d,view1d);
    assert.deepEqual(await p.evaluate('[document.activeElement.id,scrollY,audit]'),['f17',0,[]]);
    await p.close();
    assert.equal(p.projectLast({focus}),null);
  });
  await t.test('invalid presentation cannot dispatch a gesture, alter a receipt or bypass a guard', async () => {
    await page.goto(url);
    for(const bad of [{focus:' '},{focus:'x'.repeat(161)},{maxChars:1199},{maxChars:Infinity}]) {
      await assert.rejects(page.click('Check levels',bad),TypeError);
    }
    await assert.rejects(page.click('Check levels',{focus,until:{text:'Stock checked'}}),TypeError);
    assert.deepEqual(await page.evaluate('audit'),[]);
  });
  await t.test('a timeout or a pre-existing result keeps the recovery view and never repeats the click', async () => {
    await page.goto(url);
    const prior = await page.click('Check levels',{focus,until:'private-echo'});
    assert.equal(prior.until?.status,'already_visible');
    assert.ok(prior.view1d.text.length>1200);
    const timed = await page.click('Check levels',{focus,until:'Unknown result',untilTimeoutMs:80});
    assert.equal(timed.ok,false);
    assert.equal(timed.until?.status,'timeout');
    assert.ok(timed.view1d.text.length>1200);
    assert.deepEqual(await page.evaluate('audit'),['check','check']);
  });
  const path = '../../packages/mcp-server/cyclade-mcp.mjs';
  const {createCycladeMcpController,TOOLS}=await import(path);
  const mcp = createCycladeMcpController({ allowLocalhost:true });
  t.after(() => mcp.close());
  await t.test('MCP advertises and validates the five action tools before side effects', async () => {
    assert.ok(JSON.stringify(TOOLS).length<=6000);
    const actions = ['click','type','select','toggle','press'];
    for (const name of actions) {
      const props = TOOLS.find((tool:{name:string})=>tool.name===name).inputSchema.properties;
      assert.equal(props.focus?.type,'string',name);
    }
    await mcp.callTool('goto',{url});
    const count=events.length;
    for(const args of [{focus:1},{focus:null},{focus:''},{focus:'x'.repeat(161)},{focus,until:{text:'Stock checked'}},
      {max_chars:1199},{max_chars:28001},{max_chars:1200.5}]){
      const r=await mcp.callTool('click',{target:'Check levels',...args});
      assert.ok(r.isError);
      assert.doesNotMatch(r.content[0].text,/Store|Stock|private-echo/);
    }
    const invalid=await mcp.callTool('type',{fields:[],focus});
    assert.ok(invalid.isError);
    assert.equal(events.length,count);
  });
  await t.test('MCP uses the last matching observation after delayed text and exposes actionable handles', async () => {
    await mcp.callTool('goto',{url});
    const count=events.length;
    const checked=await mcp.callTool('click',{target:'Check later',focus,until:'Stock checked'});
    assert.equal(checked.isError,false,checked.content[0].text);
    assert.equal(checked._meta.cyclade.until_status,'visible');
    const text=checked.content[0].text;
    assert.match(text,/Check later/);
    assert.match(text,/Stock checked/);
    assert.match(text,/Minimum is 3/);
    contains(text,focus,1220);
    const handle=text.match(/\[(@\d+) [^\]]*?"Store 179 level"/)?.[1];
    assert.ok(handle);
    for(const [name,args,needle] of [
      ['type',{target:handle,text:'K',focus:'Region'},'Region'],
      ['select',{target:'Region',option:'South',focus:'Notify'},'Notify'],
      ['toggle',{target:'Notify',checked:true,focus},focus],
      ['press',{key:'Escape',focus:'Store 176 level'},'Store 176 level'],
    ] as const) {
      const r=await mcp.callTool(name,args);
      assert.equal(r.isError,false,r.content[0].text);
      contains(r.content[0].text,needle);
      assert.match(r.content[0].text,/Minimum is 3/);
    }
    assert.deepEqual(events.slice(count),['/event/slow','/event/f79','/event/SELECT','/event/INPUT','/event/escape']);
  });
  await t.test('failed action keeps the ordinary recovery view and structured verification stays opaque', async () => {
    await mcp.callTool('goto',{url});
    const failed=await mcp.callTool('select',{target:'Region',option:'Nowhere',focus});
    assert.equal(failed.isError,true);
    assert.match(failed.content[0].text,/ACTION_FAILED/);
    assert.ok(failed.content[0].text.length>1200);
    const receipt=await mcp.callTool('click',{target:'Check levels',until:{text:'Stock checked'}});
    assert.equal(receipt.isError,false,receipt.content[0].text);
    assert.doesNotMatch(receipt.content[0].text,/Store|Stock|private-echo|\[@/);
  });
});
