// Run against a disposable emulator on debug build 9, with local Firebase auth/Firestore and Wrangler.
// The new debug APK must have been assembled with -PfarmOtaFixture=true. Only disposable keys are used.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { testOwner, webview } from './android-survey-recorder.mjs';

const app = 'com.menis10tec.havatravve', channel = 'android-ota-stable';
const serial=process.env.ANDROID_SERIAL;
assert.ok(serial && (/^emulator-\d+$/.test(serial) || serial === process.env.FARM_OTA_TEST_PHONE),'Select the disposable emulator or designated test phone.');
const adb=(...args)=>execFileSync('adb',['-s',serial,...args],{encoding:'utf8'}).trim();
const launch = () => adb('shell', 'am', 'start', '-n', app + '/.MainActivity');
const cold = () => { adb('shell', 'am', 'force-stop', app); launch(); };
const resume = async () => { adb('shell', 'input', 'keyevent', 'KEYCODE_HOME'); await delay(250); launch(); };
const waiting = async (fn, label, timeout = 18000) => {
  const end = Date.now() + timeout;
  do { if (await fn()) return; await delay(180); } while (Date.now() < end);
  throw Error('Timed out: ' + label);
};
const prefs = () => {
  const result = adb('shell', 'run-as', app, 'sh', '-c', "'cat shared_prefs/farm-ota-" + release.versionCode + ".xml 2>/dev/null || true'");
  return Object.fromEntries([...result.matchAll(/name="(seen|confirmed|trial|pending)" value="(\d+)"/g)].map(([,k,v]) => [k, Number(v)]));
};
const pack = (file, broken = false) => {
  execFileSync('python3', ['-c', [
    'import sys,zipfile,pathlib', 'root=pathlib.Path(".build/native")',
    'with zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED) as z:',
    ' if sys.argv[2]=="broken": z.writestr("index.html","<html><body>fixture missing readiness</body></html>")',
    ' else:',
    '  for p in sorted(root.rglob("*")):',
    '   if p.is_file(): z.write(p,p.relative_to(root))',
  ].join('\n'), file, broken ? 'broken' : 'healthy']);
  return readFileSync(file);
};
const signer = readFileSync('.build/ota-fixture.key');
const release = JSON.parse(execFileSync('unzip', ['-p', 'android/app/build/outputs/apk/debug/app-debug.apk', 'assets/farm-android-release.json']));
const scratch = mkdtempSync(join(tmpdir(), 'farm-ota-device-'));
const healthy = pack(join(scratch, 'healthy.zip')), broken = pack(join(scratch, 'broken.zip'), true);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const envelope = (fields, key = signer) => { const payload = JSON.stringify(fields); return { payload, signature: sign('sha256', Buffer.from(payload), key).toString('base64') }; };
const metadata = (revision, bytes, extra = {}) => ({ schema:2, app, channel, minNativeBuild:release.versionCode, contract:release.contract,
  revision, action:'install', sha256:hash(bytes), size:bytes.length, ...extra });
let manifest, asset = healthy, interrupt = false, gets = 0, fetches = 0, offset = 0;
const server = http.createServer((req, res) => {
  if (req.url === '/' + channel + '/current.json') {
    fetches++;
    if (!manifest) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(manifest)); return;
  }
  if (!req.url.startsWith('/' + channel + '/web-')) { res.writeHead(404).end(); return; }
  gets++;
  offset = Number(/^bytes=(\d+)-$/.exec(req.headers.range || '')?.[1] || 0);
  if (offset) { res.statusCode = 206; res.setHeader('Content-Range', 'bytes ' + offset + '-' + (asset.length-1) + '/' + asset.length); }
  res.setHeader('Content-Length',asset.length-offset);
  if (interrupt) {
    interrupt=false; res.write(asset.subarray(offset,offset+150000)); setTimeout(()=>res.destroy(),150); return;
  }
  res.end(asset.subarray(offset));
});
const fixture = (await build({stdin:{loader:'js',resolveDir:process.cwd(),contents:`
import {initializeApp} from 'firebase/app';
import {initializeAuth,indexedDBLocalPersistence,connectAuthEmulator,GoogleAuthProvider,signInWithCredential} from 'firebase/auth';
import {initializeFirestore,connectFirestoreEmulator,persistentLocalCache,disableNetwork,enableNetwork,doc,setDoc,getDocFromCache,getDocFromServer,waitForPendingWrites} from 'firebase/firestore';
const fb=initializeApp({apiKey:'test',projectId:'demo-havat-ravve',appId:'1:123:android:fixture'},'ota-upgrade-test');
const auth=initializeAuth(fb,{persistence:indexedDBLocalPersistence}); connectAuthEmulator(auth,'http://localhost:9099',{disableWarnings:true});
const db=initializeFirestore(fb,{localCache:persistentLocalCache()}); connectFirestoreEmulator(db,'localhost',8080);
const offline=disableNetwork(db); const ref=()=>doc(db,'users',auth.currentUser.uid);
const idbRequest=q=>new Promise((resolve,reject)=>{q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
window.otaProbe={
 async seed(){
   await auth.authStateReady(); await signInWithCredential(auth,GoogleAuthProvider.credential(JSON.stringify({sub:'farm-survey-owner',email:'farm-owner@example.test',email_verified:true,name:'בעלי החווה'})));
   await offline; await enableNetwork(db); const original=await getDocFromServer(ref()); await disableNetwork(db); localStorage.setItem('ota-probe','preserved'); void setDoc(ref(),{...original.data(),displayName:'OTA fixture'});
 },
 async state(){await auth.authStateReady(); await offline; if(!auth.currentUser)return {}; const cache=await idbRequest(indexedDB.open('firestore/ota-upgrade-test/demo-havat-ravve/main'));
   try { const writes=await idbRequest(cache.transaction('mutations').objectStore('mutations').getAll());
     const mine=writes.filter(w=>w.userId===auth.currentUser.uid).flatMap(w=>w.mutations);
     const value=mine.find(w=>w.update?.fields?.displayName?.stringValue==='OTA fixture')?.update.fields.displayName.stringValue;
     return {signedIn:auth.currentUser.email==='farm-owner@example.test',queued:!!value,value,storage:localStorage.getItem('ota-probe')};
   } finally {cache.close();}},
 async flush(){await enableNetwork(db); await waitForPendingWrites(db); const remote=await getDocFromServer(ref()); return remote.data()?.displayName==='OTA fixture' && !remote.metadata.hasPendingWrites;},
 async upload(){
   const canvas=document.createElement('canvas'); canvas.width=32;canvas.height=24;
   const data=canvas.toDataURL('image/jpeg',0.6).split(',')[1];
   const res=await Capacitor.Plugins.CapacitorHttp.post({url:'http://localhost:18765/v1/files?kind=task',headers:{authorization:'Bearer '+await auth.currentUser.getIdToken(),'content-type':'image/jpeg'},dataType:'file',data,responseType:'json'});
   return {status:res.status,size:res.data?.data?.size,type:res.data?.data?.type,error:res.data?.error?.code};
 }
};`},bundle:true,format:'iife',minify:true,write:false})).outputFiles[0].text;
async function probe(seed=false, finish=false) {
  const ui=await webview(adb);
  try {
    await ui.evaluate('if (!window.otaProbe) {' + fixture + '}');
    if (seed) await ui.evaluate('otaProbe.seed()');
    let state;
    await waiting(async()=>{try { state=await ui.evaluate('otaProbe.state()');return state.queued;} catch {return false;}},'persisted Firebase write');
    assert.deepEqual(state,{signedIn:true,queued:true,value:'OTA fixture',storage:'preserved'});
    if (finish) {
      const response=await ui.evaluate('otaProbe.upload()'); assert.equal(response.status,201,JSON.stringify(response)); assert.equal(response.type,'image/jpeg'); assert.ok(response.size>100);
      assert.equal(await ui.evaluate('otaProbe.flush()'),true);
    }
  } finally { ui.close(); }
}
try {
  assert.match(adb('shell','dumpsys','package',app),/versionCode=9\b/);
  assert.ok(adb('shell','run-as',app,'id').includes('uid='),'Use the debug fixture only');
  const user = await testOwner();
  // Use a profile that can be updated under the current self-edit rules.
  const now=new Date().toISOString();
  const values={uid:user.localId,email:'farm-owner@example.test',displayName:'Before OTA',phone:'0500000000',role:'owner',status:'active',
    createdAt:now,updatedAt:now,acceptedTermsAt:now};
  const fields=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,{stringValue:v}]));
  fields.customerNumber={integerValue:'9001'};
  const seed=await fetch('http://127.0.0.1:8080/v1/projects/demo-havat-ravve/databases/(default)/documents/users/'+user.localId,
    {method:'PATCH',headers:{authorization:'Bearer owner','content-type':'application/json'},body:JSON.stringify({fields})});
  assert.equal(seed.status,200);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  adb('reverse','tcp:18764','tcp:'+server.address().port);
  for (const port of [18765,8080,9099]) adb('reverse','tcp:'+port,'tcp:'+port);
  await probe(true);
  // Android may stop the old WebView during package replacement. Prove the fixture
  // reached persistent storage before starting the upgrade.
  adb('shell','input','keyevent','KEYCODE_HOME'); await delay(5500); cold(); await probe();
  console.log('PASS build 9 persisted a local Firebase sign-in and pending Firestore write');
  adb('install','-r',resolve('android/app/build/outputs/apk/debug/app-debug.apk')); launch();
  await probe();
  await waiting(()=>fetches>0,'initial native check');
  console.log('PASS upgrade in place 9 →', release.versionCode, 'retained origin, auth, localStorage and pending writes');
  const delegated=generateKeyPairSync('rsa',{modulusLength:2048});
  const delegateCert=envelope({purpose:'ota-signing-key',app,channel,publicKey:delegated.publicKey.export({type:'spki',format:'der'}).toString('base64'),fromRevision:1,toRevision:2});
  for (const m of [envelope(metadata(1,healthy),delegated.privateKey),envelope(metadata(1,healthy,{contract:'unexpected'})),envelope(metadata(1,healthy,{maxNativeBuild:11})),envelope(metadata(1,healthy,{size:20*1024*1024}))]) {
    const before=fetches;
    manifest=m; await resume(); await waiting(()=>fetches>before,'checked invalid envelope'); await delay(300);
    assert.equal(gets,0); assert.equal(prefs().seen,undefined);
  }
  console.log('PASS unknown signer, incompatible runtime, excluded build and oversized metadata rejected before download');
  manifest=envelope(metadata(1,healthy,{sha256:'a'.repeat(64)})); await resume(); await waiting(()=>gets>0,'received corrupt bundle'); await delay(750); assert.equal(prefs().seen,undefined);
  console.log('PASS checksum mismatch rejected without activating');
  manifest={...envelope(metadata(1,healthy),delegated.privateKey),delegation:delegateCert}; interrupt=true;
  const before=gets; await resume(); await waiting(()=>gets>before,'started partial download'); await delay(500); await resume();
  await waiting(()=>prefs().pending===1,'staged signed bundle'); assert.ok(offset>0,'resumed with HTTP Range');
  adb('shell','uiautomator','dump','/sdcard/farm-ota-dialog.xml');
  assert.match(adb('shell','cat','/sdcard/farm-ota-dialog.xml'),/העדכון מוכן/);
  const box=adb('shell','cat','/sdcard/farm-ota-dialog.xml').match(/<node [^>]*text="הפעלה מחדש"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  assert.ok(box,'restart action'); const [x,y,x2,y2]=box.slice(1).map(Number); adb('shell','input','tap',String((x+x2)>>1),String((y+y2)>>1));
  await waiting(()=>prefs().confirmed===1,'first React render acknowledged');
  await probe();
  console.log('PASS delegated signature, interrupted/resumed download and Hebrew restart action activated full revision 1');
  asset=broken; manifest=envelope(metadata(2,broken)); await resume(); await waiting(()=>prefs().pending===2,'stage failed-start fixture'); cold();
  await waiting(()=>prefs().trial===2,'trial marker persisted'); await waiting(()=>prefs().confirmed===1 && !prefs().trial,'native timeout rolled back',35000);
  console.log('PASS missing ready signal restored last good bundle and quarantined revision 2');
  const used=gets; await resume(); await delay(400); assert.equal(gets,used);
  asset=healthy; manifest=envelope(metadata(3,healthy)); await resume(); await waiting(()=>prefs().pending===3,'stage revision 3'); cold();
  await waiting(()=>prefs().confirmed===3,'activated higher healthy revision');
  manifest=envelope(metadata(4,healthy,{action:'reset'}),readFileSync('.build/ota-fixture-recovery.key')); await resume(); await waiting(()=>prefs().pending===0,'authenticated reset'); cold();
  await waiting(()=>prefs().confirmed===0 && prefs().seen===4,'restored built-in');
  await probe(false,true);
  console.log('PASS signed reset restored built-in; session and queue survived OTAs, compressed JPEG uploaded via Android HTTP, queued write synchronized');
} finally { server.closeAllConnections();server.close();rmSync(scratch,{recursive:true,force:true}); }
