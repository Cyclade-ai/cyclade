/** Compare the installed weights in isolated processes, using identical local page captures. */
import { CycladeBrowser, Cyclade1OnnxEngine, buildCyclade1InputsFromGestalt } from '@cyclade/engine';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { serialize, deserialize } from 'node:v8';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [dir, provider, threads] = process.argv.slice(2);
const heads = {role40Probs:40, scene12Probs:12, causal8Probs:8, region8Probs:8, edge10Probs:10, delta8Probs:8};
function decisions(out) {
  const values = [];
  for (const [k,size] of Object.entries(heads)) {
    const data = out[k];
    for (let i=0; i<data.length; i+=size) {
      let best = 0;
      for (let j=0; j<size; j++) {
        if (!Number.isFinite(data[i+j])) throw Error('Nonfinite output');
        if (data[i+j] > data[i+best]) best = j;
      }
      values.push(best);
    }
  }
  return values;
}
async function bench() {
  const inputs = deserialize(readFileSync(join(dir,'inputs.bin')));
  const start = performance.now();
  const engine = await Cyclade1OnnxEngine.load({strictVocab:true,threads:Number(threads),
    onnxSessionOptions:{executionProviders:provider==='cpu'?['cpu']:[provider,'cpu']}});
  try {
    const loadMs = Math.round(performance.now()-start);
    const results = [];
    for (const inp of inputs) {
      const expected = join(dir,'baseline-'+inp.numNodes);
      const actual = decisions(await engine.infer(inp));
      if (provider === 'cpu' && threads === '4') writeFileSync(expected,serialize(actual));
      const reference = deserialize(readFileSync(expected));
      if (reference.length !== actual.length) throw Error('Output size mismatch');
      const ms = [];
      for (let i=0; i<17; i++) {
        const t = performance.now();
        await engine.infer(inp);
        if (i>=2) ms.push(performance.now()-t);
      }
      ms.sort((a,b)=>a-b);
      results.push({nodes:inp.numNodes,medianMs:+ms[7].toFixed(2),maxMs:+ms.at(-1).toFixed(2),
        decisions:actual.length,changed:actual.filter((v,i)=>v!==reference[i]).length});
    }
    console.log(JSON.stringify({provider,threads:+threads,loadMs,results}));
  } finally { await engine.dispose(); }
}
async function capture(folder) {
  const server = createServer((req,res)=>{
    const rows = Number(req.url.slice(1)) || 1;
    res.end('<!doctype html><h1>Invoices</h1><label>Filter <input type=search></label>' +
      Array.from({length:rows},(_,i)=>'<div>Account '+i+'<button>View invoice '+i+'</button></div>').join(''));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    browser = await CycladeBrowser.launch({allowLocalhost:true});
    const page = await browser.newPage();
    const inputs = [];
    for (const size of [5,48,140]) {
      const {world:{retina:r}} = await page.goto('http://127.0.0.1:'+server.address().port+'/'+size);
      inputs.push(buildCyclade1InputsFromGestalt(r.champ,r.graphe,r.tensors,r.url,{liveProbe:r.liveProbe,cropBatch:r.cropBatch}));
    }
    writeFileSync(join(folder,'inputs.bin'),serialize(inputs));
  } finally { await browser?.close(); server.close(); }
}

if (provider) await bench();
else {
  const folder = mkdtempSync(join(tmpdir(),'cyclade-ort-'));
  try {
    await capture(folder);
    const runs = [];
    for (const [backend,n] of [['cpu',4],['cpu',1],['cpu',2],['cpu',8],['coreml',4],['webgpu',4]]) {
      const child = spawnSync(process.execPath,[fileURLToPath(import.meta.url),folder,backend,String(n)],
        {timeout:90000,killSignal:'SIGKILL',encoding:'utf8',maxBuffer:8*1024*1024});
      const line = child.stdout?.trim().split('\n').at(-1);
      const warnings = child.stderr?.split('\n').filter(l=>/partition|fallback|not supported|not available|not found|Error:/.test(l)).slice(0,4);
      const result = child.status === 0 ? JSON.parse(line) : {provider:backend,failed:true,signal:child.signal};
      runs.push({...result,warnings});
      console.error(backend,n,child.status,child.stderr?.slice(-700));
    }
    console.log(JSON.stringify({date:new Date(),runs},null,2));
    if (runs[0].failed) process.exitCode = 1;
  } finally { rmSync(folder,{recursive:true,force:true}); }
}
