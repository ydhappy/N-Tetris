import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, RoomInfo, ServerMessage } from '@ntetris/core';
import { DEFAULT_AVATAR_ID, generateNickname, isAvatarId, validateNickname, type AvatarId } from '@ntetris/core';
import { Room, type CreateRoomOptions } from './room.js';

const PORT = Number(process.env.PORT ?? 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(__dirname, '../../client/dist');

interface Connection {
  id: string;
  name: string;
  avatarId: AvatarId;
  roomId: string | null;
  socket: WebSocket;
  messages: number;
  windowStart: number;
}

const rooms = new Map<string, Room>();
const connections = new Map<WebSocket, Connection>();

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

function joinRoom(conn: Connection, room: Room): void {
  const player = room.addPlayer(conn.name, conn.socket, false, conn.id, 'normal', conn.avatarId);
  if (!player) {
    fail(conn.socket, '방에 입장할 수 없습니다 (정원 초과 또는 진행 중)');
    return;
  }
  conn.roomId = room.id;
  sendTo(conn.socket, { t: 'room', room: room.toState() });
  broadcastRoomState(room);
  broadcastRoomList();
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
      sendTo(conn.socket, { t: 'welcome', id: conn.id, rooms: listRooms(), name: conn.name });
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
      const result = room.addBot(conn.id, message.slot, message.level);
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
    case 'setBotLevel': {
      if (!room) return fail(conn.socket, '방에 입장해 있지 않습니다');
      const result = room.setBotLevel(conn.id, Number(message.slot), message.level);
      if (!result.ok) return fail(conn.socket, result.reason ?? '난이도를 바꿀 수 없습니다');
      broadcastRoomState(room);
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
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: connections.size }));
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
    res.writeHead(200, { 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream' });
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
    broadcastRoomList();
  });

  socket.on('error', () => {
    leaveRoom(conn);
    connections.delete(socket);
  });

  sendTo(socket, { t: 'welcome', id: conn.id, rooms: listRooms(), name: conn.name });
});

const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.readyState === 1) socket.ping();
  }
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`[ntetris] server listening on http://0.0.0.0:${PORT} (ws: /ws)`);
});

export { httpServer, wss, rooms };
