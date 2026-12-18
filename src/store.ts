import { DatabaseSync } from 'node:sqlite';
import type { NostrEvent } from 'nostr-tools';
import type { Draft } from './model.js';
export type Job={id:string;sender:string;event:string};
export type Asset={name:string;data:Buffer};
export class BotStore{
  readonly db:DatabaseSync;readonly started:number;
  constructor(path:string,pubkey:string,now=Date.now()){
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,sender TEXT NOT NULL,event TEXT NOT NULL,received INTEGER NOT NULL,done INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS assets(name TEXT PRIMARY KEY,data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY,wraps TEXT NOT NULL);`);
    if(this.get('owner') && this.get('owner')!==pubkey)throw new Error('Data directory belongs to another bot');
    this.set('owner',pubkey);if(!this.get('started'))this.set('started',String(Math.floor(now/1000)));
    this.started=Number(this.get('started'));
  }
  get(key:string){return (this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as {value:string}|undefined)?.value;}
  set(key:string,value:string){this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,value);}
  draft():Draft|undefined{const x=this.get('draft');return x?JSON.parse(x):undefined;}
  assets():Asset[]{return (this.db.prepare('SELECT name,data FROM assets ORDER BY name').all() as {name:string;data:Uint8Array}[]).map(x=>({name:x.name,data:Buffer.from(x.data)}));}
  names():string[]{return (this.db.prepare('SELECT name FROM assets ORDER BY name').all() as {name:string}[]).map(x=>x.name);}
  size():number{return Number((this.db.prepare('SELECT coalesce(sum(length(data)),0) AS n FROM assets').get() as {n:number}).n);}
  enqueue(id:string,sender:string,event:NostrEvent,now:number){this.db.prepare('INSERT OR IGNORE INTO jobs(id,sender,event,received) VALUES(?,?,?,?)').run(id,sender,JSON.stringify(event),now);}
  pending(){return this.db.prepare('SELECT id,sender,event FROM jobs WHERE done=0 ORDER BY received,rowid LIMIT 1').get() as Job|undefined;}
  outbox(){return this.db.prepare('SELECT id,wraps FROM outbox ORDER BY id LIMIT 1').get() as {id:number;wraps:string}|undefined;}
  delivered(id:number){this.db.prepare('DELETE FROM outbox WHERE id=?').run(id);}
  discard(id:string){this.db.prepare("UPDATE jobs SET done=1,event='' WHERE id=?").run(id);}
  update(draft:Draft|undefined,wraps?:NostrEvent[],job?:string,asset?:Asset,clear=false){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.set('draft',draft?JSON.stringify(draft):'');
      if(clear)this.db.exec('DELETE FROM assets');
      if(asset)this.db.prepare('INSERT INTO assets VALUES(?,?)').run(asset.name,asset.data);
      if(wraps?.length)this.db.prepare('INSERT INTO outbox(wraps) VALUES(?)').run(JSON.stringify(wraps));
      if(job)this.discard(job);
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  close(){this.db.close();}
}
