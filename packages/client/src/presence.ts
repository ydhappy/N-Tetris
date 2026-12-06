import type {
  AvatarId,
  ChannelKind,
  EffectEvent,
  GameMode,
  InputAction,
  PlayerSnapshot,
  RoomInfo,
  RoomState,
  TeamMode,
  UserStatus
} from '@ntetris/core';

/**
 * Serverless "online" layer for static hosting.
 *
 * One BroadcastChannel connects every tab of the same browser: presence
 * (접속자 목록), lobby chat, whispers, room invites and, when a tab joins
 * another tab's room, the match itself. The host tab runs the authoritative
 * `LocalRoomEngine` and streams snapshots; guest tabs send inputs and render.
 * Nothing leaves the browser and no WebSocket is required.
 */

export const PRESENCE_CHANNEL = 'nt-lobby-v1';
const HEARTBEAT_MS = 1500;
const PEER_TTL_MS = 6000;

export interface PeerUser {
  peerId: string;
  name: string;
  avatarId: AvatarId;
  rankIndex: number;
  status: UserStatus;
  roomId: string | null;
  roomName: string | null;
  /** Career record, so the 접속자 profile popup can show 승/패. */
  wins?: number;
  losses?: number;
  ts: number;
}

export interface PeerRoom extends RoomInfo {
  peerId: string;
  roomName: string;
}

export type PresenceMessage =
  | { k: 'presence'; from: string; user: PeerUser; rooms: RoomInfo[]; ts: number }
  | { k: 'bye'; from: string; ts: number }
  | { k: 'lobbyChat'; from: string; name: string; text: string; ts: number }
  | { k: 'whisper'; from: string; fromName: string; to: string; toName: string; text: string; ts: number }
  | { k: 'invite'; from: string; fromName: string; to: string; roomId: string; roomName: string; ts: number }
  | { k: 'joinReq'; from: string; user: { name: string; avatarId: AvatarId; rankIndex: number }; roomId: string }
  | { k: 'joinRes'; from: string; to: string; ok: boolean; reason?: string; room?: RoomState; selfId?: string }
  | { k: 'roomState'; from: string; roomId: string; room: RoomState }
  | { k: 'leave'; from: string; roomId: string }
  | { k: 'start'; from: string; roomId: string; room: RoomState; seed: number }
  | { k: 'snap'; from: string; roomId: string; tick: number; players: PlayerSnapshot[] }
  | { k: 'fx'; from: string; roomId: string; events: EffectEvent[] }
  | {
      k: 'finish';
      from: string;
      roomId: string;
      winnerIds: string[];
      ranking: Array<{ id: string; name: string; score: number; lines: number; maxCombo?: number }>;
    }
  | { k: 'chat'; from: string; roomId: string; name: string; text: string; ts: number }
  | { k: 'input'; from: string; roomId: string; action: InputAction }
  | { k: 'item'; from: string; roomId: string; slot: number };

export interface PresenceHandlers {
  onUsers?: (users: PeerUser[]) => void;
  onRooms?: (rooms: PeerRoom[]) => void;
  onLobbyChat?: (m: Extract<PresenceMessage, { k: 'lobbyChat' }>) => void;
  onWhisper?: (m: Extract<PresenceMessage, { k: 'whisper' }>) => void;
  onInvite?: (m: Extract<PresenceMessage, { k: 'invite' }>) => void;
  onJoinRequest?: (m: Extract<PresenceMessage, { k: 'joinReq' }>) => void;
  onRoomMessage?: (m: PresenceMessage) => void;
}

function randomId(): string {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `peer-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

export class Presence {
  readonly id = randomId();
  private channel: BroadcastChannel | null = null;
  private handlers: PresenceHandlers = {};
  private peers = new Map<string, PeerUser>();
  private peerRooms = new Map<string, RoomInfo[]>();
  private heartbeat: number | null = null;
  private pruner: number | null = null;
  private me: PeerUser;
  private myRooms: RoomInfo[] = [];

  constructor() {
    this.me = {
      peerId: this.id,
      name: '플레이어',
      avatarId: 'slime',
      rankIndex: 0,
      status: 'lobby',
      roomId: null,
      roomName: null,
      ts: Date.now()
    };
  }

  get supported(): boolean {
    return this.channel !== null;
  }

  get users(): PeerUser[] {
    return [...this.peers.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  get rooms(): PeerRoom[] {
    const list: PeerRoom[] = [];
    for (const [peerId, rooms] of this.peerRooms) {
      for (const room of rooms) {
        list.push({ ...room, peerId, roomName: room.name });
      }
    }
    return list;
  }

  start(handlers: PresenceHandlers): void {
    this.handlers = handlers;
    if (!('BroadcastChannel' in globalThis)) return;
    try {
      this.channel = new BroadcastChannel(PRESENCE_CHANNEL);
    } catch {
      this.channel = null;
      return;
    }
    this.channel.onmessage = (event: MessageEvent<PresenceMessage>) => this.receive(event.data);
    window.addEventListener('pagehide', () => this.bye());
    this.heartbeat = window.setInterval(() => this.announce(), HEARTBEAT_MS);
    this.pruner = window.setInterval(() => this.prune(), HEARTBEAT_MS);
    this.announce();
  }

  /** Updates who I am / where I am, and advertises my open rooms. */
  identify(user: {
    name: string;
    avatarId: AvatarId;
    rankIndex: number;
    status: UserStatus;
    roomId?: string | null;
    roomName?: string | null;
    wins?: number;
    losses?: number;
  }): void {
    this.me = { ...this.me, ...user, ts: Date.now() };
    this.announce();
  }

  setRooms(rooms: RoomInfo[]): void {
    this.myRooms = rooms.slice(0, 12);
    this.announce();
  }

  announce(): void {
    if (!this.channel) return;
    const user: PeerUser = { ...this.me, ts: Date.now() };
    this.channel.postMessage({ k: 'presence', from: this.id, user, rooms: this.myRooms, ts: Date.now() } satisfies PresenceMessage);
  }

  bye(): void {
    if (!this.channel) return;
    this.channel.postMessage({ k: 'bye', from: this.id, ts: Date.now() } satisfies PresenceMessage);
    if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
    if (this.pruner !== null) window.clearInterval(this.pruner);
    this.heartbeat = null;
    this.pruner = null;
    try {
      this.channel.close();
    } catch {
      /* ignore */
    }
    this.channel = null;
  }

  send(message: PresenceMessage): void {
    this.channel?.postMessage(message);
  }

  sendTo(peerId: string, message: PresenceMessage): void {
    (message as { to?: string }).to = peerId;
    this.channel?.postMessage(message);
  }

  chat(text: string, name: string): void {
    this.send({ k: 'lobbyChat', from: this.id, name, text, ts: Date.now() });
  }

  whisper(to: string, toName: string, text: string, name: string): void {
    this.send({ k: 'whisper', from: this.id, fromName: name, to, toName, text, ts: Date.now() });
  }

  invite(to: string, fromName: string, roomId: string, roomName: string): void {
    this.send({ k: 'invite', from: this.id, fromName, to, roomId, roomName, ts: Date.now() });
  }

  private receive(message: PresenceMessage): void {
    if (!message || typeof message !== 'object' || message.from === this.id) return;
    switch (message.k) {
      case 'presence': {
        const known = this.peers.get(message.from);
        this.peers.set(message.from, { ...message.user, peerId: message.from, ts: Date.now() });
        this.peerRooms.set(message.from, message.rooms ?? []);
        this.emitUsers();
        this.emitRooms();
        if (!known) this.announce(); // introduce ourselves to a newcomer
        break;
      }
      case 'bye': {
        this.peers.delete(message.from);
        this.peerRooms.delete(message.from);
        this.emitUsers();
        this.emitRooms();
        break;
      }
      case 'lobbyChat':
        this.handlers.onLobbyChat?.(message);
        break;
      case 'whisper':
        if (message.to === this.id) this.handlers.onWhisper?.(message);
        break;
      case 'invite':
        if (message.to === this.id) this.handlers.onInvite?.(message);
        break;
      case 'joinReq':
        this.handlers.onJoinRequest?.(message);
        break;
      default:
        this.handlers.onRoomMessage?.(message);
        break;
    }
  }

  private prune(): void {
    const now = Date.now();
    let changed = false;
    for (const [peerId, user] of this.peers) {
      // A peer that is in a room we joined may look quiet; 6s is generous.
      if (now - user.ts > PEER_TTL_MS) {
        this.peers.delete(peerId);
        this.peerRooms.delete(peerId);
        changed = true;
      }
    }
    if (changed) {
      this.emitUsers();
      this.emitRooms();
    }
    this.announce();
  }

  private emitUsers(): void {
    this.handlers.onUsers?.(this.users);
  }

  private emitRooms(): void {
    this.handlers.onRooms?.(this.rooms);
  }
}

export const presence = new Presence();

/** Room info advertised by this tab (used by the lobby list). */
export function roomStatusChip(status: RoomInfo['status']): string {
  return status === 'playing' ? '진행 중' : '대기';
}
