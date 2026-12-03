// Mint a bounded operational slot using the offline issuer. Only the certificate is distributable.
import { createPublicKey } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { otaSigner } from './android-ota-signature.mjs';
import { androidOtaPublicKey, androidOtaRecoveryPublicKey } from '../src/app/android-ota-key.ts';

const [issuerPath, publicPemPath, first, last, output] = process.argv.slice(2);
if (!output || ![first,last].every(s => /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s))) || Number(first) > Number(last))
  throw Error('Expected <issuer-key> <new-public-key.pem> <first-revision> <last-revision> <certificate.json>');
const issuer = await otaSigner(issuerPath);
if (![androidOtaPublicKey, androidOtaRecoveryPublicKey].includes(issuer.publicKey)) throw Error('Issuer does not match the built-in trust anchor.');
const target = createPublicKey(await readFile(publicPemPath));
if (target.asymmetricKeyType !== 'rsa' || target.asymmetricKeyDetails.modulusLength < 2048) throw Error('Use an RSA public key of at least 2048 bits.');
const payload = JSON.stringify({ purpose: 'ota-signing-key', app: 'com.menis10tec.havatravve', channel: 'android-ota-stable',
  publicKey: target.export({ format: 'der', type: 'spki' }).toString('base64'), fromRevision: Number(first), toRevision: Number(last) });
await writeFile(output, JSON.stringify({ payload, signature: issuer.sign(payload) }) + '\n', { flag: 'wx' });
