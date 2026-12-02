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
  const button=(name,scope=p)=>scope.getByRole('button',{name,exact:true});
  const dialog=()=>p.getByRole('dialog').last();
  await p.goto(base+'/app/manage/events/demo-e-festival/staffing');
  await p.getByRole('heading',{name:'צוות',exact:true}).waitFor();
  const first=p.getByText('מיקום לא נקבע').first();
  await first.click();
  await dialog().getByRole('heading',{name:/^מיקום /}).waitFor();
  assert(await button('שמירת המיקום',dialog()).isDisabled(),'nothing chosen yet');
  await dialog().getByRole('radio',{name:'טקסט חופשי'}).click();
  await dialog().getByLabel('מיקום',{exact:true}).fill('ליד הכניסה הצפונית');
  await button('שמירת המיקום',dialog()).click();
  await p.getByText('ליד הכניסה הצפונית').first().waitFor();
  await p.screenshot({path:'/downloads/qa-sl-1-text-saved.png'});
  // second station: the earlier text is offered again, and a farm place can be picked instead
  await p.getByText('מיקום לא נקבע').first().click();
  await dialog().getByRole('radio',{name:'טקסט חופשי'}).click();
  await button('ליד הכניסה הצפונית',dialog()).waitFor();
  await p.screenshot({path:'/downloads/qa-sl-2-previous-offered.png'});
  await dialog().getByRole('radio',{name:'מקום במפה'}).click();
  const sel=dialog().getByLabel('מקום בחווה',{exact:true});
  await sel.selectOption({index:1}).catch(async()=>{await sel.click();await p.getByRole('option').first().click();});
  await button('שמירת המיקום',dialog()).click();
  await p.getByText('מקום במפה',{exact:true}).first().waitFor();
  await p.screenshot({path:'/downloads/qa-sl-3-place-saved.png'});
  // long history: 14 older events, each with its own text. Nothing is capped: all stay selectable, searchable
  await p.evaluate(()=>{for(let i=1;i<=14;i++){window.stationQA.set('events','demo-e-old'+i,{title:'ישן '+i,start:new Date(Date.UTC(2026,0,i,8)).toISOString(),end:new Date(Date.UTC(2026,0,i,10)).toISOString(),published:true});
    window.stationQA.set('events/demo-e-old'+i+'/staffing','gate',{station:'שער',needed:1,people:[],location:{text:'מקום ישן '+i}});}});
  await p.goto(base+'/app/manage/events/demo-e-festival/staffing');
  await p.getByRole('heading',{name:'צוות',exact:true}).waitFor();
  const eventBefore=await p.evaluate(()=>JSON.stringify(window.stationQA.items('events/demo-e-old1/staffing')));
  await p.getByText('מיקום לא נקבע').first().click();
  await dialog().getByRole('radio',{name:'טקסט חופשי'}).click();
  await dialog().getByRole('button',{name:/^מקום ישן/}).first().waitFor();
  assert((await dialog().getByRole('button',{name:/^(מקום ישן|ליד הכניסה)/}).count())<=12,'first view shows the 12 newest');
  assert.equal(await dialog().getByRole('button',{name:'מקום ישן 1',exact:true}).count(),0,'the oldest is behind "show all"');
  await p.screenshot({path:'/downloads/qa-sl-4-history-first-12.png'});
  await button('הצגת כל המיקומים (15)',dialog()).click();
  await dialog().getByRole('button',{name:'מקום ישן 1',exact:true}).waitFor();
  await p.screenshot({path:'/downloads/qa-sl-5-history-all.png'});
  await dialog().getByLabel('חיפוש במיקומים קודמים').fill('ישן 2');
  assert.equal(await dialog().getByRole('button',{name:'מקום ישן 1',exact:true}).count(),0);
  await dialog().getByRole('button',{name:'מקום ישן 2',exact:true}).click();
  await button('שמירת המיקום',dialog()).click();
  await p.getByText('מקום ישן 2').first().waitFor();
  const eventAfter=await p.evaluate(()=>JSON.stringify(window.stationQA.items('events/demo-e-old1/staffing')));
  assert.equal(eventAfter,eventBefore,'a historical event is unchanged by the new edit');
  // new session (reload): the saved values come back from storage, then the assigned volunteer sees their station and place
  await p.reload();await p.getByText('מקום ישן 2').first().waitFor();
  await p.evaluate(()=>localStorage.setItem('station-test-persona','staff'));await p.goto(base+'/app/farm/events/demo-e-festival');
  await p.getByText('העמדה שלי',{exact:true}).waitFor();
  await p.getByText('מיקום: ',{exact:false}).first().waitFor();
  await p.screenshot({path:'/downloads/qa-sl-6-volunteer-my-station.png'});
  await p.getByText('מיקום: ',{exact:false}).first().click();
  await p.waitForURL(/\/places\//);
  await p.screenshot({path:'/downloads/qa-sl-7-place-opened.png'});
  await p.evaluate(()=>localStorage.setItem('station-test-persona','manager'));await p.goto(base+'/app/manage/events/demo-e-festival/staffing');
  await p.getByText('ליד הכניסה הצפונית').first().click();
  await button('הסרת המיקום',dialog()).click();
  await p.getByText('ליד הכניסה הצפונית').first().waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
  console.log('PASS event station location: free text, previous texts, farm place, removal');
} finally { await browser.close();server.close(); }
