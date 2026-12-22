/** Loopback only. Real OpenID Connect provider and two relying parties, synthetic test identities. */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import Provider from 'oidc-provider';
import * as oidc from 'openid-client';
import { TOTP } from 'otpauth';
import { setTimeout as delay } from 'node:timers/promises';
import { CausalTraceBuffer, CycladeBrowser } from '@cyclade/engine';

const secret = () => randomBytes(24).toString('hex');
const identities = ['Alice', 'Bob'].map(name => ({name, password:secret(), otp:new TOTP(), logins:0, rejected:0}));
const servers = [];
async function origin() {
  const server = createServer();
  servers.push(server);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port;
  return {server,url,handle(fn){
    server.on('request',(req,res)=>{
      res.setHeader('Cache-Control','no-store');
      Promise.resolve(fn(req,res,new URL(req.url,url))).catch(error=>{
        console.error('Local fixture error',error.name,error.code);
        res.writeHead(500).end('Fixture failure');
      });
    });
  }};
}
function redirect(res,url) { res.writeHead(303,{location:String(url)}).end(); }
function ensure(ok,message) { if (!ok) throw Error(message); }
const checkForm = '<form method="post"><label>Verification code <input name="otp" autocomplete="one-time-code"></label><button>Verify</button></form>';
async function fixture() {
  const issuer = await origin();
  const apps = [];
  for (const id of ['Payroll','Projects']) apps.push({...await origin(),id,key:secret()});
  const provider = new Provider(issuer.url,{
    clients:apps.map(a=>({client_id:a.id,client_secret:a.key,redirect_uris:[a.url+'/callback'],
      response_types:['code'],grant_types:['authorization_code'],token_endpoint_auth_method:'client_secret_basic'})),
    jwks:{keys:[generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'jwk'})]},
    features:{devInteractions:{enabled:false}},
    ttl:{Interaction:600,Session:600,Grant:600,AccessToken:300,IdToken:300,AuthorizationCode:60},
    interactions:{url:(_ctx,interaction)=>'/step/'+interaction.uid},
    cookies:{keys:[secret()]},
    findAccount:async (_ctx,sub)=>({accountId:sub,claims:async()=>({sub})}),
  });
  const challenge = new Map();
  const dispatch = provider.callback();
  issuer.handle(async(req,res,here)=>{
    if (!here.pathname.startsWith('/step/')) return dispatch(req,res);
    const {uid,prompt,session,params,grantId} = await provider.interactionDetails(req,res);
    if(prompt.name==='consent') {
      // Only the two pre-authorized local fixtures request the openid scope.
      const grant = grantId ? await provider.Grant.find(grantId) :
        new provider.Grant({accountId:session.accountId,clientId:params.client_id});
      grant.addOIDCScope('openid');
      return provider.interactionFinished(req,res,{consent:{grantId:await grant.save()}},{mergeWithLastSubmission:true});
    }
    ensure(prompt.name==='login','Unexpected prompt');
    res.setHeader('Content-Type','text/html');
    if (req.method==='GET') return res.end('<h1>Staff login</h1><form method="post"><label>Employee <input name="employee"></label><label>Password <input name="pwd" type="password"></label><button>Log in</button></form>');
    let body='';
    for await(const part of req) body+=part;
    const fields = new URLSearchParams(body);
    if (!challenge.has(uid)) {
      const match = identities.find(a=>a.name===fields.get('employee') && a.password===fields.get('pwd'));
      if (!match) return res.writeHead(401).end('Invalid credentials');
      challenge.set(uid,match);
      return res.end(checkForm);
    }
    const user = challenge.get(uid);
    const token = fields.get('otp') || '';
    if (user.otp.validate({token,window:1})===null) {
      user.rejected++;
      return res.end('<p>Invalid code</p>'+checkForm);
    }
    user.logins++;
    challenge.delete(uid);
    return provider.interactionFinished(req,res,{login:{accountId:user.name,amr:['pwd','otp']}},{mergeWithLastSubmission:false});
  });

  for (const app of apps) {
    const config = await oidc.discovery(new URL(issuer.url),app.id,app.key,oidc.ClientSecretBasic(app.key),
      {execute:[oidc.allowInsecureRequests]});
    const pending = new Map();
    const sessions = new Map();
    // Expire only this relying party's local test session. Leave the other
    // application's live session untouched, even for the same subject.
    app.expire = subject => {
      const mine = [...sessions.values()].filter(s => s.subject === subject);
      ensure(mine.length === 1, 'Expected one active session');
      mine[0].expired = true;
    };
    const cookie = (req,name) => req.headers.cookie?.split('; ').find(s=>s.startsWith(name+'='))?.split('=')[1];
    app.handle(async(req,res,here)=>{
      if(here.pathname==='/callback') {
        const state = cookie(req,'state'+app.id);
        const checks = pending.get(state);
        pending.delete(state);
        ensure(checks,'No matching login request');
        const tokens = await oidc.authorizationCodeGrant(config,here,checks);
        const sub = tokens.claims()?.sub;
        ensure(identities.some(a=>a.name===sub),'Unknown test subject');
        const sid = secret();
        sessions.set(sid,{subject:sub,expired:false});
        res.setHeader('Set-Cookie',app.id+'='+sid+'; HttpOnly; SameSite=Lax; Path=/');
        return redirect(res,'/');
      }
      if(here.pathname!=='/') return res.writeHead(404).end();
      const session = sessions.get(cookie(req,app.id));
      if(session && !session.expired) return res.end('<h1>'+app.id+' workspace</h1><p>Signed in as '+session.subject+'</p>');
      if(session) sessions.delete(cookie(req,app.id));
      const state=oidc.randomState(), nonce=oidc.randomNonce(), verifier=oidc.randomPKCECodeVerifier();
      pending.set(state,{expectedState:state,expectedNonce:nonce,pkceCodeVerifier:verifier,idTokenExpected:true});
      res.setHeader('Set-Cookie','state'+app.id+'='+state+'; HttpOnly; SameSite=Lax; Path=/callback');
      redirect(res,oidc.buildAuthorizationUrl(config,{response_type:'code',redirect_uri:app.url+'/callback',
        scope:'openid',nonce,state,...(session ? {prompt:'login'} : {}),
        code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256'}));
    });
  }
  return {issuer,apps};
}

let browser;
try {
  const {issuer,apps} = await fixture();
  const origins = [issuer.url,...apps.map(a=>a.url)];
  const filtered = process.argv.includes('--http-policy');
  const reauth = process.argv.includes('--reauth');
  let submissions = 0;
  const httpPolicy = ({url,method}) => {
    const target = new URL(url);
    if (method === 'GET') return origins.includes(target.origin);
    if (method !== 'POST' || target.origin !== issuer.url || !/^\/step\/[\w-]+$/.test(target.pathname)) return false;
    submissions++;
    return true;
  };
  browser = await CycladeBrowser.launch({allowLocalhost:true,allowedLoopbackOrigins:origins,
    ...(filtered ? {httpPolicy} : {})});
  const trials = await Promise.allSettled(identities.map(async user=>{
    const trace = new CausalTraceBuffer(50);
    const ctx = await browser.newContext({trace,confirmCommit:true});
    try {
      const p = await ctx.newPage();
      const actions = [];
      const sensitive = [user.password];
      async function act(step,fn) {
        const start = Date.now();
        const result = await fn();
        actions.push({step,ms:Date.now()-start});
        ensure(result.ok,step+' failed');
        const view = result.view1d.text;
        const output = JSON.stringify([view,result.value,trace.list(),p.console(),p.networkJson()]);
        ensure(!sensitive.some(v=>output.includes(v)),step+' exposed a test credential');
        ensure(!identities.some(a=>a!==user && view.includes(a.name)),step+' mixed identities');
        return view;
      }
      const login = await act('login',()=>p.goto(apps[0].url));
      ensure(login.includes('Staff login'),'Login form missing');
      await act('employee',()=>p.type('Employee',user.name));
      const mfa=await act('password',()=>p.type('Password',user.password,{submit:true}));
      ensure(mfa.includes('Verification code'),'Missing second factor');
      let invalid = '314159';
      while (user.otp.validate({token:invalid,window:1})!==null) invalid = String(+invalid+1);
      sensitive.push(invalid);
      const rejected=await act('incorrect code',()=>p.type('Verification code',invalid,{submit:true}));
      ensure(rejected.includes('Invalid code'),'Expected rejection');
      const token=user.otp.generate();
      sensitive.push(token);
      const home=await act('second factor',()=>p.type('Verification code',token,{submit:true}));
      ensure(home.includes('Payroll workspace') && home.includes('Signed in as '+user.name),'First account missing');
      const second=await act('SSO',()=>p.goto(apps[1].url));
      ensure(second.includes('Projects workspace') && second.includes('Signed in as '+user.name),'SSO failed');
      ensure(user.logins===1 && user.rejected===1,'Unexpected authentication count');
      if (reauth) {
        apps[0].expire(user.name);
        const expired=await act('expired session',()=>p.goto(apps[0].url));
        ensure(expired.includes('Staff login') && !expired.includes('Payroll workspace'),'Stale session accepted');
        await act('employee again',()=>p.type('Employee',user.name));
        const again=await act('password again',()=>p.type('Password',user.password,{submit:true}));
        ensure(again.includes('Verification code'),'Second challenge missing');
        // Wait for a new TOTP interval instead of reusing a successful code.
        await delay(30_100-Date.now()%30_000);
        const fresh=user.otp.generate();
        ensure(fresh!==token,'Expected a new code');
        sensitive.push(fresh);
        const renewed=await act('new second factor',()=>p.type('Verification code',fresh,{submit:true}));
        ensure(renewed.includes('Payroll workspace') && renewed.includes('Signed in as '+user.name),'Reauthentication failed');
        const other=await act('other session',()=>p.goto(apps[1].url));
        ensure(other.includes('Projects workspace') && other.includes('Signed in as '+user.name),'Other session lost');
        ensure(user.logins===2 && user.rejected===1,'Unexpected reauthentication count');
      }
      return {actions,logins:user.logins,rejected:user.rejected};
    } finally { await ctx.close(); }
  }));
  for (const trial of trials) if (trial.status==='rejected') throw trial.reason;
  if (filtered) {
    const stats = browser.httpPolicyStats;
    ensure(submissions === (reauth ? 5 : 3) * identities.length && stats && !stats.blocked &&
      !stats.policyErrors && !stats.commandErrors, 'Unexpected HTTP policy decision during SSO');
  }
  console.log(JSON.stringify({date:new Date(),status:'passed',trials:trials.map(t=>t.value),
    ...(filtered ? {submissions,httpPolicy:browser.httpPolicyStats} : {})},null,2));
} finally {
  await browser?.close();
  for(const s of servers) { s.close(); s.closeAllConnections(); }
}
