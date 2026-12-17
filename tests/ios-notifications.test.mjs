import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../supabase/functions/speakup-ios-notifications/index.ts',import.meta.url))],bundle:true,write:false,platform:'node',format:'cjs'});
const scope={module:{exports:{}},exports:{},console,crypto:webcrypto,Request,Response,URL,AbortSignal,TextEncoder,Uint8Array,btoa,atob,fetch,Deno:{serve:()=>{},env:{get:()=>''}}};
vm.runInNewContext(bundle.outputFiles[0].text,scope);
const now=Date.now(),json=(body,status=200)=>new Response(JSON.stringify(body),{status});
const notice=(extra={})=>({id:webcrypto.randomUUID(),title:'テスト',body:'クイズを追加しました。',category:'update',destination:'quiz',status:'draft',is_test:false,published_at:null,sent_count:0,failed_count:0,created_at:new Date(now).toISOString(),updated_at:new Date(now).toISOString(),...extra});
function fixture({admin=true,env={},devices=[],notices=[],apns=()=>json({})}={}){
 const tables={speakup_ios_devices:devices,speakup_ios_notices:notices,speakup_ios_deliveries:[],speakup_admins:admin?[{email:'owner@example.com'}]:[]},requests=[];
 const request=async(raw,init={})=>{
  const url=new URL(raw);requests.push({url,init});
  if(url.pathname==='/auth/v1/user')return json({email:'owner@example.com',email_confirmed_at:'2026-01-01'});
  if(url.hostname.endsWith('push.apple.com'))return apns(url,init);
  const table=tables[url.pathname.split('/').at(-1)];assert.ok(table,raw);
  const matches=row=>[...url.searchParams].every(([key,value])=>{
   if(['select','order','limit','offset','on_conflict'].includes(key))return true;
   if(value==='not.is.null')return row[key]!=null;
   if(value.startsWith('eq.'))return String(row[key])===value.slice(3);
   if(value.startsWith('lt.'))return String(row[key])<value.slice(3);
   return true;
  });
  if(init.method==='POST'){
   const data=JSON.parse(init.body);let row=url.searchParams.has('on_conflict')?table.find(r=>r.notice_id===data.notice_id&&r.device_id===data.device_id):null;
   if(row)Object.assign(row,data);else{row=url.pathname.endsWith('speakup_ios_notices')?notice(data):{id:webcrypto.randomUUID(),...data};table.push(row);}return json([row]);
  }
  const rows=table.filter(matches);
  if(init.method==='PATCH'){rows.forEach(row=>Object.assign(row,JSON.parse(init.body)));return json(rows);}
  const columns=url.searchParams.get('select');return json(columns&&columns!=='*'?rows.map(row=>Object.fromEntries(columns.split(',').map(key=>[key,row[key]]))):rows);
 };
 const handler=scope.module.exports.createHandler({env:key=>({SUPABASE_URL:'https://db.example',SUPABASE_SERVICE_ROLE_KEY:'test',SUPABASE_ANON_KEY:'public',...env})[key],fetch:request,now:()=>now});
 const post=async(body,token='valid')=>{const r=await handler(new Request('https://edge.example',{method:'POST',headers:token?{authorization:`Bearer ${token}`}:{},body:JSON.stringify(body)}));return {status:r.status,body:await r.json()};};
 return {post,tables,requests};
}
test('unauthenticated and non-admin users cannot read or publish admin data',async()=>{
 const f=fixture();for(const action of ['dashboard','save','publish','send'])assert.equal((await f.post({action},null)).status,401);assert.equal(f.requests.length,0);
 assert.equal((await fixture({admin:false}).post({action:'save',isAdmin:true,email:'owner@example.com'})).status,403);
});
test('feed excludes drafts and tests, and never exposes author identity',async()=>{
 const f=fixture({notices:[notice(),notice({published_at:new Date(now).toISOString()}),notice({is_test:true,published_at:new Date(now).toISOString()})]});
 const r=await f.post({action:'feed'},null);assert.equal(r.body.announcements.length,1);assert.equal(r.body.announcements[0].created_by,undefined);
});
test('draft does not publish; explicit publication appears in feed exactly once',async()=>{
 const f=fixture();const saved=await f.post({action:'save',title:'Hi',body:'Hello',category:'notice',destination:'home'});assert.equal(saved.status,200);
 const id=saved.body.announcement.id;assert.equal(saved.body.announcement.status,'draft');assert.equal((await f.post({action:'feed'},null)).body.announcements.length,0);
 assert.equal((await f.post({action:'publish',id})).status,200);assert.equal((await f.post({action:'feed'},null)).body.announcements.length,1);assert.equal((await f.post({action:'publish',id})).status,409);
});
test('rejects empty or oversized text, external destinations and missing test recipient',async()=>{
 const f=fixture(),valid={action:'save',title:'Hi',body:'Hello',category:'notice',destination:'home'};
 for(const extra of [{title:' '},{body:'a'.repeat(501)},{title:'a'.repeat(81)},{destination:'https://evil.example'},{isTest:true},{category:'unsafe'}])assert.equal((await f.post({...valid,...extra})).status,400);
});
test('missing Apple credentials never claim or send a notice',async()=>{
 const n=notice(),f=fixture({notices:[n]});assert.equal((await f.post({action:'send',id:n.id})).status,503);assert.equal(n.status,'draft');
});
test('only device owner can replace or disable its token',async()=>{
 const f=fixture(),id=webcrypto.randomUUID(),secret='ab'.repeat(32),payload={action:'register',deviceId:id,deviceSecret:secret,token:'12'.repeat(32),environment:'sandbox'};
 assert.equal((await f.post(payload,null)).status,200);assert.equal((await f.post({...payload,deviceSecret:'cd'.repeat(32)},null)).status,403);
 assert.equal((await f.post({action:'unregister',deviceId:id,deviceSecret:'cd'.repeat(32)},null)).status,403);
 assert.equal((await f.post({action:'unregister',deviceId:id,deviceSecret:secret},null)).status,200);assert.equal(f.tables.speakup_ios_devices[0].enabled,false);
});
test('dashboard returns no device token or registration proof',async()=>{
 const f=fixture({devices:[{id:webcrypto.randomUUID(),enabled:true,token:'private',secret_hash:'secret',name:'iPhone',environment:'sandbox'}]});const r=await f.post({action:'dashboard'});
 assert.equal(r.body.devices.length,1);assert.equal(r.body.devices[0].token,undefined);assert.equal(r.body.devices[0].secret_hash,undefined);
});
test('APNs request uses verifiable ES256, correct environment, failure tracking and duplicate-free retry',async()=>{
 const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const key=Buffer.from(await webcrypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64');
 const env={APNS_KEY_ID:'TESTKEY123',APNS_TEAM_ID:'TESTTEAM12',APNS_PRIVATE_KEY:`-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`};
 const a={id:webcrypto.randomUUID(),token:'a'.repeat(64),environment:'sandbox',enabled:true},b={id:webcrypto.randomUUID(),token:'b'.repeat(64),environment:'production',enabled:true};
 const n=notice(),sent=[];let fail=true;
 const f=fixture({env,devices:[a,b],notices:[n],apns:async(url,init)=>{
  sent.push(url);const parts=init.headers.authorization.slice(7).split('.');assert.equal(JSON.parse(Buffer.from(parts[0],'base64url')).kid,'TESTKEY123');
  assert.ok(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pair.publicKey,Buffer.from(parts[2],'base64url'),new TextEncoder().encode(parts.slice(0,2).join('.'))));
  assert.equal(init.headers['apns-topic'],'app.atsufumi.ikapa.eikaiwaios');assert.equal(init.headers['apns-collapse-id'],n.id);assert.equal(JSON.parse(init.body).announcementId,n.id);
  return url.hostname==='api.push.apple.com'&&fail?json({reason:'InternalServerError'},500):json({});
 }});
 const first=await f.post({action:'send',id:n.id});assert.equal(first.status,200);assert.equal(first.body.sent,1);assert.equal(first.body.failed,1);assert.equal(n.status,'partial');
 fail=false;const second=await f.post({action:'send',id:n.id});assert.equal(second.body.sent,2);assert.equal(second.body.failed,0);assert.equal(n.status,'sent');
 assert.equal(sent.filter(u=>u.hostname==='api.sandbox.push.apple.com').length,1);assert.equal((await f.post({action:'send',id:n.id})).status,409);
});
