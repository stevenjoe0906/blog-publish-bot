import { spawn } from 'node:child_process';
export type Result={code:number;output:string;published:boolean;truncated:boolean;cid?:string};
export async function run(command:string,args:string[],cwd:string,timeout=120000):Promise<Result>{
  return new Promise((resolve,reject)=>{
    const env:NodeJS.ProcessEnv={...process.env,GIT_TERMINAL_PROMPT:'0'};delete env.BOT_NSEC;delete env.QUIET_ACCESS_TOKEN;
    const child=spawn(command,args,{cwd,env,stdio:['ignore','pipe','pipe'],detached:true});
    let output='',scan='',cid:string|undefined,published=false,timedOut=false,truncated=false;let kill:ReturnType<typeof setTimeout>|undefined;
    const onData=(b:Buffer)=>{
      const s=b.toString();if(output.length+s.length>20000)truncated=true;output=(output+s).slice(-20000);
      scan=(scan+s).slice(-50000);
      cid=scan.match(/New CID generated: ([a-zA-Z0-9]+)/)?.[1]||cid;
      if(scan.includes('==> Step 9: Cleaning up old pin'))published=true;
    };
    child.stdout.on('data',onData);child.stderr.on('data',onData);
    const timer=setTimeout(()=>{timedOut=true;try{process.kill(-child.pid!,'SIGTERM');}catch{};
      kill=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{}},5000);kill.unref();},timeout);
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('close',(code,signal)=>{clearTimeout(timer);clearTimeout(kill);resolve({code:timedOut?124:code??1,output:output+(timedOut?'\nTimed out':signal?'\nTerminated: '+signal:''),published,cid,truncated});});
  });
}
export async function withLock<T>(path:string,cwd:string,fn:()=>Promise<T>):Promise<T>{
  const child=spawn('flock',['-n','-E','75',path,'sh','-c','printf "locked\\n"; cat >/dev/null'],{cwd,stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});
  const exit=new Promise<number|null>((resolve)=>child.once('close',resolve));
  try{
    await new Promise<void>((resolve,reject)=>{
      child.once('error',reject);child.once('close',code=>reject(new Error(code===75?'Another deployment holds the lock.':'Could not acquire deployment lock.')));
      child.stdout.once('data',data=>{if(data.toString().startsWith('locked'))resolve();else reject(new Error('Invalid lock response'));});
    });
    return await fn();
  }finally{child.stdin.end();await exit;}
}
// Error messages in chat are bounded and redact common credential formats.
export function safeError(e:unknown){
  return (e instanceof Error?e.message:String(e)).replace(/nsec1[0-9a-z]+/gi,'[redacted]')
    .replace(/(https?:\/\/)[^\s/@]+@/gi,'$1[redacted]@')
    .replace(/\b(?:token|password|secret|authorization|api[_-]?key)\s*[:=]\s*\S+/gi,'[redacted]')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'').slice(-1800);
}
