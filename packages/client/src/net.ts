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

/** localStorage key holding the optional game-server address. */
export const SERVER_URL_KEY = 'nt_server_url';

/**
 * Accepts `host`, `host/ws`, `https://host`, `wss://host/ws` and returns a
 * websocket URL. An https page may never open a plain ws:// socket, so the
 * scheme follows the page (or the URL the user typed).
 */
export function normalizeWsUrl(raw: string): string {
  let value = raw.trim();
  if (!value) return '';
  if (!/^[a-z]+:\/\//i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    const secure = url.protocol === 'https:' || url.protocol === 'wss:' || location.protocol === 'https:';
    const proto = secure ? 'wss' : 'ws';
    const path = url.pathname && url.pathname !== '/' ? url.pathname : '/ws';
    return `${proto}://${url.host}${path}`;
  } catch {
    return '';
  }
}

export function storedServerUrl(): string {
  try {
    return localStorage.getItem(SERVER_URL_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveServerUrl(raw: string): string {
  const normalized = normalizeWsUrl(raw);
  try {
    if (normalized) localStorage.setItem(SERVER_URL_KEY, normalized);
    else localStorage.removeItem(SERVER_URL_KEY);
  } catch {
    /* private mode: the URL lives for this session only */
  }
  return normalized;
}

/** `?ws=` / `?server=` override, then VITE_WS_URL, then the saved address. */
export function configuredServerUrl(): string {
  const params = new URLSearchParams(location.search);
  const explicit = params.get('ws') || params.get('server');
  if (explicit) return normalizeWsUrl(explicit);
  const env = (import.meta.env?.VITE_WS_URL as string | undefined) ?? '';
  if (env) return normalizeWsUrl(env);
  return storedServerUrl();
}

/** Builds the default websocket URL for the current page. */
export function defaultServerUrl(): string {
  const configured = configuredServerUrl();
  if (configured) return configured;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  if (location.port === '5173' || location.port === '4173') {
    // Vite dev / preview proxies /ws to the game server.
    return `${proto}://${location.hostname}:3001/ws`;
  }
  if (location.protocol === 'file:') return 'ws://localhost:3001/ws';
  return `${proto}://${location.host}/ws`;
}
