import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { androidOtaContract } from '../scripts/android-ota-contract.mjs';
import { assertAndroidOtaCompatible } from '../scripts/android-ota-compat.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'havat-ota-'));
const write = (path, data) => writeFileSync(join(cwd, path), data);
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const gradle = 'versionCode 9\n';
const lock = (native, web) => JSON.stringify({ packages: {
  'node_modules/@capgo/capacitor-updater': { version: native },
  'node_modules/react': { version: web },
} });

try {
  git('init', '-q');
  mkdirSync(join(cwd, 'android/app'), { recursive: true });
  mkdirSync(join(cwd, 'src/app'), { recursive: true });
  write('android/app/build.gradle', gradle);
  write('capacitor.config.json', '{}');
  write('src/app/android-ota-key.ts', 'original key');
  const pkg = JSON.stringify({ dependencies: { '@capgo/capacitor-updater': '8.54.2' } });
  write('package.json', pkg);
  write('package-lock.json', lock('8.54.2', '19.2.6'));
  git('add', '.');
  git('-c', 'user.name=OTA Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Native AAB baseline');
  const baseline = git('rev-parse', 'HEAD').trim();
  const check = (build = '9', sha = baseline) => assertAndroidOtaCompatible(build, sha, cwd);
  check();
  const contract = androidOtaContract(cwd, baseline);
  assert.equal(androidOtaContract(cwd), contract);
  write('android/app/build.gradle', 'versionCode 12\n');
  assert.equal(androidOtaContract(cwd), contract, 'version-only rebuilds share the native contract');
  write('android/app/build.gradle', gradle);
  assert.throws(() => check('9', 'main'), /full commit SHA/);
  assert.throws(() => check('8'), /versionCode/);

  write('src/app/view.ts', 'web feature');
  write('package-lock.json', lock('8.54.2', '19.2.7'));
  check();

  write('package-lock.json', lock('8.54.3', '19.2.7'));
  assert.notEqual(androidOtaContract(cwd), contract);
  assert.throws(check, /plugin dependency set changed/);
  write('package-lock.json', lock('8.54.2', '19.2.7'));
  write('package.json', JSON.stringify({ dependencies: { '@capacitor-community/example': '1.0.0' } }));
  assert.throws(check, /plugin dependency set changed/);
  write('package.json', pkg);

  for (const file of ['android/app/build.gradle', 'capacitor.config.json', 'src/app/android-ota-key.ts']) {
    write(file, file.endsWith('gradle') ? gradle + '// native alteration' : 'altered');
    assert.throws(check, /native files, Capacitor configuration or the OTA trust key changed/);
    git('checkout', '--', file);
  }
  write('android/app/new-native-file.txt', 'new native asset');
  assert.throws(check, /native files, Capacitor configuration or the OTA trust key changed/);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
console.log('PASS: OTA accepts compatible web updates and rejects native changes before packaging.');
