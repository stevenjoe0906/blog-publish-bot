import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, resolve, relative } from 'node:path';
import { publicKey, secretKey, getPublicKey } from './quiet/chat.js';

function endpoint(value: string, protocols: string[], name: string) {
  const url = new URL(value);
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash || url.search) throw new Error('Invalid '+name);
  return url.href;
}
export async function loadBotConfig(env: Record<string,string|undefined> = process.env) {
  const key = env.BOT_NSEC_FILE ? (await readFile(env.BOT_NSEC_FILE,'utf8')).trim() : env.BOT_NSEC;
  if (!key) throw new Error('Set BOT_NSEC_FILE or BOT_NSEC');
  const sk=secretKey(key), pubkey=getPublicKey(sk);
  const allowed=new Set((env.BOT_ALLOWED_PUBKEYS||'').split(',').map(s=>s.trim()).filter(Boolean).map(publicKey));
  if (allowed.size!==1 || allowed.has(pubkey)) throw new Error('Set exactly one authorized owner distinct from the bot');
  const root=env.BLOG_ROOT || '/home/steven/dev/blog';
  const script=env.DEPLOY_SCRIPT_PATH;
  if (!script || !isAbsolute(script) || !isAbsolute(root)) throw new Error('Set absolute BLOG_ROOT and DEPLOY_SCRIPT_PATH');
  const blogRoot=await realpath(root);
  if (!(await stat(script)).isFile()) throw new Error('DEPLOY_SCRIPT_PATH is not a file');
  const dataDir=resolve(env.BOT_DATA_DIR||'./data');
  const rel=relative(blogRoot,dataDir);
  if (!rel || (!rel.startsWith('../')&&!isAbsolute(rel))) throw new Error('BOT_DATA_DIR must be outside the blog repository');
  const timeout=Number(env.DEPLOY_TIMEOUT_SECONDS||1800);
  if (!Number.isSafeInteger(timeout)||timeout<30||timeout>7200) throw new Error('Invalid DEPLOY_TIMEOUT_SECONDS');
  return {
    sk,pubkey,allowed,blogRoot,script,dataDir,timeout:timeout*1000,
    lockPath:resolve(env.DEPLOY_LOCK_PATH||blogRoot+'/.git/quiet-blog-deploy.lock'),
    relay:endpoint(env.NOSTR_RELAY_URL||'ws://127.0.0.1:8081',['ws:','wss:'],'NOSTR_RELAY_URL'),
    inboxRelay:endpoint(env.BOT_INBOX_RELAY_URL||env.NOSTR_RELAY_URL||'ws://127.0.0.1:8081',['ws:','wss:'],'BOT_INBOX_RELAY_URL'),
    mediaOrigin:new URL(endpoint(env.QUIET_APP_URL||'http://127.0.0.1:3001',['http:','https:'],'QUIET_APP_URL')).origin,
    accessToken:env.QUIET_ACCESS_TOKEN,accessTokenFile:env.QUIET_ACCESS_TOKEN_FILE,
  };
}
export type BotConfig=Awaited<ReturnType<typeof loadBotConfig>>;
