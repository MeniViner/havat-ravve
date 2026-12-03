import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { androidOtaAsset } from '../src/app/android-ota-manifest.ts';
import { otaSigner } from './android-ota-signature.mjs';
import { androidOtaPublicKey, androidOtaRecoveryPublicKey } from '../src/app/android-ota-key.ts';
import { assertAndroidOtaCompatible } from './android-ota-compat.mjs';
import { androidOtaContract } from './android-ota-contract.mjs';

const app = 'com.menis10tec.havatravve';
const channel = 'android-ota-stable';
const positive = (text) => /^[1-9][0-9]*$/.test(text ?? '') && Number.isSafeInteger(Number(text));

const [nativeBuild, revisionArg, signer, baseline, ...options] = process.argv.slice(2);
if (!positive(nativeBuild) || !positive(revisionArg) || !signer || !baseline)
  throw Error('Expected <versionCode> <revision> <--prepare|key-path> <full-native-commit> [--max-build=N] [--reset] [--delegation=certificate.json]');
assertAndroidOtaCompatible(nativeBuild, baseline);
const revision = Number(revisionArg);
const shared = Number(nativeBuild) >= 12;
let reset = false, maximum, delegationPath;
for (const arg of options) {
  if (!shared) throw Error('Legacy channels require an exact native build.');
  if (arg === '--reset') reset = true;
  else if (arg.startsWith('--max-build=') && positive(arg.slice(12)) && Number(arg.slice(12)) >= Number(nativeBuild)) maximum = Number(arg.slice(12));
  else if (arg.startsWith('--delegation=') && arg.slice(13)) delegationPath = arg.slice(13);
  else throw Error('Unknown or invalid option: ' + arg);
}
const contract = shared ? androidOtaContract() : undefined;
if (shared && contract !== androidOtaContract(process.cwd(), baseline)) throw Error('Native contract differs from the installed baseline.');
let key, delegation;
if (signer !== '--prepare') {
  key = await otaSigner(signer);
  const actual = key.publicKey;
  const roots = shared ? [androidOtaPublicKey, androidOtaRecoveryPublicKey] : [androidOtaPublicKey];
  if (delegationPath) {
    delegation = JSON.parse(await readFile(delegationPath, 'utf8'));
    const authorized = roots.some(value => verify('sha256', Buffer.from(delegation.payload),
      createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' }), Buffer.from(delegation.signature, 'base64')));
    if (!authorized)
      throw Error('Invalid signing-key certificate.');
    const c = JSON.parse(delegation.payload);
    if (c.publicKey !== actual || c.purpose !== 'ota-signing-key' || c.app !== app || c.channel !== channel
      || !positive(String(c.fromRevision)) || !positive(String(c.toRevision)) || c.fromRevision > revision || revision > c.toRevision)
      throw Error('Signing-key certificate does not cover this release.');
  } else if (!roots.includes(actual)) throw Error('Signing key does not match the Android app.');
} else if (delegationPath) throw Error('Supply a delegation when signing.');
const parent = resolve('.build/android-ota', shared ? channel : nativeBuild);
await mkdir(parent, { recursive: true });
const staging = await mkdtemp(resolve(parent, '.preparing-'));
const output = resolve(parent, String(revision) + (key ? '' : '-unsigned'));
try {
  let content = {};
  if (!reset) {
    execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
    execFileSync(process.execPath, ['scripts/build-native.mjs'], { stdio: 'inherit' });
    const zip = resolve(staging, androidOtaAsset(revision));
    // Fix order, metadata and timestamps so an approved preview can be signed byte for byte.
    execFileSync('python3', ['-c', [
      'import pathlib,sys,zipfile',
      'root=pathlib.Path(".build/native")',
      'paths=sorted(p for p in root.rglob("*") if p.is_file())',
      'if sys.argv[2]=="shared":',
      ' allowed=set("html js mjs css json txt webmanifest svg png jpg jpeg webp avif gif ico woff woff2 ttf wasm mp3 mp4 ogg".split())',
      ' if len(paths)>512 or sum(p.stat().st_size for p in paths)>64*1024*1024: raise ValueError("Native unpack limit exceeded")',
      ' if any(p.suffix[1:].lower() not in allowed or len(p.relative_to(root).as_posix())>240 for p in paths): raise ValueError("Unsupported native web asset")',
      'with zipfile.ZipFile(sys.argv[1],"x",compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:',
      ' for path in paths:',
      '  info=zipfile.ZipInfo(path.relative_to(root).as_posix(),(2020,1,1,0,0,0))',
      '  info.external_attr=0o100644 << 16',
      '  z.writestr(info,path.read_bytes(),compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)',
    ].join('\n'), zip, shared ? 'shared' : 'legacy']);
    const bytes = await readFile(zip);
    if (shared && bytes.length > 16 * 1024 * 1024) throw Error('Bundle exceeds the native download limit.');
    content = { sha256: createHash('sha256').update(bytes).digest('hex'), ...(shared ? { size: bytes.length } : {}) };
  }
  const payload = JSON.stringify(shared ? {
    schema: 2, app, channel, contract, minNativeBuild: Number(nativeBuild),
    ...(maximum ? { maxNativeBuild: maximum } : {}), revision, action: reset ? 'reset' : 'install', ...content,
  } : { app, nativeBuild, revision, ...content });
  if (key) {
    let preview;
    try { preview = await readFile(resolve(parent, revision + '-unsigned/payload.json'), 'utf8'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (preview && preview.trim() !== payload) throw Error('Output differs from the prepared preview. Review a fresh revision.');
    const signature = key.sign(payload);
    await writeFile(resolve(staging, 'current.json'), JSON.stringify({ payload, signature, ...(delegation ? { delegation } : {}) }) + '\n');
  } else {
    await writeFile(resolve(staging, 'payload.json'), payload + '\n');
  }
  await rename(staging, output);
  console.log('Compatible with native baseline', baseline, 'build', nativeBuild, 'contract', contract || 'legacy');
  console.log(key ? 'Signed release:' : 'Unsigned release preview:', output);
} finally {
  await rm(staging, { recursive: true, force: true });
}
