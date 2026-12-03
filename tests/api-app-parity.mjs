// Exercises the Worker’s normal HTTP routes with synthetic accounts and local Firebase emulators.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = process.env.FIRESTORE_EMULATOR_HOST, auth = process.env.FIREBASE_AUTH_EMULATOR_HOST;
for (const value of [host, auth]) assert.match(value || '', /^(127\.0\.0\.1|localhost):\d+$/, 'local emulator required');
const project = 'demo-parity-' + randomUUID().slice(0, 8);
const docs = 'http://' + host + '/v1/projects/' + project + '/databases/(default)/documents/';
const admin = { authorization: 'Bearer owner', 'content-type': 'application/json' };
const map = (obj, convert) => Object.fromEntries(Object.entries(obj).map(([k,v]) => [k, convert(v)]));
const enc = v => v === null ? {nullValue:null} : Array.isArray(v) ? {arrayValue:{values:v.map(enc)}} :
  typeof v === 'object' ? {mapValue:{fields:map(v,enc)}} : typeof v === 'boolean' ? {booleanValue:v} :
  typeof v === 'number' ? {integerValue:String(v)} : {stringValue:v};
const dec = v => 'mapValue' in v ? map(v.mapValue.fields || {},dec) : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) :
  'integerValue' in v ? Number(v.integerValue) : Object.values(v)[0];
async function seed(path, data) {
  const r = await fetch(docs + path, {method:'PATCH', headers:admin, body:JSON.stringify({fields:map(data,enc)})});
  assert.ok(r.ok, 'seed ' + path);
}
async function stored(path) {
  const r = await fetch(docs + path, {headers:admin});
  return r.status === 404 ? null : map((await r.json()).fields, dec);
}
async function user(name,role,more={}) {
  const id = name + '-' + project;
  const r = await fetch('http://' + auth + '/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=test', {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({postBody:new URLSearchParams({providerId:'google.com',
      id_token:JSON.stringify({sub:id,email:id+'@example.test',email_verified:true,name})}).toString(),requestUri:'http://localhost',returnSecureToken:true})});
  const identity = await r.json();
  assert.ok(r.ok, 'local test identity');
  await seed('users/' + identity.localId, {uid:identity.localId,displayName:name,role,status:'active',...more});
  return {uid:identity.localId, token:identity.idToken};
}
const [owner, staff, manager] = Array.from({length:3}, () => 'qa-' + randomUUID());
const actors = ['actor-demo-owner', 'actor-demo-staff', 'user:parity-manager'];
const credentials = [owner,staff,manager].map((key,i) => ({id:'parity-'+i,sha256:createHash('sha256').update(key).digest('hex'),actors:[actors[i]]}));
const port = 18983, base = 'http://127.0.0.1:' + port;
assert.equal(await fetch(base+'/v1/health').then(()=>true,()=>false),false,'test port must be free');
const scratch = await mkdtemp(join(tmpdir(),'farm-api-parity-'));
const vars = {FIRESTORE_PROJECT_ID:project,FIRESTORE_EMULATOR_HOST:host,FIREBASE_AUTH_EMULATOR_HOST:auth,AUTH_EMULATOR_PROJECT:'demo-havat-ravve',
  API_CREDENTIALS:JSON.stringify(credentials),EMAIL_ENABLED:'false'};
const args = ['node_modules/wrangler/bin/wrangler.js','dev','--local','--config','api/wrangler.toml','--ip','127.0.0.1','--port',String(port),
  '--inspector-port','19983','--persist-to',scratch,'--show-interactive-dev-session=false','--log-level','error'];
for (const [k,v] of Object.entries(vars)) args.push('--var',k+':'+v);
const worker = spawn(process.execPath,args,{detached:true,stdio:'ignore',env:{...process.env,CI:'1',WRANGLER_SEND_METRICS:'false'}});
const headers = token => ({'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})});
async function call(path, token, body, expected=200, key=randomUUID(), options={}) {
  const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers(token),'idempotency-key':key,...options},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const json=await r.json().catch(()=>({}));
  assert.equal(r.status,expected,path + ' returned ' + r.status + ' ' + (json.error?.message || ''));
  return json.data;
}
const action = (name, who, data, status, key) => call('/v1/actions/'+name,who,data,status,key);
try {
  for (let i=0;i<100;i++) {
    if (await fetch(base+'/v1/health').then(r=>r.ok,()=>false)) break;
    assert.equal(worker.exitCode,null,'local Worker terminated'); await delay(200);
  }
  const catalog=await call('/v1/catalog');
  assert.ok(catalog.operations.some(o=>o.name==='workStations.retire') && catalog.accountEndpoints.some(o=>o.path==='/v1/account/push-device'));
  const opts = async origin => (await fetch(base+'/v1/files',{method:'OPTIONS',headers:{origin}})).headers.get('access-control-allow-origin');
  assert.equal(await opts('https://localhost'),'https://localhost');
  assert.equal(await opts('https://unrelated.example'),null);
  const guest=await user('Guest','guest',{phone:'',birthDate:'1990-06-01',fields:{dob:'1990-06-01',keep:'yes'},notes:'private'});
  const other=await user('Other','guest');
  await seed('settings/app',{registrationFields:[{id:'dob',label:'לידה',type:'date'},{id:'q1',type:'choice',options:['yes','no'],label:'שאלה'}]});
  const inquiryId=randomUUID();
  const inquiry={id:inquiryId,subject:'demo',message:'demo text',method:'app',reply:''};
  await call('/v1/contact',guest.token,inquiry,204);
  await call('/v1/contact',null,{...inquiry,id:randomUUID()},401);
  await action('contactInquiries.reply',owner,{contactId:'contact-'+inquiryId,text:'תשובת בדיקה'},201);
  assert.equal((await call('/v1/account/replies',guest.token)).items.length,1);
  assert.equal((await call('/v1/account/inquiries',other.token)).items.length,0);
  assert.equal((await call('/v1/contact-replies?contactId=contact-'+inquiryId,owner)).items.length,1);
  await call('/v1/contact-replies',staff,undefined,403);
  console.log('PASS public contact, authenticated threads, manager reply and reader isolation');

  await call('/v1/account/profile',guest.token,{uid:other.uid,displayName:'bad'},400);
  await call('/v1/account/profile',guest.token,{town:'חוות בדיקה',birthYear:1991,receipt:'email',questionId:'q1',answer:'yes',photoSource:'none'});
  const profile=await stored('users/'+guest.uid);
  assert.deepEqual(profile.fields,{keep:'yes',receiptPreference:'email',q1:'yes'}); assert.equal(profile.birthDate,''); assert.equal(profile.notes,'private');
  await call('/v1/account/profile',guest.token,{birthYear:2200},400);
  const picture = '/v1/files/avatar/' + guest.uid + '/' + 'a'.repeat(32) + '.jpg';
  const avatar = 'https://havat-ravve-api.meniviner.workers.dev' + picture;
  await call('/v1/account/profile',guest.token,{photoSource:'custom',photoUrl:avatar});
  assert.equal((await stored('users/'+guest.uid)).photo,avatar);
  await call('/v1/account/profile',other.token,{photoUrl:avatar},400);
  await call('/v1/account/profile',guest.token,{photoSource:'google'});
  await seed('users/synthetic-owner',{status:'active',role:'owner',displayName:'demo',notes:'private',push:{enabled:false}});
  const me=await action('me.updateProfile',owner,{displayName:'Changed'});
  assert.equal(me.record,undefined); assert.equal((await stored('users/synthetic-owner')).displayName,'Changed');

  await call('/v1/account/push-device',null,{deviceId:'test-device',action:'remove'},401);
  const device='test-device', old='demo-token-'+randomUUID(), rotated='demo-token-'+randomUUID();
  await call('/v1/account/push-device',guest.token,{deviceId:device,action:'register',token:old});
  await call('/v1/account/push-device',guest.token,{deviceId:device,action:'refresh',token:rotated,previousToken:old});
  await call('/v1/account/push-device',guest.token,{deviceId:device,action:'refresh',token:old,previousToken:old},409);
  assert.equal((await stored('users/'+guest.uid)).push.devices[0].token,rotated);
  await call('/v1/account/push-device',guest.token,{deviceId:device,action:'remove'});
  assert.equal((await stored('users/'+guest.uid)).push.enabled,false);
  console.log('PASS own profile, legacy birth data and opt-in FCM registration, rotation and removal');

  await seed('users/parity-manager',{uid:'parity-manager',status:'active',role:'manager',displayName:'manager'});
  const invite={role:'staff',phone:'0500000000',name:'demo'}, invitationKey=randomUUID();
  const link=await action('teamLinks.create',owner,invite,201,invitationKey);
  assert.equal((await action('teamLinks.create',owner,invite,200,invitationKey)).code,link.code);
  const claimKey=randomUUID();
  await call('/v1/team-links/claim',guest.token,{code:link.code},200,claimKey);
  await call('/v1/team-links/claim',guest.token,{code:link.code},200,claimKey);
  await call('/v1/team-links/claim',other.token,{code:link.code},409);
  assert.equal((await stored('users/'+guest.uid)).role,'staff');
  const unused=await action('teamLinks.create',owner,invite,201);
  await action('teamLinks.cancel',owner,{code:unused.code}); assert.equal(await stored('team_links/'+unused.code),null);
  await action('teamLinks.create',staff,invite,403);
  await action('teamLinks.create',manager,{...invite,role:'owner'},403);
  const listed = await (await fetch(docs+'api_log?pageSize=200',{headers:admin})).json();
  const inviteAudit = (listed.documents || []).map(d=>map(d.fields,dec)).filter(d=>d.op==='teamLinks.create');
  assert.ok(inviteAudit.length>0);
  assert.ok(inviteAudit.every(d=>!d.body && !JSON.stringify(d).includes(link.code)));
  console.log('PASS team link creation, replay, one-use claim, permissions and cancellation');

  const event='a-event', item='regular', by={uid:'test',name:'test'};
  await seed('events/'+event,{title:'demo',end:'2099-02-01T20:00:00Z'});
  await seed('shopping/'+item,{title:'water',bought:false,updatedAt:'2020-01-01T00:00:00Z'});
  const created=await action('eventShopping.create',owner,{eventId:event,title:'water',qty:'2'},201);
  const eventItem=created.record.id, purchase={eventId:event,itemId:eventItem};
  await action('eventShopping.setBought',owner,{...purchase,bought:true,regularItemId:item});
  assert.equal((await stored('shopping/'+item)).bought,true);
  await action('eventShopping.setBought',owner,{...purchase,bought:false}); assert.equal((await stored('shopping/'+item)).bought,false);
  await action('eventShopping.setBought',owner,{...purchase,bought:true,regularItemId:item});
  await seed('shopping/'+item,{title:'water',bought:true,boughtAt:'newer',boughtBy:by});
  await action('eventShopping.setBought',owner,{...purchase,bought:false}); assert.equal((await stored('shopping/'+item)).boughtAt,'newer');
  for (const [id,paymentStatus,status] of [['due','pending','valid'],['claimed','claimed','valid'],['free','free','valid'],['old','pending','cancelled']])
    await seed('tickets/'+id,{orderId:'order',eventId:event,status,paymentStatus});
  assert.equal((await action('tickets.approveOrders',owner,{eventId:event,orderIds:['order']})).approvedTickets,2);
  assert.equal((await stored('tickets/free')).paymentStatus,'free'); assert.equal((await stored('tickets/old')).paymentStatus,'pending');
  console.log('PASS event shopping and guarded linked undo, bulk approval preserves free and cancelled tickets');

  const from='old-station', to='gate', col='events/'+event+'/staffing/';
  await seed(col+from,{station:'Old station',needed:1,people:[{uid:'uid1',name:'demo',hours:'12:00'}]});
  await seed('places/test-place',{name:'Test',lat:31,lng:34});
  await action('events.setStationLocation',owner,{eventId:event,station:to,placeId:'test-place'});
  await action('workStations.save',owner,{name:'Old station'},400);
  await action('workStations.save',owner,{stationId:from,previousName:'Old station',name:'Renamed'});
  assert.equal((await action('workStations.retire',owner,{stationId:from})).replacementRequired,true);
  for(let i=0;i<14;i++) await seed('events/historical-'+i,{closed:true,end:'2020-01-01T00:00:00Z'});
  const historical='events/historical-1/staffing/'+from;
  await seed(historical,{station:'Old station',people:[by]});
  const move=await action('workStations.retire',owner,{stationId:from,replacementId:to});
  assert.equal(move.done,false);
  assert.equal((await action('workStations.retire',owner,{stationId:from,replacementId:to})).done,true);
  const dest=await stored(col+to);
  assert.equal(dest.location.placeId,'test-place'); assert.equal(dest.people.length,1); assert.ok(await stored(historical));
  assert.equal(await stored(col+from),null);
  await action('events.setStationLocation',owner,{eventId:event,station:to,text:'ליד הכניסה'});
  await action('events.setStationLocation',owner,{eventId:event,station:to,clear:true});
  assert.equal((await stored(col+to)).location,undefined);
  console.log('PASS station creation, renaming, paged transfer, location and historical assignments');

  const vendor=await user('Vendor','vendor',{vendorId:'v'});
  await seed('vendors/v',{name:'Demo stall'}); await seed('events/'+event+'/vendors/v',{status:'confirmed'});
  const v=await call('/v1/vendor-requests',vendor.token,{eventId:event,kind:'water'});
  await action('vendorRequests.take',staff,{eventId:event,requestId:v.requestId});
  await action('vendorRequests.take',staff,{eventId:event,requestId:v.requestId,release:true});
  await call('/v1/vendor-requests/close',vendor.token,{eventId:event,requestId:v.requestId});
  await action('vendorRequests.take',staff,{eventId:event,requestId:v.requestId},409);
  await call('/v1/vendor-requests',other.token,{eventId:event,kind:'water'},403);
  console.log('PASS confirmed vendor, staff claim/release, closure and role isolation');
  console.log('Catalog',catalog.version,catalog.operations.length,'key operations and',catalog.accountEndpoints.length,'account/public endpoints');
} finally {
  try { process.kill(-worker.pid,'SIGTERM'); } catch {}
  await rm(scratch,{recursive:true,force:true});
}
