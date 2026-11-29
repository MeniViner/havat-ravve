// Route panel browser test and captures (demo data only).
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const shotDir = existsSync('/downloads') ? '/downloads' : tmpdir();
const shot = (name) => page.screenshot({ path: path.join(shotDir, 'qa-' + name + '.png') });



const trailPixels = () => page.evaluate(() => [...document.querySelectorAll('.leaflet-container canvas')].reduce((n, c) => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.abs(d[i] - 55) < 8 && Math.abs(d[i + 1] - 121) < 8 && Math.abs(d[i + 2] - 87) < 8;
    const v = Math.abs(d[i] - 166) < 8 && Math.abs(d[i + 1] - 106) < 8 && Math.abs(d[i + 2] - 50) < 8;
    if ((g || v) && d[i + 3] > 200) n++;
  }
  return n;
}, 0));
const select = (label, value) => page.getByLabel(label, { exact: true }).selectOption({ label: value });
const status = () => page.locator('.fm-route-result, .fm-route-none').first().innerText();
for (const persona of ['owner', 'staff']) {
  await page.goto(origin + '/app/farm/map?example=' + persona);
  await page.locator('.survey-place-button').first().waitFor();
  await page.waitForTimeout(400);
  assert.ok((await trailPixels()) < 30, persona + ': trail network hidden by default');
  assert.equal(await page.locator('.fm-search input').getAttribute('placeholder'), 'חיפוש מקום בחווה', persona + ': search is for places by default');
  if (persona === 'owner') {
    await button('שכבות המפה').click();
    await page.getByText('שבילי הליכה').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    assert.ok((await trailPixels()) > 200, 'admin can show the trail network');
    await shot('55-network-admin-on');
    await button('שכבות המפה').click();
    await page.getByText('שבילי הליכה').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  } else {
    await button('שכבות המפה').click();
    assert.equal(await page.getByText('שבילי הליכה').count(), 0, 'staff has no trail network toggle');
    await page.keyboard.press('Escape');
  }
  await button('מסלול בחווה').click();
  await page.getByRole('radio', { name: 'הליכה', exact: true }).check();
  await select('מוצא', 'ליד הכניסה');
  await select('יעד', 'חממה');
  const ok = await status();
  assert.match(ok, /מ׳|ק״מ/, 'walk route shows a distance');
  await page.waitForTimeout(400);
  if (persona === 'owner') await shot('40-route-panel-owner');
  await page.getByRole('button', { name: 'מיקוד במסלול', exact: true }).click();
  await page.waitForTimeout(500);
  const blue = await page.evaluate(() => [...document.querySelectorAll('.leaflet-container canvas')].reduce((n, c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 31) < 6 && Math.abs(d[i + 1] - 95) < 6 && Math.abs(d[i + 2] - 191) < 6 && d[i + 3] > 200) n++;
    return n;
  }, 0));
  assert.ok(blue > 200, 'route line drawn (blue pixels: ' + blue + ')');
  if (persona === 'owner') await shot('41-route-on-map-owner');
  await button('מסלול בחווה').click();
  await page.getByRole('radio', { name: 'רכב', exact: true }).check();
  assert.match(await status(), /אין מסלול מאושר/, 'vehicle: greenhouse has no vehicle connection');
  await select('יעד', 'פינת החי');
  assert.match(await status(), /מ׳|ק״מ/, 'vehicle route to the petting corner');
  if (persona === 'staff') await shot('42-route-vehicle-staff');
  await page.getByRole('radio', { name: 'הליכה', exact: true }).check();
  await select('מוצא', 'העץ מאחורי הביתן');
  await select('יעד', 'ליד הכניסה');
  assert.match(await status(), /לא נמצא מסלול/, 'disconnected trails say no route');
  if (persona === 'owner') await shot('43-route-none-owner');
  await page.getByRole('button', { name: 'ניקוי מסלול', exact: true }).click();
}
console.log('PASS route panel');

// My location as origin (demo; geolocation is a browser stub, nothing leaves the page)
await ctx.clearPermissions();
await page.goto(origin + '/app/farm/map?example=owner');
await page.locator('.survey-place-button').first().waitFor();
await page.getByRole('button', { name: 'חיפוש מקום או שביל בחווה' }).or(page.getByRole('combobox')).first().click();
await page.keyboard.type('חממה');
await page.getByRole('option').first().click();
await page.getByRole('button', { name: 'מסלול לכאן' }).click();
assert.equal(await page.getByLabel('יעד', { exact: true }).inputValue(), 'demo-p-greenhouse', 'search -> route to place');
await page.getByRole('radio', { name: 'הליכה', exact: true }).check();
await page.getByLabel('מוצא', { exact: true }).selectOption('here');
assert.match(await page.locator('.fm-route-none').innerText(), /אין מיקום עדכני/);
await shot('47-route-location-unavailable');
await ctx.grantPermissions(['geolocation'], { origin });
await ctx.setGeolocation({ latitude: 31.24156, longitude: 34.73041, accuracy: 10 });
await page.getByRole('button', { name: 'הפעלת המיקום שלי' }).click({ timeout: 2500 }).catch(() => {});
await page.locator('.fm-route-result').waitFor();
assert.match(await page.locator('.fm-route-result').innerText(), /לא נבדק ולא נכלל/, 'access gap reported separately');
await page.waitForTimeout(300);
await shot('44-route-from-my-location');
await page.getByRole('button', { name: 'מיקוד במסלול', exact: true }).click();
await page.waitForTimeout(500);
await shot('45-route-from-my-location-map');
await ctx.setGeolocation({ latitude: 31.2433, longitude: 34.7345, accuracy: 10 });
await button('מסלול בחווה').click();
await page.locator('.fm-route-none').waitFor();
assert.match(await page.locator('.fm-route-none').innerText(), /לא נמצא מסלול מהמיקום שלך/, 'off-trail fix: no route, no connector');
await shot('46-route-off-trail');
await ctx.setGeolocation({ latitude: 31.24156, longitude: 34.73041, accuracy: 10 });
await page.getByRole('radio', { name: 'רכב', exact: true }).check();
await page.locator('.fm-route-none').waitFor();
assert.match(await page.locator('.fm-route-none').innerText(), /לנסיעה אי אפשר להתחיל/, 'vehicle never starts from GPS');
console.log('PASS my-location route');
await browser.close();
