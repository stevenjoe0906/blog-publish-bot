import { mkdir, readFile, writeFile, lstat, realpath, rename } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { BotConfig } from './config.js';
import type { Draft,Meta } from './model.js';
import type { Asset } from './store.js';
import { run,withLock } from './process.js';
import { randomUUID } from 'node:crypto';

export class Publisher{
  constructor(readonly config:BotConfig){}
  async git(...args:string[]){
    const r=await run('git',args,this.config.blogRoot);
    if(r.truncated)throw new Error('Git output exceeded safety limit; review repository manually.');
    if(r.code)throw new Error('git '+args[0]+' failed ('+r.code+'): '+r.output.slice(-900));
    return r.output.trimEnd();
  }
  async head(){return this.git('rev-parse','HEAD');}
  async changed(){
    const out=await this.git('status','--porcelain=v1','-z','--untracked-files=all');
    return out.split('\0').filter(Boolean).map(s=>{if(s[0]==='R'||s[1]==='R'||s[0]==='C'||s[1]==='C')throw new Error('Unexpected Git rename/copy.');return s.slice(3);});
  }
  async clean(){if((await this.changed()).length)throw new Error('Blog repository has uncommitted changes. Resolve them before retrying.');}
  async scope(paths:string[]){
    const unexpected=(await this.changed()).filter(p=>!paths.includes(p));
    if(unexpected.length)throw new Error('Unexpected repository changes. Resolve them before retrying.');
  }
  async sync(){
    if(await realpath(await this.git('rev-parse','--show-toplevel'))!==this.config.blogRoot)throw new Error('BLOG_ROOT must be the repository root.');
    await this.clean();await this.git('symbolic-ref','--quiet','HEAD');
    await this.git('rev-parse','--abbrev-ref','@{upstream}');
    await this.git('pull','--ff-only');
    await this.clean();
    if(await this.git('rev-list','--count','@{upstream}..HEAD')!=='0')throw new Error('Local branch has unpushed commits. Resolve them before publishing.');
  }
  async exists(path:string){try{return await lstat(path);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}}
  async safeDir(rel:string){
    let current=this.config.blogRoot;
    for(const segment of rel.split('/')){
      current=join(current,segment);const s=await this.exists(current);
      if(s && (!s.isDirectory()||s.isSymbolicLink()))throw new Error('Unsafe blog directory: '+relative(this.config.blogRoot,current));
      if(!s)await mkdir(current);
    }
    return current;
  }
  async safeFile(rel:string){
    const p=join(this.config.blogRoot,rel),s=await this.exists(p);
    if(s&&(!s.isFile()||s.isSymbolicLink()))throw new Error('Unsafe file: '+rel);
    return p;
  }
  async index(){
    await this.safeDir('content');const path=await this.safeFile('content/index.json');
    const data=JSON.parse(await readFile(path,'utf8'));
    if(!Array.isArray(data)||data.some(x=>!x||typeof x!=='object'))throw new Error('Invalid content/index.json');
    return {path,data:data as Meta[]};
  }
  blogPath(d:Draft){return 'content/'+d.meta!.year+'/'+d.meta!.path;}
  async checkNew(d:Draft){
    const {data}=await this.index();
    if(data.some(x=>x.path===d.meta!.path&&Number(x.year)===d.meta!.year))throw new Error('Blog path already exists for that year.');
    await this.safeDir('content');
    const year='content/'+d.meta!.year;
    const yearStat=await this.exists(join(this.config.blogRoot,year));
    if(yearStat&&(!yearStat.isDirectory()||yearStat.isSymbolicLink()))throw new Error('Unsafe year directory.');
    if(await this.exists(join(this.config.blogRoot,this.blogPath(d))))throw new Error('Blog directory already exists.');
  }
  async atomic(path:string,data:Buffer|string){
    // Temp file in .git so an interruption does not dirty the working tree with temp files.
    const gitDir=await this.git('rev-parse','--absolute-git-dir');
    const temp=join(gitDir,'quiet-blog-'+randomUUID()+'.tmp');
    await writeFile(temp,data,{flag:'wx',mode:0o644});await rename(temp,path);
  }
  async materialize(d:Draft,assets:Asset[]){
    const base=this.blogPath(d),files=[[base+'/blog.md',Buffer.from(d.content!)] as const,...assets.map(a=>[base+'/'+a.name,a.data] as const)];
    const paths=['content/index.json',...files.map(x=>x[0])];
    await this.scope(paths);
    await this.safeDir(base);
    for(const [rel,data] of files){
      const path=await this.safeFile(rel);
      if(await this.exists(path)){
        if(!(await readFile(path)).equals(data))throw new Error('Refusing to overwrite '+rel);
      }else await this.atomic(path,data);
    }
    const {path,data}=await this.index();
    const found=data.find(x=>x.path===d.meta!.path&&Number(x.year)===d.meta!.year);
    if(found){
      if(JSON.stringify(found)!==JSON.stringify(d.meta))throw new Error('Conflicting metadata already exists.');
    }else await this.atomic(path,JSON.stringify([d.meta,...data],null,2)+'\n');
    return paths;
  }
  async alreadyCommitted(base:string,marker:string){
    const head=await this.head();if(head===base)return undefined;
    const parent=await this.git('rev-parse','HEAD^');
    const message=await this.git('log','-1','--format=%B');
    if(parent===base&&message.split('\n').includes(marker)){await this.clean();return head;}
    throw new Error('Repository HEAD changed unexpectedly. Resolve manually before retrying.');
  }
  async push(commit:string){
    await this.clean();if(await this.head()!==commit)throw new Error('Repository HEAD changed; review before pushing.');
    const branch=await this.git('symbolic-ref','--short','HEAD');
    const remote=await this.git('config','--get','branch.'+branch+'.remote');
    const ref=await this.git('config','--get','branch.'+branch+'.merge');
    if(!remote||remote==='.'||remote.startsWith('-')||!ref.startsWith('refs/heads/'))throw new Error('Configure a remote upstream branch before publishing.');
    await this.git('push','--',remote,'HEAD:'+ref);
  }
  async execute(d:Draft,assets:Asset[],save:(draft:Draft)=>void){
    await withLock(this.config.lockPath,this.config.blogRoot,async()=>{
      if(d.phase==='sync'){
        await this.sync();
        if(!d.standalone)await this.checkNew(d);
        d={...d,baseline:await this.head(),phase:d.standalone?'deploy':'write'};save(d);
      }
      if(d.phase==='write'){
        const marker='Quiet-Blog-Job: '+d.id;
        let commit=await this.alreadyCommitted(d.baseline!,marker);
        if(!commit){
          const paths=await this.materialize(d,assets);
          await this.git('add','--',...paths);
          await this.git('commit','-m','New blog: '+d.meta!.title,'-m',marker);
          commit=await this.head();
        }
        d={...d,commit,phase:'push'};save(d);
      }
      if(d.phase==='push'){
        await this.push(d.commit!);d={...d,phase:'deploy'};save(d);
      }
      if(d.phase==='deploy'){
        if(d.retryDeploy)await this.scope(['public/rss.xml']);else await this.clean();
        d={...d,phase:'deploying'};save(d);
        const result=await run('/bin/bash',[this.config.script],this.config.blogRoot,this.config.timeout);
        if(result.code!==0&&!result.published)throw new Error('Deployment failed ('+result.code+'). Check deployment logs on the server. '+result.output.slice(-900));
        d={...d,phase:'rss',cid:result.cid,warning:result.code?'IPNS publication completed but cleanup failed. Check deployment logs.':undefined,rssBase:await this.head()};save(d);
      }else if(d.phase==='deploying'){
        throw new Error('Deployment outcome unknown after interruption. Check server logs. Retry will run deployment again.');
      }
      if(d.phase==='rss'){
        // A failed deployment may have generated RSS already. Only allow the one intended file.
        const marker='Quiet-Blog-RSS: '+d.id;
        let commit=await this.alreadyCommitted(d.rssBase!,marker);
        if(!commit){
          await this.scope(['public/rss.xml']);
          if((await this.changed()).includes('public/rss.xml')){
            await this.safeDir('public');await this.safeFile('public/rss.xml');
            await this.git('add','--','public/rss.xml');
            await this.git('commit','-m','Updated rss.xml','-m',marker);commit=await this.head();
          }
        }
        d={...d,rssCommit:commit,phase:commit?'rssPush':'complete'};save(d);
      }
      if(d.phase==='rssPush'){
        await this.push(d.rssCommit!);d={...d,phase:'complete'};save(d);
      }
    });
  }
}
