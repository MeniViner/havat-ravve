// Local-only browser regression for the normal manager and volunteer screens. No real sign-in or service delivery.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const fixture=await build({
  stdin:{ resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {V2Root} from './src/app/v2/App'; import {navigate} from './src/app/router';
    import {demoDoc,demoItems,demoSet,setDemo,setDemoAccess,PERSONA_UID} from './src/app/demo/store';
    import {settings} from './src/app/demo/data'; import './src/app/app.css';
    setDemoAccess('fixture-owner','owner');const persona=localStorage.getItem('station-test-persona') || 'manager';setDemo({on:true,persona,scenario:'regular'});
    const uid=PERSONA_UID[persona],profile=demoDoc('users/'+uid);
    Object.assign(window,{stationQA:{set:demoSet,items:demoItems,doc:demoDoc,go:navigate}});
    createRoot(document.getElementById('root')).render(<V2Root settings={settings} profile={profile} user={{uid,displayName:profile.displayName,email:profile.email}}/>);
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
try {
  const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'}),p=await ctx.newPage(),errors=[];
  p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  await p.goto(base+'/app/new');
  await p.waitForTimeout(800);if(!(await p.getByText('הערה ותמונה').first().isVisible().catch(()=>false)))await p.getByText(/עוד|פרטים/).first().click();
  await p.getByText('הערה ותמונה').first().waitFor();
  await p.getByText('הערה ותמונה').first().click().catch(()=>{});
  const dlg=p.getByRole('dialog').last();
  const ta=dlg.getByLabel('הערה',{exact:true});await ta.waitFor();
  await ta.focus();
  await p.evaluate(()=>{const t=document.activeElement;window.__ta=t;window.__blur=0;t.addEventListener('blur',()=>window.__blur++);});
  await p.keyboard.type('בדיקת הקלדה',{delay:60});
  const r=await p.evaluate(()=>({same:document.querySelector('.k-sheet textarea')===window.__ta,blur:window.__blur,active:document.activeElement===window.__ta,value:window.__ta.value}));
  console.log(JSON.stringify(r));
  assert.equal(r.value,'בדיקת הקלדה');assert.equal(r.blur,0,'focus stayed in the field');
  // same check for another sheet with its own field: the event station location (text mode)
  await p.goto(base+'/app/manage/events/demo-e-festival/staffing');
  await p.getByText('מיקום לא נקבע').first().click();
  const d2=p.getByRole('dialog').last();
  await d2.getByRole('radio',{name:'טקסט חופשי'}).click();
  const f2=d2.getByLabel('מיקום',{exact:true});await f2.focus();
  await p.evaluate(()=>{const t=document.activeElement;window.__f=t;window.__b2=0;t.addEventListener('blur',()=>window.__b2++);});
  await p.keyboard.type('ליד הכניסה',{delay:60});
  const r2=await p.evaluate(()=>({blur:window.__b2,value:window.__f.value}));
  assert.equal(r2.value,'ליד הכניסה');assert.equal(r2.blur,0,'station field keeps focus');
  console.log('PASS typing keeps focus in sheet fields (task note, station location)');
  assert.deepEqual(errors,[]);
} finally { await browser.close();server.close(); }
