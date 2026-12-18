// Quiet wire compatibility: copied from nostr-chat commit a3f8e0fcd8725c90dc49daf6bceb3ee092e487ae.
export type LinkPreview = {url: string; title: string; description: string};
export const MAX_LINK_LENGTH = 2048;

export function linkUrl(value: string): URL | null {
  if (typeof value !== 'string' || value.length > MAX_LINK_LENGTH) return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {return null;}
}

export function firstLink(text: string): string | null {
  for (const match of text.matchAll(/https?:\/\/[^\s<>"\u0000-\u001f]+/gi)) {
    let value = match[0].replace(/[.,!?;:]+$/, '');
    for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
      while (value.endsWith(close) && value.split(close).length > value.split(open).length) value = value.slice(0, -1);
    }
    const url = linkUrl(value);
    if (url) return url.href;
  }
  return null;
}

// Never let metadata substitute a different destination for the link in the text.
export function validLinkPreview(value: unknown, text: string): value is LinkPreview {
  const preview = value as LinkPreview;
  return Boolean(preview && typeof preview.url === 'string' && preview.url === firstLink(text)
    && typeof preview.title === 'string' && preview.title.length <= 200
    && typeof preview.description === 'string' && preview.description.length <= 400);
}

export function isLinkOnly(text: string): boolean {
  const url = linkUrl(text.trim());
  return Boolean(url && url.href === firstLink(text));
}

