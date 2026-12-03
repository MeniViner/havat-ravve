import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The runtime and the publisher derive the same identifier. A version bump alone
// leaves it intact. Manifest, plugins, trust, Gradle and bridge changes all break it.
export function androidOtaContract(cwd = process.cwd(), ref) {
  const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: 24 * 1024 * 1024 });
  const read = (path) => ref ? git('show', ref + ':' + path) : readFileSync(resolve(cwd, path));
  const inputs = ['android', 'capacitor.config.json', 'src/app/android-ota-key.ts', 'scripts/android-ota-contract.mjs'];
  const paths = (ref ? git('ls-tree', '-rz', '--name-only', ref, '--', ...inputs)
    : git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...inputs))
    .toString().split('\0').filter(Boolean).sort();
  const hash = createHash('sha256');
  for (const path of paths) {
    let bytes = read(path);
    if (path === 'android/app/build.gradle') bytes = Buffer.from(bytes.toString()
      .replace(/^(\s*versionCode\s+)\d+\s*$/m, '$1<code>')
      .replace(/^(\s*versionName\s+)"[^"]+"\s*$/m, '$1<name>'));
    hash.update(path + '\0').update(createHash('sha256').update(bytes).digest());
  }
  const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'));
  const native = /^(?:@capacitor(?:-[^/]+)?\/|@capgo\/|capacitor-|cordova-)/;
  const entries = (values = {}) => Object.entries(values)
    .filter(([name, value]) => native.test(name.split('node_modules/').at(-1)) || value?.cordova)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  hash.update(JSON.stringify([entries(pkg.dependencies), entries(pkg.devDependencies), entries(lock.packages)]));
  return hash.digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log(androidOtaContract());
