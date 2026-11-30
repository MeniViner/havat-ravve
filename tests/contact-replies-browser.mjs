// Local-only demo-data browser check of on-site inquiry answers: signed-out explanation, signed-in form, manager answer, account thread. No real sign-in, records or delivery.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const fixture=await build({
  stdin:{ resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {V2Root} from './src/app/v2/App'; import {GuestRoot} from './src/app/v2/screens/guest'; import {navigate} from './src/app/router';
    import {demoDoc,demoItems,demoSet,setDemo,setDemoAccess,PERSONA_UID} from './src/app/demo/store';
    import {settings} from './src/app/demo/data'; import './src/app/app.css';
    setDemoAccess('fixture-owner','owner');const persona=localStorage.getItem('station-test-persona') || 'manager';setDemo({on:true,persona,scenario:'regular'});
    const uid=PERSONA_UID[persona],profile=persona==='anon'?null:demoDoc('users/'+uid);
    Object.assign(window,{stationQA:{set:demoSet,items:demoItems,doc:demoDoc,go:navigate}});
    const Root=persona==='guest'||persona==='anon'?GuestRoot:V2Root;createRoot(document.getElementById('root')).render(<Root settings={settings} profile={profile} user={profile?{uid,displayName:profile.displayName,email:profile.email}:null}/>);
  `},outfile:'fixture.js',format:'iife',jsx:'automatic',bundle:true,write:false,
  define:{'process.env.NODE_ENV':'"production"'},external:['/assets/*'],logLevel:'silent'
});
const html='<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>';
const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://127.0.0.1').pathname;
  if(pathname.startsWith('/app')) {res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);return;}
  const part=fixture.outputFiles.find(f=>f.path.endsWith(pathname));
  if(part){res.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':'text/css');res.end(part.contents);return;}
  res.statusCode=404;res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({channel:'chrome',headless:true});

const shots = process.env.SHOTS_DIR || '/downloads';
try {
  const page = async (persona) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.addInitScript((v) => localStorage.setItem('station-test-persona', v), persona);
    const p = await ctx.newPage(); const errors = [];
    p.setDefaultTimeout(6000); p.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', (r) => new URL(r.request().url()).origin === base ? r.continue() : r.abort());
    return { ctx, p, errors };
  };
  // 1. signed out: the explanation and the contact-method choice, no in-app option
  { const { ctx, p, errors } = await page('anon');
    await p.goto(base + '/app/contact');
    await p.getByText('כדי לראות תשובה באפליקציה צריך להתחבר', { exact: false }).waitFor();
    await p.getByRole('button', { name: 'התחברות לקבלת תשובה באפליקציה' }).waitFor();
    assert.equal(await p.getByRole('radio', { name: 'באפליקציה' }).count() + await p.getByRole('button', { name: 'באפליקציה', exact: true }).count(), 0);
    await p.screenshot({ path: shots + '/inq-1-signed-out.png' });
    // WhatsApp choice: its own number field, saved as chosen
    await p.getByRole('button', { name: 'וואטסאפ', exact: true }).last().click();
    await p.getByLabel('מספר וואטסאפ למענה').waitFor();
    await p.getByLabel('נושא').fill('שאלה לגבי ביקור');
    await p.getByLabel('ההודעה שלך').fill('אפשר לבוא עם כלב?');
    await p.getByLabel('מספר וואטסאפ למענה').fill('050-000-0012');
    await p.screenshot({ path: shots + '/inq-7-whatsapp-choice.png' });
    await p.getByRole('button', { name: 'שליחת הפנייה' }).click();
    await p.getByText('אפשר לחזור אליך בוואטסאפ שהזנת.').waitFor();
    const sentWa = await p.evaluate(() => stationQA.items('contact_people').filter((c) => c.subject === 'שאלה לגבי ביקור'));
    assert.equal(sentWa.length, 1); assert.equal(sentWa[0].method, 'whatsapp'); assert.equal(sentWa[0].reply, '050-000-0012'); assert.equal(sentWa[0].accountUid, '');
    assert.deepEqual(errors, []); await ctx.close(); }
  // 2. signed in guest: "in the app" is the default, the inquiry is saved linked to the account, then listed under הפניות שלי
  { const { ctx, p, errors } = await page('guest');
    await p.goto(base + '/app/contact');
    await p.getByText('התשובה תופיע באפליקציה', { exact: false }).first().waitFor();
    await p.getByLabel('נושא').fill('חניה נגישה');
    await p.getByLabel('ההודעה שלך').fill('יש חניה נגישה ליד הכניסה?');
    await p.screenshot({ path: shots + '/inq-2-signed-in-form.png' });
    await p.getByRole('button', { name: 'שליחת הפנייה' }).click();
    await p.getByText('הפנייה נשלחה').waitFor();
    const saved = await p.evaluate(() => stationQA.items('contact_people').filter((c) => c.subject === 'חניה נגישה'));
    assert.equal(saved.length, 1); assert.equal(saved[0].accountUid, 'demo-u-michal'); assert.equal(saved[0].method, 'app'); assert.equal(saved[0].inAppAccess, true); assert.equal(saved[0].reply, '');
    // the manager's answer (written by the manager screen, checked in step 3) arrives as a record linked to the same account
    await p.evaluate((id) => stationQA.set('contact_replies', 'demo-r1', { contactId: id, accountUid: 'demo-u-michal', text: 'כן, יש חניה נגישה מול הכניסה.', by: { uid: 'demo-u-noa', name: 'נועה שחר' }, createdAt: '2026-11-19T10:25:00+02:00' }), saved[0].id);
    await p.goto(base + '/app/me/inquiries');
    await p.getByText('כן, יש חניה נגישה מול הכניסה.').waitFor();
    await p.getByText('חניה נגישה', { exact: true }).waitFor();
    await p.screenshot({ path: shots + '/inq-3-my-inquiries.png' });
    // a stranger's inquiry never shows
    assert.equal(await p.getByText('אורח אחר').count(), 0);
    assert.deepEqual(errors, []); await ctx.close(); }
  // 3. manager: preference line, reply box only for account-linked inquiries, the answer is stored linked to that account
  { const { ctx, p, errors } = await page('manager');
    await p.goto(base + '/app/manage');
    await p.evaluate(() => {
      const at = '2026-11-19T10:20:00+02:00';
      stationQA.set('contact_people', 'demo-c-linked', { accountUid: 'demo-u-michal', inAppAccess: true, method: 'app', reply: '', createdAt: at, subject: 'חניה נגישה', message: 'יש חניה נגישה ליד הכניסה?' });
      stationQA.set('notifications', 'demo-c-linked', { type: 'contact', title: 'חניה נגישה', text: 'יש חניה נגישה ליד הכניסה?', contactId: 'demo-c-linked', refId: 'demo-u-michal', link: '/manage/inbox/demo-c-linked', createdAt: at, handled: false, handledAt: null, handledBy: null });
      stationQA.set('contact_people', 'demo-c-wa', { accountUid: '', customerNumber: 98, method: 'whatsapp', reply: '050-000-0012', createdAt: at });
      stationQA.set('notifications', 'demo-c-wa', { type: 'contact', title: 'שאלה לגבי ביקור', text: 'אפשר לבוא עם כלב?', contactId: 'demo-c-wa', refId: 'demo-c-wa', link: '/manage/inbox/demo-c-wa', createdAt: at, handled: false, handledAt: null, handledBy: null });
      stationQA.set('contact_people', 'demo-c-anon', { accountUid: '', customerNumber: 99, method: 'email', reply: 'x@example.invalid', createdAt: at });
      stationQA.set('notifications', 'demo-c-anon', { type: 'contact', title: 'אורח אחר', text: 'שאלה', contactId: 'demo-c-anon', refId: 'demo-c-anon', link: '/manage/inbox/demo-c-anon', createdAt: at, handled: false, handledAt: null, handledBy: null });
    });
    await p.goto(base + '/app/manage/inbox/demo-c-linked');
    await p.getByText('איך הפונה מעדיף שיחזרו אליו: באפליקציה').waitFor();
    await p.getByLabel('תשובה באפליקציה').fill('כן, יש חניה נגישה מול הכניסה.');
    await p.screenshot({ path: shots + '/inq-4-manager-linked.png' });
    await p.getByRole('button', { name: 'שליחת תשובה באפליקציה' }).click();
    await p.getByText('התשובה נשלחה').waitFor();
    await p.getByText('נועה', { exact: false }).first().waitFor();
    await p.screenshot({ path: shots + '/inq-6-manager-after-send.png' });
    const rep = await p.evaluate(() => stationQA.items('contact_replies').filter((r) => r.contactId === 'demo-c-linked'));
    assert.equal(rep.length, 1); assert.equal(rep[0].accountUid, 'demo-u-michal'); assert.equal(rep[0].by.uid, 'demo-u-noa');
    assert.equal(await p.evaluate(() => stationQA.doc('notifications/demo-c-linked').handled), false); // answering does not decide "handled"
    await p.goto(base + '/app/manage/inbox/demo-c-wa');
    await p.getByText('איך הפונה מעדיף שיחזרו אליו: בוואטסאפ').waitFor();
    // one reply area, all four ways always listed: the preference is a label, not a restriction
    { const area = await p.locator('main').innerText(); for (const t of ['דרכי מענה', 'וואטסאפ', 'התקשרות', 'מייל', 'באפליקציה']) assert.ok(area.includes(t), t); }
    await p.getByText('לא נמסרה כתובת מייל').waitFor(); // no address given: said so, not invented
    await p.getByText('הפונה לא מחובר, אין חשבון לענות בו').waitFor();
    assert.equal(await p.getByLabel('תשובה באפליקציה').count(), 0);
    await p.screenshot({ path: shots + '/inq-8-manager-whatsapp.png' });
    await p.goto(base + '/app/manage/inbox/demo-c-anon');
    await p.getByText('איך הפונה מעדיף שיחזרו אליו: במייל').waitFor();
    await p.getByText('לא נמסר מספר טלפון').first().waitFor(); await p.getByText('x@example.invalid').first().waitFor();
    assert.equal(await p.getByLabel('תשובה באפליקציה').count(), 0);
    await p.screenshot({ path: shots + '/inq-5-manager-anonymous.png' });
    // a signed-in sender who preferred the phone: linked, so the in-app answer is available next to the phone actions
    await p.evaluate(() => {
      const at = '2026-11-19T10:22:00+02:00';
      stationQA.set('contact_people', 'demo-c-linkedphone', { accountUid: 'demo-u-michal', inAppAccess: true, method: 'phone', reply: '050-000-0015', createdAt: at, subject: 'שעות פתיחה', message: 'עד מתי פתוח?' });
      stationQA.set('notifications', 'demo-c-linkedphone', { type: 'contact', title: 'שעות פתיחה', text: 'עד מתי פתוח?', contactId: 'demo-c-linkedphone', refId: 'demo-u-michal', link: '/manage/inbox/demo-c-linkedphone', createdAt: at, handled: false, handledAt: null, handledBy: null });
      stationQA.set('contact_people', 'demo-c-old', { accountUid: 'demo-u-michal', method: 'email', reply: 'old@example.invalid', createdAt: '2026-11-18T09:00:00+02:00', subject: 'פנייה ישנה', message: 'שאלה ישנה' });
      stationQA.set('notifications', 'demo-c-old', { type: 'contact', title: 'פנייה ישנה', text: 'שאלה ישנה', contactId: 'demo-c-old', refId: 'demo-u-michal', link: '/manage/inbox/demo-c-old', createdAt: '2026-11-18T09:00:00+02:00', handled: false, handledAt: null, handledBy: null });
    });
    await p.goto(base + '/app/manage/inbox/demo-c-linkedphone');
    await p.getByText('איך הפונה מעדיף שיחזרו אליו: בטלפון').waitFor();
    await p.getByText('כותבים למטה, הפונה רואה בחשבון שלו').waitFor();
    await p.getByLabel('תשובה באפליקציה').waitFor();
    await p.screenshot({ path: shots + '/inq-9-manager-linked-phone.png' });
    await p.goto(base + '/app/manage/inbox/demo-c-old'); // older linked record: stays private, says why
    await p.getByText('הפנייה נשלחה לפני שנוספה התכתבות באתר').waitFor();
    assert.equal(await p.getByLabel('תשובה באפליקציה').count(), 0);
    await p.screenshot({ path: shots + '/inq-10-manager-old-linked.png' });
    assert.deepEqual(errors, []); await ctx.close(); }
  console.log('PASS on-site inquiry answers (demo data): signed-out explanation, in-app choice, manager answer, account thread, anonymous stays without a reply box');
} finally { await browser.close(); server.close(); }
