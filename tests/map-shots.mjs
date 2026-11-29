// Visual QA captures for the compact map controls PR. Reuses the survey-browser fixture pattern.
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const origin = process.env.SURVEY_WEB_ORIGIN || 'http://127.0.0.1:62276';
const fixture = await build({
  stdin: { resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {V2Root} from './src/app/v2/App';
    import {GuestRoot} from './src/app/v2/screens/guest';
    import {setDemoAccess,setDemo,PERSONA_UID,demoDoc} from './src/app/demo/store';
    import {settings} from './src/app/demo/data';
    const query = new URLSearchParams(location.search), persona = query.get('example') || 'owner';
    setDemoAccess('map-test-owner','owner');
    setDemo({on:true,persona,scenario:query.get('scenario') || 'regular'});
    const uid=PERSONA_UID[persona];
    const profile=uid ? demoDoc('users/'+uid) : null;
    const user=profile ? {uid,displayName:profile.displayName,email:profile.email} : null;
    const Root = persona === 'guest' || persona === 'anon' ? GuestRoot : V2Root;
    createRoot(document.getElementById('root')).render(<Root user={user} profile={profile} settings={settings}/>);
  `},
  bundle:true,write:false,outfile:'test-entry.js',jsx:'automatic',format:'iife',
  define:{'process.env.NODE_ENV':'"production"'},external:['/assets/*'],logLevel:'silent',
});
const fixtureJS = fixture.outputFiles.find(file=>file.path.endsWith('.js')).text;
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers:'block' });
await ctx.route('**/*',async route => {
  const url = new URL(route.request().url());
  if (url.origin !== origin) {
    if (['tile.openstreetmap.org','tiles.arcgis.com','tiles.maps.eox.at'].includes(url.hostname)) return route.continue();
    return route.abort();
  }
  if(url.pathname==='/app.js') return route.fulfill({contentType:'text/javascript',body:fixtureJS});
  const file = path.resolve('dist',url.pathname.startsWith('/app/') || url.pathname==='/app' ? 'app.html' : '.'+url.pathname);
  if (!file.startsWith(path.resolve('dist')+path.sep)) return route.abort();
  try {await route.fulfill({path:file});} catch {await route.fulfill({status:404,body:''});}
});
const page = await ctx.newPage();
page.setDefaultTimeout(8000);
const button = (name) => page.getByRole('button', { name, exact: true });
const shot = (name) => page.screenshot({ path: '/downloads/qa-' + name + '.png' });

// 1) Owner map, default aerial base
await page.goto(origin + '/app/farm/map?example=owner');
await page.getByRole('heading', { name: 'מפת החווה' }).waitFor();
await page.locator('.survey-place-button').first().waitFor();
await page.waitForTimeout(600);
await shot('01-owner-aerial');

// 2) Layers panel open (basemap radios)
await button('שכבות המפה').click();
await page.waitForTimeout(300);
await shot('02-layers-panel');

// 3) Switch to satellite via panel radio
await page.getByRole('radio', { name: 'לוויין', exact: true }).click();
await button('סגירה').click();
await page.waitForFunction(() => {
  const image = document.querySelector('.regional-satellite');
  return image?.complete && image.naturalWidth>0;
});
await page.waitForTimeout(400);
await shot('03-owner-satellite');

// 4) Edit mode on
await button('עריכה למנהלים').click();
await page.waitForTimeout(500);
await shot('04-owner-editing');
await button('סיום עריכה').click();

// 5) Demo volunteer (staff) map — nav + default view
await page.goto(origin + '/app/farm/map?example=staff&scenario=regular');
await page.locator('.leaflet-container').waitFor();
await page.locator('.survey-place-button').first().waitFor();
await page.waitForTimeout(600);
await shot('05-staff-default');

// 6) Staff, satellite base, zoomed in to ~50m scale (the blurry view Meni saw)
await button('שכבות המפה').click();
await page.getByRole('radio', { name: 'לוויין', exact: true }).click();
await button('סגירה').click();
await page.waitForFunction(() => {
  const image = document.querySelector('.regional-satellite');
  return image?.complete && image.naturalWidth>0;
});
const host = await page.locator('.survey-map-canvas').boundingBox();
await page.mouse.move(host.x + host.width/2, host.y + host.height/2);
for (let i=0;i<6;i++){ await page.mouse.wheel(0, -240); await page.waitForTimeout(250); }
await page.waitForTimeout(700);
await shot('06-staff-satellite-zoomed');

// 7) Bottom nav closeup (staff)
await page.locator('nav').screenshot({ path: '/downloads/qa-07-staff-nav.png' });

await browser.close();
console.log('shots done');
