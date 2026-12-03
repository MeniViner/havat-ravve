import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const js = (await build({
  stdin: { resolveDir: process.cwd(), contents: `
    import {teamLinkUrl} from './src/app/v2/data/invite';
    import {vendorRegistrationUrl} from './src/app/v2/data/vendorApplications';
    window.links = [teamLinkUrl('t-demotest123456'), vendorRegistrationUrl()];` },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', external: ['/assets/*'],
})).outputFiles.find(f => f.path.endsWith('.js') || f.path === '<stdout>').text;
const browser = await chromium.launch({channel:'chrome', headless:true});
try {
  for (const native of [false, true]) {
    const origin = native ? 'https://localhost' : 'https://farm-preview.example';
    const published = native ? 'https://havat-ravve.web.app' : origin;
    const page = await browser.newPage();
    if (native) await page.addInitScript(() => { window.androidBridge = {}; });
    await page.route('**/*', route => route.fulfill({status:200, contentType:'text/html',body:'<!doctype html><html lang="he"></html>'}));
    await page.goto(origin + '/app/'); await page.addScriptTag({content:js});
    assert.deepEqual(await page.evaluate(() => window.links), [published + '/app/login?k=t-demotest123456', published + '/app/vendor-registration']);
    await page.close();
  }
  console.log('PASS team and vendor invitations use the public host in Android and retain the website origin in the browser');
} finally { await browser.close(); }
