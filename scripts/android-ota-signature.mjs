import { execFileSync } from 'node:child_process';
import { createPublicKey, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./android-ota-recovery.swift', import.meta.url));
const spki = key => key.export({ format: 'der', type: 'spki' }).toString('base64');
export async function otaSigner(source) {
  if (source === '--keychain-recovery') {
    const der = execFileSync('/usr/bin/swift', [helper, 'public']);
    return { publicKey: spki(createPublicKey({ key: der, type: 'pkcs1', format: 'der' })),
      sign: payload => execFileSync('/usr/bin/swift', [helper, 'sign'], { input: Buffer.from(payload) }).toString('base64') };
  }
  const privateKey = await readFile(source);
  return { publicKey: spki(createPublicKey(privateKey)), sign: payload => sign('sha256', Buffer.from(payload), privateKey).toString('base64') };
}
