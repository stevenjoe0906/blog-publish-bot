// Quiet access-cookie wire format. This module has no web app dependencies.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
function signature(body: string, token: string) {
  return createHmac('sha256', token).update('quiet-access-v1:' + body).digest('hex');
}
export function createAccessSession(token: string, now = Math.floor(Date.now() / 1000)): string {
  const body = `${now + SESSION_SECONDS}.${randomBytes(24).toString('hex')}`;
  return body + '.' + signature(body, token);
}
export function validAccessSession(value: string | undefined, token: string | null, now = Math.floor(Date.now() / 1000)): boolean {
  if (!token || !value || value.length > 160) return false;
  const parts = value.split('.');
  if (parts.length !== 3 || !/^\d{10,11}$/.test(parts[0]) || !/^[0-9a-f]{48}$/.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) return false;
  const expiry = Number(parts[0]);
  if (expiry <= now || expiry > now + SESSION_SECONDS) return false;
  return timingSafeEqual(Buffer.from(parts[2], 'hex'), Buffer.from(signature(parts[0] + '.' + parts[1], token), 'hex'));
}

