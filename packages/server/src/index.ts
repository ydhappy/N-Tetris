import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type {
  AiOpsAction,
  ClientMessage,
  OnlineUser,
  RoomInfo,
  ServerMessage,
  UserStatus
} from '@ntetris/core';
import {
  AI_PERSONAS,
  DEFAULT_AVATAR_ID,
  generateNickname,
  isAiPersona,
  isAvatarId,
  validateNickname,
  type AvatarId
} from '@ntetris/core';
import { Room, type CreateRoomOptions } from './room.js';
import { ServerAiWorld } from './ai-world.js';

const PORT = Number(process.env.PORT || 3001);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(__dirname, '../../client/dist');

interface Connection {
  id: string;
  name: string;
  avatarId: AvatarId;
  rankIndex: number;
  roomId: string | null;
  socket: WebSocket;
  messages: number;
  windowStart: number;
}

const rooms = new Map<string, Room>();
const connections = new Map<WebSocket, Connection>();
/** Sockets that asked for live AI 운영 관리 state. */
const aiSubscribers = new Set<WebSocket>();
const aiWorld = new ServerAiWorld({
  createRoom: (options) => createRoom(options),
  removeRoom: (room) => {
    rooms.delete(room.id);
    broadcastRoomList();
  },
  onChange: () => scheduleLobbyBroadcast()
});

/* ------------------------------------------------------------------ *
 * rooms
 * ------------------------------------------------------------------ */

function listRooms(): RoomInfo[] {
  return [...rooms.values()]
    .filter((r) => r.status !== 'finished')
    .map((r) => r.toInfo());
}

function createRoom(options: CreateRoomOptions): Room {
  const room = new Room(options, (empty) => {
    rooms.delete(empty.id);
    broadcastRoomList();
  });
  room.onWaiting = () => broadcastRoomList();
  rooms.set(room.id, room);
  return room;
}

let lobbyBroadcastTimer: NodeJS.Timeout | null = null;
/** Coalesces the many small AI world changes into one lobby update. */
function scheduleLobbyBroadcast(): void {
  if (lobbyBroadcastTimer) return;
  lobbyBroadcastTimer = setTimeout(() => {
    lobbyBroadcastTimer = null;
    broadcastRoomList();
    broadcastUsers();
    pushAiState();
  }, 250);
}

function broadcastRoomList(): void {
  const message: ServerMessage = { t: 'rooms', rooms: listRooms() };
  for (const conn of connections.values()) {
    if (!conn.roomId) sendTo(conn.socket, message);
  }
}

function broadcastRoomState(room: Room): void {
  room.broadcast({ t: 'room', room: room.toState() });
}

/* ------------------------------------------------------------------ *
 * lobby presence (접속자 목록) · chat · whisper · invite
 * ------------------------------------------------------------------ */

function statusOf(conn: Connection): UserStatus {
  const room = conn.roomId ? rooms.get(conn.roomId) : undefined;
  if (!room) return 'lobby';
  return room.status === 'playing' ? 'playing' : 'room';
}

function onlineUsers(): OnlineUser[] {
  const users: OnlineUser[] = [...aiWorld.users()];
  for (const conn of connections.values()) {
    if (conn.name === '손님') continue; // not greeted yet
    const room = conn.roomId ? rooms.get(conn.roomId) : undefined;
    users.push({
      id: conn.id,
      name: conn.name,
      avatarId: conn.avatarId,
      rankIndex: conn.rankIndex,
      status: statusOf(conn),
      roomId: room ? room.id : null,
      roomName: room ? room.name : null
    });
  }
  return users.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

function broadcastUsers(): void {
  const message: ServerMessage = { t: 'users', users: onlineUsers() };
  for (const conn of connections.values()) sendTo(conn.socket, message);
}

/** Sends the AI 운영 관리 snapshot to the consoles that asked for it. */
function pushAiState(): void {
  if (aiSubscribers.size === 0) return;
  let state: ReturnType<typeof aiWorld.state>;
  try {
    state = aiWorld.state();
  } catch {
    return;
  }
  const payload = JSON.stringify({ t: 'aiState', state });
  for (const socket of aiSubscribers) {
    if (socket.readyState !== 1) {
      aiSubscribers.delete(socket);
      continue;
    }
    try {
      socket.send(payload);
    } catch {
      /* closed between checks */
    }
  }
}

/** Applies one AI 운영 관리 request; returns an error message on refusal. */
function applyAiOps(socket: WebSocket, action: AiOpsAction): string | null {
  switch (action.op) {
    case 'state':
      aiSubscribers.add(socket);
      sendTo(socket, { t: 'aiState', state: aiWorld.state() });
      return null;
    case 'settings':
      aiWorld.setSettings({
        autoCreate: typeof action.autoCreate === 'boolean' ? action.autoCreate : undefined,
        targetRooms: action.targetRooms,
        targetWaiting: action.targetWaiting
      });
      return null;
    case 'set':
      aiWorld.setCharacter(String(action.name ?? ''), {
        tier: action.tier,
        persona: isAiPersona(action.persona) ? action.persona : undefined
      });
      return null;
    case 'createRoom':
      aiWorld.createRoom();
      return null;
    case 'dissolveRoom': {
      const ok = aiWorld.dissolve(String(action.roomId ?? ''));
      return ok ? null : 'AI 방을 찾을 수 없습니다';
    }
    case 'startMatch': {
      const ok = aiWorld.startMatch(String(action.roomId ?? ''));
      return ok ? null : 'AI 매치를 시작할 수 없습니다';
    }
    default:
      return '지원하지 않는 AI 운영 요청입니다';
  }
}

function socketFor(userId: string): WebSocket | null {
  for (const conn of connections.values()) if (conn.id === userId) return conn.socket;
  return null;
}

function findConnection(userId: string): Connection | null {
  for (const conn of connections.values()) if (conn.id === userId) return conn;
  return null;
}

/* ------------------------------------------------------------------ *
 * websocket helpers
 * ------------------------------------------------------------------ */

function sendTo(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState !== 1) return;
  try {
    socket.send(JSON.stringify(message));
  } catch {
    /* ignore */
  }
}

function fail(socket: WebSocket, message: string): void {
  sendTo(socket, { t: 'error', message });
}

function joinRoom(conn: Connection, target: Room): void {
  // Walking into an AI room hands it to the person: the AI world lets go, the
  // room drops to 대기 with its AI roster and the newcomer becomes host.
  let room = target;
  if (room.aiManaged) {
    const taken = aiWorld.take(room.id);
    if (taken) room = taken;
  }
  const player = room.addPlayer(conn.name, conn.socket, false, conn.id, conn.rankIndex, conn.avatarId);
  if (!player) {
    fail(conn.socket, '방에 입장할 수 없습니다 (정원 초과 또는 진행 중)');
    return;
  }
  conn.roomId = room.id;
  const hostIsBot = [...room.players.values()].some((p) => p.isHost && p.isBot);
  if (!room.hostId || player.isHost || hostIsBot) room.setHost(player.id);
  sendTo(conn.socket, { t: 'room', room: room.toState() });
  broadcastRoomState(room);
  broadcastRoomList();
  broadcastUsers();
}

function leaveRoom(conn: Connection): void {
  if (!conn.roomId) return;
  const room = rooms.get(conn.roomId);
  conn.roomId = null;
  if (!room) return;
  room.removePlayer(conn.id);
  if (rooms.has(room.id)) {
    broadcastRoomState(room);
    broadcastRoomList();
  }
  broadcastUsers();
}

/* ------------------------------------------------------------------ *
 * message handling
 * ------------------------------------------------------------------ */

function handleMessage(conn: Connection, raw: string): void {
  const now = Date.now();
  if (now - conn.windowStart > 1000) {
    conn.windowStart = now;
    conn.messages = 0;
  }
  if (++conn.messages > 150) return; // flood protection

  let message: ClientMessage;
  try {
    message = JSON.parse(raw) as ClientMessage;
  } catch {
    return fail(conn.socket, '잘못된 메시지 형식입니다');
  }
  if (typeof message !== 'object' || message === null || typeof message.t !== 'string') {
    return fail(conn.socket, '알 수 없는 메시지입니다');
  }

  const room = conn.roomId ? rooms.get(conn.roomId) : undefined;

  switch (message.t) {
    case 'hello': {
      // Humans may never take a nickname reserved for the AI roster.
      const check = validateNickname(String(message.name ?? ''), { allowEmpty: true });
      if (!check.ok) {
        fail(conn.socket, check.message);
        conn.name = generateNickname();
      } else {
        conn.name = check.value || generateNickname();
      }
      conn.avatarId = isAvatarId(message.avatarId) ? message.avatarId : conn.avatarId;
      conn.rankIndex = Math.max(0, Math.min(12, Math.floor(Number(message.rankIndex) || 0)));
      sendTo(conn.socket, { t: 'welcome', id: conn.id, rooms: listRooms(), name: conn.name, users: onlineUsers() });
      broadcastUsers();
      break;
    }
    case 'listRooms': {
      sendTo(conn.socket, { t: 'rooms', rooms: listRooms() });
      break;
    }
    case 'createRoom': {
      if (conn.roomId) leaveRoom(conn);
      const created = createRoom({
        name: String(message.name ?? '').slice(0, 20) || `${conn.name}의 방`,
        mode: message.mode === 'normal' ? 'normal' : 'item',
        teamMode: message.teamMode === 'team2' || message.teamMode === 'team3' ? message.teamMode : 'solo',
        channel:
          message.channel === 'beginner' || message.channel === 'ranked' ? message.channel : 'free',
        maxPlayers: Number(message.maxPlayers) || 6,
        fillWithBots: true
      });
      joinRoom(conn, created);
      broadcastRoomList();
      break;
    }
    case 'joinRoom': {
      const target = rooms.get(String(message.roomId));
      if (!target) return fail(conn.socket, '방을 찾을 수 없습니다');
      // Re-check the nickname that travels with the join request.
      const nameCheck = validateNickname(String(message.name ?? conn.name), { allowEmpty: true });
      if (!nameCheck.ok) return fail(conn.socket, nameCheck.message);
      if (nameCheck.value) conn.name = nameCheck.value;
      if (isAvatarId(message.avatarId)) conn.avatarId = message.avatarId;
      if (conn.roomId) leaveRoom(conn);
      joinRoom(conn, target);
      break;
    }
    case 'leaveRoom': {
      leaveRoom(conn);
      sendTo(conn.socket, { t: 'room', room: null });
      break;
    }
    case 'ready': {
      if (!room) return;
      room.setReady(conn.id, !!message.ready);
      broadcastRoomState(room);
      break;
    }
    case 'start': {
      if (!room) return fail(conn.socket, '방에 입장해 있지 않습니다');
      if (room.hostId !== conn.id) return fail(conn.socket, '방장만 시작할 수 있습니다');
      const result = room.start();
      if (!result.ok) return fail(conn.socket, result.reason ?? '시작할 수 없습니다');
      broadcastRoomState(room);
      broadcastRoomList();
      break;
    }
    case 'input': {
      if (!room) return;
      room.handleInput(conn.id, message.action);
      break;
    }
    case 'useItem': {
      if (!room) return;
      const result = room.handleUseItem(conn.id, message.targetId ?? null);
      if (!result.ok && result.reason) fail(conn.socket, result.reason);
      break;
    }
    case 'addBot': {
      if (!room) return fail(conn.socket, '방에 입장해 있지 않습니다');
      const result = room.addBot(conn.id, message.slot, message.rankIndex);
      if (!result.ok) return fail(conn.socket, result.reason ?? 'AI를 추가할 수 없습니다');
      broadcastRoomState(room);
      broadcastRoomList();
      break;
    }
    case 'removeBot': {
      if (!room) return fail(conn.socket, '방에 입장해 있지 않습니다');
      const result = room.removeBot(conn.id, Number(message.slot));
      if (!result.ok) return fail(conn.socket, result.reason ?? 'AI를 제거할 수 없습니다');
      broadcastRoomState(room);
      broadcastRoomList();
      break;
    }
    case 'aiOps': {
      const action = message.action as AiOpsAction;
      if (!action || typeof action !== 'object' || typeof action.op !== 'string') {
        return fail(conn.socket, 'AI 운영 요청 형식이 잘못되었습니다');
      }
      const error = applyAiOps(conn.socket, action);
      if (error) return fail(conn.socket, error);
      scheduleLobbyBroadcast();
      break;
    }
    case 'setTarget': {
      room?.setTarget(conn.id, message.targetId ?? null);
      break;
    }
    case 'chat': {
      if (!room) return;
      const text = String(message.text ?? '').slice(0, 120).trim();
      if (!text) return;
      room.broadcast({ t: 'chat', fromId: conn.id, name: conn.name, text, ts: Date.now() });
      break;
    }
    case 'lobbyChat': {
      const text = String(message.text ?? '').slice(0, 160).trim();
      if (!text) return;
      const payload: ServerMessage = { t: 'lobbyChat', fromId: conn.id, name: conn.name, text, ts: Date.now() };
      for (const other of connections.values()) sendTo(other.socket, payload);
      break;
    }
    case 'whisper': {
      const target = findConnection(String(message.toId ?? ''));
      const text = String(message.text ?? '').slice(0, 160).trim();
      if (!target || !text) return;
      const payload: ServerMessage = {
        t: 'whisper',
        fromId: conn.id,
        fromName: conn.name,
        toId: target.id,
        toName: target.name,
        text,
        ts: Date.now()
      };
      sendTo(conn.socket, payload);
      if (target.id !== conn.id) sendTo(target.socket, payload);
      break;
    }
    case 'invite': {
      const target = findConnection(String(message.toId ?? ''));
      const invited = rooms.get(String(message.roomId ?? ''));
      if (!target || !invited) return;
      if (conn.roomId !== invited.id) return fail(conn.socket, '방장만 초대할 수 있습니다');
      if (invited.status !== 'waiting') return fail(conn.socket, '대기 중인 방만 초대할 수 있습니다');
      sendTo(target.socket, {
        t: 'invite',
        fromId: conn.id,
        fromName: conn.name,
        roomId: invited.id,
        roomName: invited.name,
        ts: Date.now()
      });
      break;
    }
    case 'ping': {
      sendTo(conn.socket, { t: 'pong', ts: message.ts });
      break;
    }
    default:
      fail(conn.socket, '지원하지 않는 요청입니다');
  }
}

/* ------------------------------------------------------------------ *
 * static client hosting
 * ------------------------------------------------------------------ */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8'
};

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // Render's health check (and uptime pings) must always answer 200.
  if (url.pathname === '/health') {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*'
    });
    res.end(
      JSON.stringify({
        ok: true,
        rooms: rooms.size,
        players: connections.size,
        aiRooms: aiWorld.rooms.length,
        aiWaiting: aiWorld.state().waitingAi,
        aiPersonas: AI_PERSONAS.length,
        uptime: Math.round(process.uptime())
      })
    );
    return;
  }

  // The static client lives on GitHub Pages, so the API is cross-origin.
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': 'content-type'
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  let filePath = path.join(CLIENT_DIST, decodeURIComponent(url.pathname));
  if (!filePath.startsWith(CLIENT_DIST)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = path.join(filePath, 'index.html');
  } catch {
    filePath = path.join(CLIENT_DIST, 'index.html');
  }

  try {
    const data = await readFile(filePath);
    const isHtml = path.extname(filePath) === '.html';
    // Tell the client it is served by the game server (automatic online mode)
    // without any extra request that could log a console error on static hosts.
    const body = isHtml
      ? data.toString('utf8').replace('<head>', '<head>\n    <meta name="nt-server" content="1" />')
      : data;
    res.writeHead(200, { ...cors, 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('클라이언트 빌드가 없습니다. `npm run build` 후 다시 시도하세요.');
  }
}

/* ------------------------------------------------------------------ *
 * boot
 * ------------------------------------------------------------------ */

const httpServer = createServer((req, res) => {
  void serveStatic(req, res);
});

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (socket) => {
  const conn: Connection = {
    id: randomUUID().slice(0, 8),
    name: '손님',
    avatarId: DEFAULT_AVATAR_ID,
    rankIndex: 0,
    roomId: null,
    socket,
    messages: 0,
    windowStart: Date.now()
  };
  connections.set(socket, conn);

  socket.on('message', (data) => {
    handleMessage(conn, data.toString());
  });

  socket.on('close', () => {
    leaveRoom(conn);
    connections.delete(socket);
    aiSubscribers.delete(socket);
    broadcastRoomList();
    broadcastUsers();
  });

  socket.on('error', () => {
    leaveRoom(conn);
    connections.delete(socket);
    aiSubscribers.delete(socket);
    broadcastUsers();
  });

  sendTo(socket, { t: 'welcome', id: conn.id, rooms: listRooms(), name: conn.name, users: onlineUsers() });
});

// The lobby AI world boots with the server: AI rooms open and play at once.
aiWorld.start();

/** AI 방 상태(게임중↔대기)는 몇 초마다 접속자 목록에 반영한다. */
const aiPulse = setInterval(() => {
  if (connections.size > 0) {
    broadcastUsers();
    pushAiState();
  }
}, 4000);

const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.readyState === 1) socket.ping();
  }
}, 30000);

wss.on('close', () => {
  clearInterval(heartbeat);
  clearInterval(aiPulse);
});

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`[ntetris] server listening on http://0.0.0.0:${PORT} (ws: /ws)`);
});

export { httpServer, wss, rooms, aiWorld };
