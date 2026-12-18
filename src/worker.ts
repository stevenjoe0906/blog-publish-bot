import type { NostrEvent } from 'nostr-tools';
import { readMessage,wrapMessage,type Message } from './quiet/chat.js';
import { download,imageName,validateImage } from './attachments.js';
import { metadata,prepareMarkdown,missingImages,type Draft } from './model.js';
import type { BotConfig } from './config.js';
import { BotStore,type Asset } from './store.js';
import { Publisher } from './publish.js';
import { safeError } from './process.js';
const MAX_DRAFT_IMAGES=200*1024*1024;
const MAX_MARKDOWN=2*1024*1024;
const help='New Blog — create an article\nDeploy — publish existing source\nStatus — current draft or deployment\nCancel — discard an unfinished draft\nRetry — resume a failed publishing step\nHelp — commands';
const collecting=(d:Draft)=>['metadata','content','images','upload'].includes(d.phase);
type Action={draft?:Draft;reply:string;asset?:Asset;clear?:boolean};
export class BotWorker{
  busy=false;
  readonly publisher:Publisher;
  constructor(readonly config:BotConfig,readonly store:BotStore,
    readonly fetchFile=download, readonly log:(s:string)=>void=console.info){
    this.publisher=new Publisher(config);
  }
  accept(event:NostrEvent,now=Date.now()){
    if(event?.kind!==1059)return false;
    let m:Message;try{m=readMessage(event,this.config.sk);}catch{return false;}
    if(m.recipient!==this.config.pubkey||m.sender===this.config.pubkey||!this.config.allowed.has(m.sender))return false;
    if(m.time<this.store.started||m.time>Math.floor(now/1000)+300)return false;
    if(!m.body.text.trim()&&!m.body.attachment)return false;
    this.store.enqueue(m.id,m.sender,event,m.time*1000);return true;
  }
  wraps(text:string){return wrapMessage(this.config.sk,[...this.config.allowed][0],{v:1,text:text.slice(0,7800)}).wraps;}
  async action(m:Message,draft:Draft|undefined):Promise<Action>{
    const text=m.body.text, a=m.body.attachment, cmd=a?'':text.trim().toLowerCase();
    const say=(reply:string,d=draft):Action=>({draft:d,reply});
    if(cmd==='help')return say(help);
    if(cmd==='status')return say(draft?
      'Status: '+draft.phase+(draft.meta?'\nArticle: '+draft.meta.title:'')+'\nImages: '+this.store.names().length+(draft.error?'\nLast error: '+draft.error:''):
      'Idle. Send New Blog or Deploy.');
    if(cmd==='cancel'){
      if(!draft)return say('No unfinished draft.');
      if(!collecting(draft))return say('Publishing has started. Cancel is unavailable; resolve any error and send Retry.');
      return {reply:'Draft discarded.',clear:true};
    }
    if(cmd==='retry'){
      if(!draft?.error)return say('No failed publishing step to retry.');
      const deploying=draft.phase==='deploying';
      return say(deploying?'Retrying deployment.':'Retrying '+draft.phase+'…',{...draft,error:undefined,...(deploying?{phase:'deploy',retryDeploy:true}:{})});
    }
    if(cmd==='new blog'||cmd==='deploy'){
      if(draft)return say('A task is already active. Send Status, Cancel (draft only), or Retry.');
      return {draft:{id:m.id,phase:cmd==='deploy'?'sync':'metadata',standalone:cmd==='deploy'},clear:true,
        reply:cmd==='deploy'?'Starting IPFS deployment…':'Please provide metadata:\ntitle: xxx; tag: xxx; path: xxx'};
    }
    if(!draft)return say('Send New Blog or Deploy to get started. Send Help for commands.');
    if(!collecting(draft))return say('Publishing task active. Send Status or Retry if it failed.');
    if(draft.phase==='metadata'){
      if(a)throw new Error('Send metadata as text.');
      const meta=metadata(text);
      return say('Metadata saved. Send blog text or a blog.md file.',{...draft,meta,phase:'content'});
    }
    if(draft.phase==='content'){
      let content=text;
      if(a){
        if(a.name.toLowerCase()!=='blog.md'||!['application/octet-stream','text/plain','text/markdown'].includes(a.type)||a.size>MAX_MARKDOWN)
          throw new Error('Send a UTF-8 blog.md file (up to 2 MiB).');
        const bytes=await this.fetchFile(a,this.config);
        content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      }
      content=prepareMarkdown(content,draft.meta!);
      return say('Blog content saved. Any images? (Yes or No)',{...draft,content,phase:'images'});
    }
    if(cmd==='yes' && draft.phase==='images')return say('Send images one by one. Send Image Sent when finished.',{...draft,phase:'upload'});
    if((cmd==='no'&&draft.phase==='images')||cmd==='image sent'){
      const missing=missingImages(draft.content!,this.store.names());
      if(missing.length)return say('Missing local images: '+missing.join(', ')+'. Send the images and then Image Sent.',{...draft,phase:'upload'});
      return say('Starting blog publishing…',{...draft,phase:'sync'});
    }
    if(a){
      if(a.sticker||!a.type.startsWith('image/')&&a.type!=='application/octet-stream')throw new Error('Send an image file.');
      const name=imageName(a);
      if(this.store.names().includes(name))throw new Error('Image already received: '+name);
      if(a.size+this.store.size()>MAX_DRAFT_IMAGES)throw new Error('Draft images exceed the total 200 MiB limit.');
      const data=await this.fetchFile(a,this.config);validateImage(data,name);
      return {draft:{...draft,phase:'upload'},asset:{name,data},reply:'Saved: '+name+'\nImages received: '+(this.store.names().length+1)};
    }
    return say('Send an image, or send '+(draft.phase==='images'?'Yes or No.':'Image Sent when finished.'));
  }
  async tick(publish:(events:NostrEvent[])=>Promise<void>){
    if(this.busy)return;this.busy=true;
    try{
      const out=this.store.outbox();
      if(out){await publish(JSON.parse(out.wraps));this.store.delivered(out.id);return;}
      let draft=this.store.draft();
      if(draft&&!collecting(draft)&&!draft.error){
        try{
          if(draft.phase!=='complete'){
            await this.publisher.execute(draft,this.store.assets(),next=>{this.store.update(next);draft=next;});
          }
          if(draft.phase==='complete'){
            const reply=(draft.standalone?'Deployment':'Blog publication')+' successful.\n'+
              (draft.meta?'Title: '+draft.meta.title+'\nPath: '+draft.meta.year+'/'+draft.meta.path+'\nImages: '+this.store.names().length+'\n':'')+
              'IPFS: Published\nGit: Synchronized'+(draft.cid?'\nCID: '+draft.cid:'')+(draft.warning?'\nWarning: '+draft.warning:'');
            this.store.update(undefined,this.wraps(reply),undefined,undefined,true);
          }
        }catch(e){
          const error=safeError(e);const partial=['rss','rssPush','complete'].includes(draft!.phase);
          this.store.update({...draft!,error},this.wraps((partial?'IPFS published; Git/RSS synchronization failed.':'Publishing stopped at '+draft!.phase+'.')+'\n'+error+'\nSend Retry after resolving the error.'));
        }
        return;
      }
      const job=this.store.pending();if(!job)return;
      if(!this.config.allowed.has(job.sender)){this.store.discard(job.id);return;}
      let action:Action;
      try{const m=readMessage(JSON.parse(job.event),this.config.sk);
        if(m.sender!==job.sender||m.recipient!==this.config.pubkey){this.store.discard(job.id);return;}
        action=await this.action(m,draft);
      }catch(e){action={draft,reply:'Could not process message: '+safeError(e)};}
      this.store.update(action.draft,this.wraps(action.reply),job.id,action.asset,action.clear);
    }catch{this.log('bot-worker-retrying');}
    finally{this.busy=false;}
  }
}
