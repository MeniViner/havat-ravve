import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const nativePaths = ['android', 'capacitor.config.json', 'src/app/android-ota-key.ts', 'scripts/android-ota-contract.mjs'];
const nativePlugin = /^(?:@capacitor(?:-[^/]+)?\/|@capgo\/|capacitor-|cordova-)/;
const nativeEntries = (entries = {}, lock = false) =>
  Object.entries(entries).filter(([name]) => nativePlugin.test(lock ? name.split('node_modules/').at(-1) : name))
    .sort(([a], [b]) => a.localeCompare(b));

// Check the current working tree, not just HEAD, because the packager builds from disk.
export function assertAndroidOtaCompatible(nativeBuild, baseline, cwd = process.cwd()) {
  if (!/^[a-f0-9]{40}$/.test(baseline ?? '')) {
    throw Error('Provide the full commit SHA used to build the installed Android version.');
  }
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const file = (name) => readFileSync(`${cwd}/${name}`, 'utf8');
  const original = (name) => git('show', `${baseline}:${name}`);
  const versionCode = (gradle) => gradle.match(/\bversionCode\s+(\d+)/)?.[1];
  if (versionCode(original('android/app/build.gradle')) !== nativeBuild
    || versionCode(file('android/app/build.gradle')) !== nativeBuild) {
    throw Error('The installed baseline and current Android source must match the selected Play versionCode.');
  }
  if (git('diff', '--name-only', baseline, '--', ...nativePaths).trim()
    || git('ls-files', '--others', '--exclude-standard', '--', ...nativePaths).trim()) {
    throw Error('Android native files, Capacitor configuration or the OTA trust key changed; a Play build is required.');
  }
  const nativeDeps = (pkg, lock) => {
    pkg = JSON.parse(pkg);
    return JSON.stringify([
      nativeEntries(pkg.dependencies),
      nativeEntries(pkg.devDependencies),
      nativeEntries(JSON.parse(lock).packages, true),
    ]);
  };
  if (nativeDeps(file('package.json'), file('package-lock.json'))
    !== nativeDeps(original('package.json'), original('package-lock.json'))) {
    throw Error('The Capacitor/native plugin dependency set changed; a Play build is required.');
  }
}
