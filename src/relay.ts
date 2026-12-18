import WebSocket from 'ws';
import { finalizeEvent, type NostrEvent } from 'nostr-tools';
import { accessHeaders } from './attachments.js';
import type { BotConfig } from './config.js';
import type { BotStore } from './store.js';

export class BotRelay {
  private socket?: WebSocket;
  private stopped = false;
  private reconnect?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private handshake?: ReturnType<typeof setTimeout>;
  private ready = false;
  private caughtUp = false;
  private generation = 0;
  private pending = new Map<string, {resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>}>();
  constructor(readonly config: BotConfig, readonly store: BotStore,
    readonly receive: (event: NostrEvent) => unknown, readonly log: (event: string) => void = console.info) {}
  async connect(): Promise<void> {
    const generation = ++this.generation;
    let headers: Record<string, string>;
    try { headers = await accessHeaders(this.config); }
    catch { this.log('bot-access-config-unavailable'); this.schedule(); return; }
    if (this.stopped || generation !== this.generation) return;
    const socket = new WebSocket(this.config.relay, {headers, maxPayload: 131072, handshakeTimeout: 10000});
    this.socket = socket;
    let alive = true;
    socket.on('open', () => {
      // Backdated NIP-59 wrapper timestamps require a two-day overlap. The cursor
      // advances only after the initial subscription has fully reached EOSE.
      const cursor = Number(this.store.get('cursor') || this.store.started);
      socket.send(JSON.stringify(['REQ', 'bot-inbox', {kinds: [1059], '#p': [this.config.pubkey], since: Math.max(0, cursor - 172801)}]));
      this.handshake = setTimeout(() => socket.terminate(), 30000);
      this.heartbeat = setInterval(() => {
        if (!alive) { socket.terminate(); return; }
        alive = false; socket.ping();
        if (this.caughtUp) this.store.set('cursor', String(Math.floor(Date.now() / 1000)));
      }, 20000);
    });
    socket.on('pong', () => { alive = true; });
    socket.on('message', bytes => {
      try {
        const data = JSON.parse(bytes.toString());
        if (data[0] === 'EVENT' && data[1] === 'bot-inbox') {
          try { this.receive(data[2]); }
          catch { this.log('bot-inbox-storage-unavailable'); socket.terminate(); return; }
        }
        if (data[0] === 'EOSE' && data[1] === 'bot-inbox' && !this.caughtUp) {
          clearTimeout(this.handshake); this.caughtUp = true;
          // Readiness follows inbox registration acknowledgement, so a user can
          // immediately send from Quiet without manually signing the bot in.
          const declaration = finalizeEvent({kind: 10050, created_at: Math.floor(Date.now() / 1000),
            tags: [['relay', this.config.inboxRelay]], content: ''}, this.config.sk);
          void this.publishOne(declaration).then(() => {
            if (socket === this.socket && socket.readyState === WebSocket.OPEN) {
              this.ready = true; this.store.set('cursor', String(Math.floor(Date.now() / 1000))); this.log('bot-relay-ready');
            }
          }).catch(() => socket.terminate());
        }
        if (data[0] === 'CLOSED' && data[1] === 'bot-inbox') socket.terminate();
        if (data[0] === 'OK') {
          const pending = this.pending.get(data[1]);
          if (pending) {
            clearTimeout(pending.timer); this.pending.delete(data[1]);
            // nostr-rs-relay may report an already stored exact event as duplicate.
            if (data[2] === true || (data[2] === false && typeof data[3] === 'string' && data[3].startsWith('duplicate:'))) pending.resolve();
            else pending.reject(new Error('Relay rejected event'));
          }
        }
      } catch { /* Ignore malformed/unrelated relay frames. */ }
    });
    socket.on('error', () => { this.log('bot-relay-unavailable'); socket.terminate(); });
    socket.on('close', () => {
      this.ready = false; this.caughtUp = false;
      clearInterval(this.heartbeat); clearTimeout(this.handshake);
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('Relay disconnected')); }
      this.pending.clear(); this.schedule();
    });
  }
  private schedule() {
    if (!this.stopped) this.reconnect = setTimeout(() => { void this.connect(); }, 5000);
  }
  private publishOne(event: NostrEvent): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = this.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN) { reject(new Error('Relay unavailable')); return; }
      const timer = setTimeout(() => { this.pending.delete(event.id); reject(new Error('Relay acknowledgement timed out')); }, 10000);
      this.pending.set(event.id, {resolve, reject, timer});
      socket.send(JSON.stringify(['EVENT', event]), error => {
        if (error) { clearTimeout(timer); this.pending.delete(event.id); reject(new Error('Relay send failed')); }
      });
    });
  }
  isReady() { return this.ready; }
  async publish(events: NostrEvent[]) {
    if (!this.ready) throw new Error('Relay not ready');
    for (const event of events) await this.publishOne(event);
  }
  stop() {
    this.stopped = true; this.generation++; this.ready = false;
    clearTimeout(this.reconnect); clearTimeout(this.handshake); clearInterval(this.heartbeat);
    this.socket?.terminate();
  }
}

