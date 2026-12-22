/** Compare retained Node memory on the same JSON dashboard with independent browser profiles. */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Cyclade1OnnxEngine } from '@cyclade/engine';
import { createCycladeMcpController } from '../../packages/mcp-server/cyclade-mcp.mjs';
import { execFileSync } from 'node:child_process';
const share = process.argv.includes('--shared');
const count = 4;
const body = JSON.stringify(Array.from({length:4700},(_,i)=>({id:i,name:'Office '+i,verified:true,region:'Central',orders:[2,3,7]})));
const server = createServer((req,res)=>{
  if (req.url.startsWith('/data/')) {
    res.setHeader('content-type','application/json');
    res.end(body);
  } else res.end(`<!doctype html><h1>Loading orders</h1>
    <script>(async()=>{ for(let i=0;i<24;i++) {
      await (await fetch('/data/'+i)).json();
    }document.querySelector('h1').textContent="Dashboard ready" })()</script>`);
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const clients = [];
let engine;
try {
  if (share) engine = await Cyclade1OnnxEngine.load({strictVocab:true});
  for(let i=0;i<count;i++) clients.push(createCycladeMcpController({allowLocalhost:true,engine}));
  await Promise.all(clients.map(async c=>{
    let result=await c.callTool('goto',{url:'http://127.0.0.1:'+server.address().port});
    for(let n=0;n<10&&!result.content[0].text.includes('Dashboard ready');n++) result=await c.callTool('wait',{ms:500});
    if(!result.content[0].text.includes('Dashboard ready')) throw Error('Incomplete dashboard');
    const net=await c.callTool('network',{limit:1,max_body_chars:100});
    if(net.isError || !net.content[0].text.includes('/data/23')) throw Error('Missing capture');
  }));
  await new Promise(resolve=>setTimeout(resolve,300));
  if(!global.gc) throw Error('Use node --expose-gc');
  for(let i=0;i<3;i++) global.gc();
  const {rss,heapUsed,external} = process.memoryUsage();
  const ps = execFileSync('ps',['-axo','pid=,ppid=,rss='],{encoding:'utf8'}).trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number));
  const owned = new Set([process.pid]);
  for(let i=0;i<8;i++) for(const [id,parent] of ps) if(owned.has(parent)) owned.add(id);
  const tree = ps.reduce((s,[id,,kb])=>s+(owned.has(id)?kb*1024:0),0);
  const mib = n=>+(n/1048576).toFixed(1);
  console.log(JSON.stringify({share,count,bytesPerResponse:body.length,nodeRSS:mib(rss),heap:mib(heapUsed),external:mib(external),treeRSS:mib(tree)}));
} finally {
  await Promise.all(clients.map(c=>c.close()));
  await engine?.dispose();
  server.close();
}
