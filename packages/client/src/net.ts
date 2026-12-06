import type { ClientMessage, ServerMessage } from '@ntetris/core';

type Handler<T extends ServerMessage['t']> = (message: Extract<ServerMessage, { t: T }>) => void;

/**
 * Thin typed WebSocket transport. No reconnect magic: the UI owns that so the
 * player sees the real connection state.
 */
export class Net {
  private socket: WebSocket | null = null;
  private handlers = new Map<string, Set<(message: ServerMessage) => void>>();
  private openHandlers = new Set<() => void>();
  private closeHandlers = new Set<(reason: string) => void>();

  get connected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  connect(url: string): Promise<void> {
    this.disconnect();
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = new WebSocket(url);
      this.socket = socket;

      socket.addEventListener('open', () => {
        settled = true;
        for (const cb of this.openHandlers) cb();
        resolve();
      });

      socket.addEventListener('message', (event) => {
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }
        const set = this.handlers.get(message.t);
        if (set) for (const cb of set) cb(message);
      });

      socket.addEventListener('close', () => {
        if (this.socket === socket) this.socket = null;
        for (const cb of this.closeHandlers) cb('closed');
        if (!settled) reject(new Error('연결이 닫혔습니다'));
      });

      socket.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          reject(new Error('서버에 연결할 수 없습니다'));
        }
      });
    });
  }

  disconnect(): void {
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        /* already closed */
      }
      this.socket = null;
    }
  }

  send(message: ClientMessage): void {
    if (!this.connected || !this.socket) return;
    this.socket.send(JSON.stringify(message));
  }

  on<T extends ServerMessage['t']>(type: T, handler: Handler<T>): void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler as (message: ServerMessage) => void);
  }

  onOpen(cb: () => void): void {
    this.openHandlers.add(cb);
  }

  onClose(cb: (reason: string) => void): void {
    this.closeHandlers.add(cb);
  }
}

/** Builds the default websocket URL for the current page. */
export function defaultServerUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  if (location.port === '5173' || location.port === '4173') {
    // Vite dev / preview proxies /ws to the game server.
    return `${proto}://${location.hostname}:3000/ws`;
  }
  if (location.protocol === 'file:') return 'ws://localhost:3000/ws';
  return `${proto}://${location.host}/ws`;
}
