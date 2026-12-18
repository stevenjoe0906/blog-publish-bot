import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { generateSecretKey,getPublicKey,wrapMessage,readMessage,encryptFile, type Attachment } from '../src/quiet/chat.js';
import { PART_BYTES } from '../src/quiet/file-types.js';
import { metadata,prepareMarkdown,missingImages } from '../src/model.js';
import { download } from '../src/attachments.js';
import { BotStore } from '../src/store.js';
import { BotWorker } from '../src/worker.js';
import type { BotConfig } from '../src/config.js';
import type { NostrEvent } from 'nostr-tools';

const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const png=Buffer.from('89504e470d0a1a0a000102','hex');
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'quiet-blog-test-'));
  const repo=join(root,'blog'),remote=join(root,'remote.git'),dataDir=join(root,'data'),script=join(root,'deploy.sh');
  await mkdir(repo);await mkdir(dataDir);git(root,'init','--bare',remote);git(repo,'init','-b','main');
  git(repo,'config','user.email','test@example.invalid');git(repo,'config','user.name','Test');
  await mkdir(join(repo,'content'));await mkdir(join(repo,'public'));
  await writeFile(join(repo,'content/index.json'),'[]\n');await writeFile(join(repo,'public/rss.xml'),'original\n');
  git(repo,'add','.');git(repo,'commit','-m','Initial');git(repo,'remote','add','origin',remote);git(repo,'push','-u','origin','main');
  await writeFile(script,'#!/bin/bash\nset -e\nprintf "rss update\\n" > public/rss.xml\necho "New CID generated: bafytest"\necho "==> Step 9: Cleaning up old pin & running garbage collection..."\n');
  const owner=generateSecretKey(),sk=generateSecretKey();
  const config:BotConfig={sk,pubkey:getPublicKey(sk),allowed:new Set([getPublicKey(owner)]),blogRoot:repo,script,dataDir,timeout:10000,
    lockPath:join(repo,'.git/deploy.lock'),relay:'ws://localhost:8081/',inboxRelay:'ws://localhost:8081/',mediaOrigin:'http://localhost:3001',accessToken:undefined,accessTokenFile:undefined};
  return {root,repo,remote,script,dataDir,owner,config,cleanup:()=>rm(root,{recursive:true,force:true})};
}
test('UTC metadata, validation and date insertion',()=>{
  const m=metadata('title: Test; tag: Life; path: test',new Date('2026-12-31T23:59:59Z'));
  assert.equal(m.year,2026);assert.equal(m.created_at,'2026-12-31 23:59:59');assert.equal(m.timestamp,1798761599);
  assert.throws(()=>metadata('title: Bad; tag: Life; path: ../bad'));
  assert.equal(prepareMarkdown('# H\n\nbody',m),'# H\n\n*Created at 2026-12-31 23:59:59 UTC*\n\nbody');
  const existing='# H\n\n*Created at 2020-01-01 00:00:00 UTC*\n\ntext';
  assert.equal(prepareMarkdown(existing,m),existing);
  assert.deepEqual(missingImages('![x](./image.png) ![y](https://a.com/a.png)',[]),['image.png']);
});
test('real multipart AES-GCM download and original bytes',async()=>{
  const f=await fixture();try{
    const original=Buffer.alloc(PART_BYTES+12,23);const map=new Map<string,Buffer>();
    const parts=[];
    for(const chunk of [original.subarray(0,PART_BYTES),original.subarray(PART_BYTES)]){
      const encrypted=await encryptFile(Uint8Array.from(chunk).buffer);
      const bytes=Buffer.from(encrypted.ciphertext),path='/api/media/'+createHash('sha256').update(bytes).digest('hex');
      map.set(path,bytes);parts.push({path,key:encrypted.key,iv:encrypted.iv});
    }
    const a:Attachment={...parts[0],parts:parts.slice(1),name:'blog.md',type:'application/octet-stream',size:original.length};
    const mock:typeof fetch=async (url)=>new Response(new Uint8Array(map.get(new URL(String(url)).pathname)!));
    assert.deepEqual(await download(a,f.config,mock),original);
    await assert.rejects(download({...a,key:'00'.repeat(32)},f.config,mock));
    const wraps=wrapMessage(f.owner,f.config.pubkey,{v:1,text:'',attachment:a}).wraps;
    assert.equal(readMessage(wraps.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===f.config.pubkey))!,f.config.sk).body.attachment?.name,'blog.md');
  }finally{await f.cleanup();}
});
test('publish through encrypted messages, persistent resume, original images, Git and RSS',async()=>{
  const f=await fixture();let store=new BotStore(join(f.dataDir,'db.sqlite'),f.config.pubkey);
  try{
    let worker=new BotWorker(f.config,store,async a=>a.name==='blog.md'?Buffer.from('# Test\n\n![chart](chart.png)\n'):png);
    const replies:string[]=[];
    const publish=async(events:NostrEvent[])=>{const event=events.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===getPublicKey(f.owner)))!;replies.push(readMessage(event,f.owner).body.text);};
    async function send(text:string,attachment?:Attachment){
      const event=wrapMessage(f.owner,f.config.pubkey,{v:1,text,attachment}).wraps.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===f.config.pubkey))!;
      assert.equal(worker.accept(event),true);assert.equal(worker.accept(event),true); // duplicate must not repeat
      await worker.tick(publish);await worker.tick(publish);
    }
    const fake={path:'/api/media/'+'0'.repeat(64),key:'0'.repeat(64),iv:'0'.repeat(24)};
    await send('New Blog');await send('title: Test; tag: Tech; path: test');
    assert.deepEqual(JSON.parse(await readFile(join(f.repo,'content/index.json'),'utf8')),[]);
    await send('',{...fake,type:'application/octet-stream',name:'blog.md',size:40});
    await send('No');assert.match(replies.at(-1)!,/Missing local images/);
    await send('',{...fake,type:'image/png',name:'chart.png',size:png.length});
    store.close();store=new BotStore(join(f.dataDir,'db.sqlite'),f.config.pubkey);worker=new BotWorker(f.config,store);
    await send('Image Sent');
    assert.equal(store.draft()?.phase,'sync');
    await worker.tick(publish);await worker.tick(publish);
    assert.equal(store.draft(),undefined);assert.match(replies.at(-1)!,/successful/);
    const metas=JSON.parse(await readFile(join(f.repo,'content/index.json'),'utf8')),m=metas[0];
    assert.equal(m.path,'test');assert.deepEqual(await readFile(join(f.repo,'content',String(m.year),'test','chart.png')),png);
    assert.match(await readFile(join(f.repo,'content',String(m.year),'test','blog.md'),'utf8'),/Created at/);
    assert.equal(git(f.repo,'log','-1','--format=%s'),'Updated rss.xml');
    assert.equal(git(f.repo,'rev-parse','HEAD'),git(f.repo,'rev-parse','origin/main'));
    assert.equal(git(f.repo,'status','--porcelain'),'');
    // Standalone deploy must not create another article or redundant RSS commit.
    const head=git(f.repo,'rev-parse','HEAD');await send('Deploy');await worker.tick(publish);await worker.tick(publish);
    assert.equal(git(f.repo,'rev-parse','HEAD'),head);
    assert.match(replies.at(-1)!,/Deployment successful/);
  }finally{store.close();await f.cleanup();}
});
test('deployment failure persists; explicit retry handles already generated RSS',async()=>{
  const f=await fixture();const store=new BotStore(join(f.dataDir,'db.sqlite'),f.config.pubkey);
  try{
    const worker=new BotWorker(f.config,store);const replies:string[]=[];
    const publish=async(events:NostrEvent[])=>{replies.push(readMessage(events.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===getPublicKey(f.owner)))!,f.owner).body.text);};
    const send=async(text:string)=>{worker.accept(wrapMessage(f.owner,f.config.pubkey,{v:1,text}).wraps.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===f.config.pubkey))!);await worker.tick(publish);await worker.tick(publish);};
    await writeFile(f.script,'printf "failed rss\\n" > public/rss.xml\nexit 1\n');
    await send('Deploy');await worker.tick(publish);await worker.tick(publish);
    assert.equal(store.draft()?.phase,'deploying');assert.match(store.draft()?.error||'',/Deployment failed/);
    assert.match(replies.at(-1)!,/Publishing stopped/);
    await writeFile(f.script,'printf "recovered rss\\n" > public/rss.xml\necho "New CID generated: bafytest"\n');
    await send('Retry');await worker.tick(publish);await worker.tick(publish);
    assert.equal(store.draft(),undefined);assert.match(replies.at(-1)!,/successful/);
    assert.equal(git(f.repo,'log','-1','--format=%s'),'Updated rss.xml');
  }finally{store.close();await f.cleanup();}
});
test('unauthorized messages, cancellation and unsafe checkout',async()=>{
  const f=await fixture();const store=new BotStore(join(f.dataDir,'db.sqlite'),f.config.pubkey);
  try{
    const worker=new BotWorker(f.config,store);
    const event=wrapMessage(generateSecretKey(),f.config.pubkey,{v:1,text:'Deploy'}).wraps.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===f.config.pubkey))!;
    assert.equal(worker.accept(event),false);
    const publish=async()=>{};
    async function send(text:string){const e=wrapMessage(f.owner,f.config.pubkey,{v:1,text}).wraps.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===f.config.pubkey))!;worker.accept(e);await worker.tick(publish);await worker.tick(publish);}
    await send('New Blog');await send('Cancel');assert.equal(store.draft(),undefined);
    await writeFile(join(f.repo,'unrelated.txt'),'uncommitted');
    await send('Deploy');await worker.tick(publish);
    assert.match(store.draft()?.error||'',/uncommitted/);
    assert.equal(await readFile(join(f.repo,'unrelated.txt'),'utf8'),'uncommitted');
  }finally{store.close();await f.cleanup();}
});
test('relay registration, encrypted reply and deduplication over a local WebSocket',async()=>{
  const {WebSocketServer}=await import('ws');
  const {BotRelay}=await import('../src/relay.js');
  const f=await fixture();const store=new BotStore(join(f.dataDir,'db.sqlite'),f.config.pubkey);
  const server=new WebSocketServer({port:0});let socket:import('ws').WebSocket|undefined;
  const events:NostrEvent[]=[];
  server.on('connection',ws=>{socket=ws;ws.on('message',raw=>{
    const frame=JSON.parse(raw.toString());if(frame[0]==='REQ')ws.send(JSON.stringify(['EOSE',frame[1]]));
    if(frame[0]==='EVENT'){events.push(frame[1]);ws.send(JSON.stringify(['OK',frame[1].id,true,'']));}
  });});
  const address=server.address();assert.ok(address&&typeof address!=='string');f.config.relay='ws://127.0.0.1:'+address.port;
  const worker=new BotWorker(f.config,store);const relay=new BotRelay(f.config,store,event=>worker.accept(event),()=>{});
  async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw new Error('Relay test timed out');}
  try{
    await relay.connect();await until(()=>relay.isReady());assert.equal(events[0].kind,10050);
    const incoming=wrapMessage(f.owner,f.config.pubkey,{v:1,text:'Help'}).wraps.find(e=>e.tags.some(t=>t[0]==='p'&&t[1]===f.config.pubkey))!;
    const payload=JSON.stringify(['EVENT','bot-inbox',incoming]);socket!.send(payload);socket!.send(payload);
    await until(()=>!!store.pending());await worker.tick(e=>relay.publish(e));await worker.tick(e=>relay.publish(e));
    assert.equal(events.length,3);assert.match(readMessage(events.find(e=>e.kind===1059&&e.tags.some(t=>t[0]==='p'&&t[1]===getPublicKey(f.owner)))!,f.owner).body.text,/New Blog/);
    assert.equal(store.pending(),undefined);assert.equal(store.outbox(),undefined);
  }finally{relay.stop();await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();await f.cleanup();}
});
