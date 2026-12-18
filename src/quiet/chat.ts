import { MAX_ATTACHMENT_BYTES, PART_BYTES, supportedType } from './file-types.js';
import { generateSecretKey, getPublicKey, getEventHash, verifyEvent, finalizeEvent, nip44, nip19, type NostrEvent } from 'nostr-tools';
import { validQuote, type Quote } from './quotes.js';
import { validLinkPreview, type LinkPreview } from './links.js';
import { createRumor, createSeal, unwrapEvent } from 'nostr-tools/nip59';
export { generateSecretKey, getPublicKey, nip19 };
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export type FilePart = {path:string;key:string;iv:string};
function validPart(part:FilePart){
  return part && typeof part.path==='string' && /^\/api\/media\/[0-9a-f]{64}$/.test(part.path)
    && typeof part.key==='string' && /^[0-9a-f]{64}$/.test(part.key)
    && typeof part.iv==='string' && /^[0-9a-f]{24}$/.test(part.iv);
}
export type Attachment = FilePart & { parts?:FilePart[]; thumbnail?:FilePart & {size:number}; name: string; type: string; size: number; sticker?: true };
export type Body = { v: 1; text: string; attachment?: Attachment; preview?: LinkPreview; quote?: Quote };
export type Message = { id: string; sender: string; recipient: string; time: number; body: Body; tracked?:true };
export function publicKey(value: string): string {
  const text = value.trim();
  if (/^[0-9a-f]{64}$/i.test(text)) return text.toLowerCase();
  const decoded = nip19.decode(text);
  if (decoded.type !== 'npub') throw new Error('Enter an npub or a 64-character public key.');
  return decoded.data;
}
export function secretKey(value: string): Uint8Array {
  const decoded = nip19.decode(value.trim());
  if (decoded.type !== 'nsec') throw new Error('Enter your nsec private key.');
  getPublicKey(decoded.data); return decoded.data;
}
export function wrapMessage(sk: Uint8Array, recipient: string, body: Body, createdAt = Math.floor(Date.now()/1000)) {
  // Distinct rapid sends with identical text must have different rumor IDs.
  const tags = [['p', recipient], ['client-id', hex(crypto.getRandomValues(new Uint8Array(16)))]];
  if (body.attachment) tags.push(['quiet-file', JSON.stringify(body.attachment)]);
  if (body.preview && validLinkPreview(body.preview,body.text)) tags.push(['quiet-link', JSON.stringify(body.preview)]);
  if (body.quote && validQuote(body.quote,[getPublicKey(sk),recipient])) tags.push(['quiet-quote', JSON.stringify(body.quote)]);
  const rumor = createRumor({kind: 14, created_at: createdAt, tags, content: body.text}, sk);
  // One identical rumor, independently sealed for each party (including sent history).
  const wraps = [...new Set([getPublicKey(sk), recipient])].map(pk => {
    const ephemeral=generateSecretKey(),seal=createSeal(rumor,sk,pk);
    return finalizeEvent({kind:1059,created_at:Math.round(Date.now()/1000-Math.random()*2*86400),
      tags:[['p',pk],['quiet-message',rumor.id,rumor.pubkey,recipient]],
      content:nip44.v2.encrypt(JSON.stringify(seal),nip44.v2.utils.getConversationKey(ephemeral,pk))},ephemeral);
  });
  return { rumor, wraps };
}
export function readMessage(event: NostrEvent, sk: Uint8Array): Message {
  if (!verifyEvent(event)) throw new Error('Invalid wrapper signature');
  const me=getPublicKey(sk),outerRecipients=event.tags.filter(tag=>tag[0]==='p');
  if(outerRecipients.length!==1 || outerRecipients[0][1]!==me)throw new Error('Invalid wrapper recipient');
  const rumor = unwrapEvent(event, sk);
  if (rumor.kind !== 14 || rumor.id !== getEventHash(rumor)) throw new Error('Invalid message');
  const recipients = rumor.tags.filter(t => t[0] === 'p');
  if (recipients.length !== 1 || !/^[0-9a-f]{64}$/.test(recipients[0][1])) throw new Error('Only direct messages supported');
  const recipient = recipients[0][1];
  if (recipient !== me && rumor.pubkey !== me) throw new Error('Unrelated message');
  const metadata=event.tags.filter(t=>t[0]==='quiet-message');
  if(metadata.length && (metadata.length!==1 || metadata[0].length!==4 || metadata[0][1]!==rumor.id || metadata[0][2]!==rumor.pubkey || metadata[0][3]!==recipient))throw new Error('Invalid deletion metadata');
  const attachmentTag = rumor.tags.find(t => t[0] === 'quiet-file');
  const body = validateBody({v: 1, text: rumor.content, ...(attachmentTag ? {attachment: JSON.parse(attachmentTag[1])} : {})});
  const previewTag = rumor.tags.find(t => t[0] === 'quiet-link');
  if (previewTag && previewTag[1]?.length <= 8192) {
    try {const preview = JSON.parse(previewTag[1]); if (validLinkPreview(preview,body.text)) body.preview = preview;} catch { /* Optional previews must never hide the message. */ }
  }
  const quoteTag = rumor.tags.find(t => t[0] === 'quiet-quote');
  if (quoteTag && quoteTag[1]?.length <= 4096) {
    try {const quote = JSON.parse(quoteTag[1]); if (validQuote(quote,[rumor.pubkey,recipient])) body.quote = quote;} catch { /* Ignore invalid optional quote metadata. */ }
  }
  return {id: rumor.id, sender: rumor.pubkey, recipient, time: rumor.created_at, body,...(metadata.length?{tracked:true as const}:{})};
}
export function validateBody(value: unknown): Body {
  const b = value as Body;
  if (!b || b.v !== 1 || typeof b.text !== 'string' || b.text.length > 8000) throw new Error('Invalid body');
  if (b.attachment) {
    const a = b.attachment;
    if (!validPart(a) || typeof a.name!=='string' || a.name.length>255 || typeof a.type!=='string' ||
        !supportedType(a.type) || !Number.isSafeInteger(a.size) || a.size<1 || a.size>MAX_ATTACHMENT_BYTES)
      throw new Error('Invalid attachment');
    const thumb=a.thumbnail;
    if(thumb!==undefined && (!validPart(thumb) || !Number.isSafeInteger(thumb.size) || thumb.size<1 || thumb.size>96*1024 ||
        Object.keys(thumb).some(key=>!['path','key','iv','size'].includes(key)) || !/^(image|video)\//.test(a.type)))
      throw new Error('Invalid thumbnail');
    // Single-part legacy media can be up to 25 MiB.
    if(a.parts===undefined ? a.size>MAX_FILE_BYTES :
      !Array.isArray(a.parts) || !a.parts.length || a.parts.length!==Math.ceil(a.size/PART_BYTES)-1 || !a.parts.every(validPart))
      throw new Error('Invalid attachment parts');
    if (a.sticker !== undefined && (a.sticker !== true || !/^image\/(gif|jpeg|png)$/.test(a.type))) throw new Error('Invalid sticker');
  }
  return b;
}
export function hex(bytes: Uint8Array): string { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
export function unhex(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error('Invalid hex');
  return Uint8Array.from(value.match(/../g)!.map(v => parseInt(v, 16)));
}
export async function encryptFile(data: ArrayBuffer) {
  const key = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, aes, data);
  return {ciphertext, key: hex(key), iv: hex(iv)};
}
export async function decryptFile(data: ArrayBuffer, key: string, iv: string) {
  const aes = await crypto.subtle.importKey('raw', unhex(key), 'AES-GCM', false, ['decrypt']);
  return crypto.subtle.decrypt({name: 'AES-GCM', iv: unhex(iv)}, aes, data);
}

