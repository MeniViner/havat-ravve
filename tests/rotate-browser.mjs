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
  const locState = () => page.locator('.fm-locate svg').getAttribute('data-locate-state');
  assert.equal(await locState(), 'idle', 'locate icon idle before first tap');
  if (persona === 'owner') await shot('61-locate-icon-idle');
  await page.getByRole('button', { name: 'המיקום שלי', exact: true }).click();
  await page.waitForTimeout(800);
  assert.equal(await locState(), 'located', 'locate icon located after first tap');
  const sz = await page.evaluate(() => ['.fm-locate', '.fm-fit', '[aria-label="שכבות המפה"]'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
  assert.ok(sz[0][0] >= 44 && sz[0][0] <= sz[1][0] + 4 && sz[0][0] === sz[0][1], 'locate button is hit-area sized and no bigger than the other controls ' + JSON.stringify(sz));
  if (persona === 'owner') await shot('62-locate-icon-located');
  await page.getByRole('button', { name: 'המיקום שלי', exact: true }).click();
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('button', { name: 'המיקום שלי', exact: true }).getAttribute('aria-pressed'), 'true', 'compass mode on');
  const sensor = (alpha) => page.evaluate((a) => window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { alpha: a, absolute: true })), alpha);
  await sensor(300); // heading 60 deg
  await page.waitForTimeout(1200);
  const b2 = await bearingOf();
  assert.ok(angDiff(b2, -60) < 8, 'map turns so heading 60 is up (bearing ' + b2 + ')');
  assert.equal(await locState(), 'compass', 'locate icon is the arrow in compass mode');
  if (persona === 'owner') await shot('51-compass-heading-up');
  await page.getByRole('button', { name: 'המיקום שלי', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'המיקום שלי', exact: true }).getAttribute('aria-pressed'), 'false', 'compass mode off on third tap');
  await sensor(200);
  await page.waitForTimeout(600);
  assert.ok(angDiff(await bearingOf(), b2) < 8, 'no further turning after compass off');
}
console.log('PASS rotation and compass (synthetic sensor events, no hardware)');

// Regression: renderer workaround, basemap switches, route rendering, mount/unmount, edit lock (owner)
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
await page.goto(origin + '/app/farm/map?example=owner');
await page.locator('.survey-place-button').first().waitFor();
const cdp2 = await ctx.newCDPSession(page);
const twist = async () => {
  const pt = (deg, id) => ({ x: 195 + 90 * Math.cos(deg * Math.PI / 180), y: 450 + 90 * Math.sin(deg * Math.PI / 180), id });
  await cdp2.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(0, 1), pt(180, 2)] });
  for (let a = 5; a <= 70; a += 5) await cdp2.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(a, 1), pt(180 + a, 2)] });
  await cdp2.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
};
await twist();
assert.ok(Math.abs(await bearingOf()) > 25);
for (const base of ['מפת דרכים', 'לוויין', 'תצלום אוויר']) {
  await button('שכבות המפה').click();
  await page.getByRole('radio', { name: base, exact: true }).check();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  assert.ok(await page.locator('.survey-place-button').count() > 0, 'places render on ' + base + ' while rotated');
}
await button('מסלול בחווה').click();
await page.getByLabel('מוצא', { exact: true }).selectOption({ label: 'ליד הכניסה' });
await page.getByLabel('יעד', { exact: true }).selectOption({ label: 'חממה' });
await page.getByRole('button', { name: 'מיקוד במסלול', exact: true }).click();
await page.waitForTimeout(600);
const blue = await page.evaluate(() => [...document.querySelectorAll('.leaflet-container canvas')].reduce((n, c) => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 31) < 6 && Math.abs(d[i + 1] - 95) < 6 && Math.abs(d[i + 2] - 191) < 6 && d[i + 3] > 200) n++;
  return n;
}, 0));
assert.ok(blue > 200, 'route drawn while rotated (' + blue + ')');
await shot('53-route-while-rotated');
// edit lock: entering edit mode resets north and blocks rotation
await button('עריכה למנהלים').click();
await page.waitForTimeout(500);
assert.equal(await page.locator('.fm-north').count(), 0, 'edit mode resets north');
await twist();
assert.equal(await page.locator('.fm-north').count(), 0, 'no rotation in edit mode');
await shot('54-edit-mode-north-up');
await page.getByRole('button', { name: /סיום עריכה|חזרה למפה/ }).first().click();
await page.waitForTimeout(400);
await twist();
assert.ok(Math.abs(await bearingOf()) > 25, 'rotation available again after edit');
// unmount/mount the map screen
await page.getByRole('button', { name: 'החווה' }).first().click();
await page.waitForTimeout(500);
await page.getByRole('button', { name: 'מפה', exact: true }).first().click();
await page.locator('.survey-place-button').first().waitFor();
assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | ').slice(0, 300));
console.log('PASS rotation regressions and edit lock');

// Landscape phone: layers, directions and the locate/fit rail must not overlap
await page.setViewportSize({ width: 740, height: 390 });
await page.goto(origin + '/app/farm/map?example=owner');
await page.locator('.survey-place-button').first().waitFor();
const boxes = await page.evaluate(() => ['[aria-label="שכבות המפה"]', '[aria-label="מסלול בחווה"]', '.fm-locate', '.fm-fit'].map((q) => { const b = document.querySelector(q).getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; }));
for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
  const [a, b] = [boxes[i], boxes[j]];
  assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], 'controls overlap in landscape: ' + i + ',' + j);
}
console.log('PASS landscape controls');
await browser.close();
