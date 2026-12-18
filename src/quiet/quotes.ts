// Quiet wire compatibility: copied from nostr-chat commit a3f8e0fcd8725c90dc49daf6bceb3ee092e487ae.
import type { Message } from './chat.js';

export type Quote = {id: string; sender: string; text: string};
const hexId = /^[0-9a-f]{64}$/;

export function quoteMessage(message: Message): Quote {
  const attachment = message.body.attachment;
  const summary = message.body.text || (attachment ? `${attachment.sticker ? 'Sticker' : attachment.type.startsWith('image/') ? 'Image' : 'Video'}: ${attachment.name}` : 'Message');
  return {id:message.id, sender:message.sender, text:summary.slice(0,500)};
}

export function validQuote(value: unknown, participants: string[]): value is Quote {
  const quote = value as Quote;
  return Boolean(quote && typeof quote.id === 'string' && hexId.test(quote.id)
    && typeof quote.sender === 'string' && hexId.test(quote.sender) && participants.includes(quote.sender)
    && typeof quote.text === 'string' && quote.text.length > 0 && quote.text.length <= 500);
}

