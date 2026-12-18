import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { decryptFile, type Attachment } from './quiet/chat.js';
import { PART_BYTES } from './quiet/file-types.js';
import { createAccessSession } from './quiet/access.js';
import type { BotConfig } from './config.js';

export async function accessHeaders(config: BotConfig): Promise<Record<string,string>> {
  const token=config.accessTokenFile?(await readFile(config.accessTokenFile,'utf8')).trim():config.accessToken;
  return token?{Cookie:'quiet_access='+createAccessSession(token)}:{};
}
async function readLimited(response:Response, limit:number):Promise<Buffer>{
  if(!response.ok || !response.body)throw new Error('Attachment download failed (HTTP '+response.status+')');
  const reader=response.body.getReader(), chunks:Uint8Array[]=[];let total=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
      if(total>limit)throw new Error('Attachment exceeds declared size');chunks.push(value);}
    return Buffer.concat(chunks,total);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function download(a:Attachment,config:BotConfig,fetcher:typeof fetch=fetch):Promise<Buffer>{
  const parts=[a,...(a.parts||[])], chunks:Buffer[]=[];
  let remaining=a.size;
  for(const p of parts){
    const size=a.parts?Math.min(PART_BYTES,remaining):remaining;
    const response=await fetcher(new URL(p.path,config.mediaOrigin),{
      headers:await accessHeaders(config),redirect:'error',signal:AbortSignal.timeout(60000)});
    const encrypted=await readLimited(response,size+16);
    if(encrypted.length!==size+16 || createHash('sha256').update(encrypted).digest('hex')!==p.path.split('/').pop())
      throw new Error('Attachment integrity check failed');
    const plain=Buffer.from(await decryptFile(Uint8Array.from(encrypted).buffer,p.key,p.iv));
    if(plain.length!==size)throw new Error('Attachment size mismatch');
    chunks.push(plain);remaining-=size;
  }
  if(remaining!==0)throw new Error('Incomplete attachment');
  return Buffer.concat(chunks,a.size);
}
export function imageName(a:Attachment) {
  // Reject traversal, hidden filenames, and characters that can confuse URLs or Git.
  if(!/^[\p{L}\p{N}][\p{L}\p{N}\p{M}._ -]{0,199}$/u.test(a.name) || a.name.endsWith(' ') || !/\.(jpe?g|png|webp|gif|avif)$/i.test(a.name))
    throw new Error('Use a safe image filename ending in .jpg, .jpeg, .png, .webp, .gif or .avif.');
  return a.name;
}
export function validateImage(data:Buffer,name:string){
  const ext=name.split('.').pop()!.toLowerCase();
  const valid=ext==='png'?data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')):
    ext==='jpg'||ext==='jpeg'?data.subarray(0,3).equals(Buffer.from('ffd8ff','hex')):
    ext==='gif'?/^GIF8[79]a$/.test(data.subarray(0,6).toString()):
    ext==='webp'?data.subarray(0,4).toString()==='RIFF'&&data.subarray(8,12).toString()==='WEBP':
    data.subarray(4,8).toString()==='ftyp'&&/avif|avis/.test(data.subarray(8,64).toString());
  if(!valid)throw new Error('Image bytes do not match the filename format.');
}
