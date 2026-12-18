import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { nsecEncode, npubEncode } from 'nostr-tools/nip19';
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

const secret = generateSecretKey();
const publicKeyHex = getPublicKey(secret);
const nsec = nsecEncode(secret);
const args = process.argv.slice(2);
if (args.length === 2 && args[0] === '--out') {
  await mkdir(dirname(args[1]), {recursive: true, mode: 0o700});
  if ((await stat(dirname(args[1]))).mode & 0o077) throw new Error('The key directory must be private; run chmod 700 on it first.');
  // The private parent directory protects the host file. Compose file secrets
  // must be readable by the unprivileged container user; never overwrite a key.
  await writeFile(args[1], nsec + '\n', {mode: 0o600, flag: 'wx'});
  console.log(JSON.stringify({npub: npubEncode(publicKeyHex), publicKeyHex, keyFile: args[1]}, null, 2));
} else if (args.length === 0) {
  console.log(JSON.stringify({nsec, npub: npubEncode(publicKeyHex), publicKeyHex}, null, 2));
} else {
  console.error('Usage: pnpm keys:generate [--out secrets/bot.nsec]');
  process.exitCode = 1;
}

