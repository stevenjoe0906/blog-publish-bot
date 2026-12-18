import { mkdir,chmod,realpath } from 'node:fs/promises';
import { join,relative,isAbsolute } from 'node:path';
import { loadBotConfig } from './config.js';
import { BotStore } from './store.js';
import { BotWorker } from './worker.js';
import { BotRelay } from './relay.js';
process.umask(0o077);
async function main(){
  const config=await loadBotConfig();
  await mkdir(config.dataDir,{recursive:true,mode:0o700});
  const rel=relative(config.blogRoot,await realpath(config.dataDir));
  if(!rel||(!rel.startsWith('../')&&!isAbsolute(rel)))throw new Error('Data directory must be outside source checkout.');
  await chmod(config.dataDir,0o700);
  const store=new BotStore(join(config.dataDir,'bot.sqlite'),config.pubkey);
  await chmod(join(config.dataDir,'bot.sqlite'),0o600);
  // Private data lives in a 0700 directory; build/static output needs normal read permissions.
  process.umask(0o022);
  const worker=new BotWorker(config,store);
  const relay=new BotRelay(config,store,event=>worker.accept(event));
  let active:Promise<void>|undefined,stopping=false;
  const timer=setInterval(()=>{
    if(!stopping&&relay.isReady()&&!worker.busy)active=worker.tick(events=>relay.publish(events));
  },1000);
  for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>{
    if(stopping)return;stopping=true;clearInterval(timer);
    void (async()=>{await active;relay.stop();store.close();process.exit(0);})();
  });
  console.info('Blog bot account: '+config.pubkey);
  await relay.connect();
}
main().catch(()=>{console.error('Bot startup failed. Check .env, secret files, blog checkout and data directory.');process.exitCode=1;});
