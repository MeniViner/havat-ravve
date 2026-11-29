// Route panel browser test and captures (demo data only).
import assert from 'node:assert/strict';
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



await ctx.grantPermissions(['geolocation','accelerometer','gyroscope','magnetometer'], { origin });
await ctx.setGeolocation({ latitude: 31.24156, longitude: 34.73041, accuracy: 10 });
const bearingOf = () => page.evaluate(() => {
  const b = document.querySelector('.fm-north svg');
  if (!b) return 0;
  const m = /rotate\(([-\d.]+)deg\)/.exec(b.style.transform);
  return m ? Number(m[1]) : 0;
});
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
for (const persona of ['owner', 'staff']) {
  await page.goto(origin + '/app/farm/map?example=' + persona);
  await page.locator('.survey-place-button').first().waitFor();
  assert.equal(await page.locator('.fm-north').count(), 0, 'no north button at bearing 0');
  // two-finger rotation (CDP touch)
  const cdp = await ctx.newCDPSession(page);
  const cx = 195, cy = 450, r = 90;
  const pt = (deg, id) => ({ x: cx + r * Math.cos(deg * Math.PI / 180), y: cy + r * Math.sin(deg * Math.PI / 180), id });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(0, 1), pt(180, 2)] });
  for (let a = 5; a <= 70; a += 5) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(a, 1), pt(180 + a, 2)] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
  const b1 = await bearingOf();
  assert.ok(Math.abs(b1) > 25, 'two-finger rotation changed bearing: ' + b1);
  if (persona === 'owner') await shot('50-rotated-two-finger');
  // taps still land on the right place after rotation
  await page.locator('.survey-place-button').first().click({ force: true });
  await page.locator('.fm-sheet').waitFor();
  await page.getByRole('button', { name: 'סגירה' }).first().click().catch(() => page.keyboard.press('Escape'));
  // drag still pans while rotated
  const before = await page.locator('.survey-place-button').first().boundingBox();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 400, id: 1 }] });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200 - i * 8, y: 400 + i * 6, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
  const after = await page.locator('.survey-place-button').first().boundingBox();
  assert.ok(Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 20, 'drag pans the rotated map');
  await page.getByRole('button', { name: 'החזרת המפה לצפון' }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.fm-north').count(), 0, 'north button resets bearing');
  // compass mode: first locate click -> location, second -> heading-up from sensor events
  await page.getByRole('button', { name: 'המיקום שלי', exact: true }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'המיקום שלי', exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('button', { name: 'המיקום שלי', exact: true }).getAttribute('aria-pressed'), 'true', 'compass mode on');
  const sensor = (alpha) => page.evaluate((a) => window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { alpha: a, absolute: true })), alpha);
  await sensor(300); // heading 60 deg
  await page.waitForTimeout(1200);
  const b2 = await bearingOf();
  assert.ok(angDiff(b2, -60) < 8, 'map turns so heading 60 is up (bearing ' + b2 + ')');
  if (persona === 'owner') await shot('51-compass-heading-up');
  await page.getByRole('button', { name: 'המיקום שלי', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'המיקום שלי', exact: true }).getAttribute('aria-pressed'), 'false', 'compass mode off on third tap');
  await sensor(200);
  await page.waitForTimeout(600);
  assert.ok(angDiff(await bearingOf(), b2) < 8, 'no further turning after compass off');
}
console.log('PASS rotation and compass (synthetic sensor events, no hardware)');
await browser.close();
