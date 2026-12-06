/**
 * End-to-end smoke test for the multiplayer server.
 *
 *   node test/smoke.mjs
 *
 * Boots the built server on a random port, connects two WebSocket clients,
 * creates/joins a room, starts a match, sends real inputs, plays a chat
 * message and asserts the authoritative snapshots arrive.
 */
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3100 + Math.floor(Math.random() * 400);
const HTTP = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class Client {
  constructor(name) {
    this.name = name;
    this.messages = [];
    this.ws = new WebSocket(WS_URL);
    this.ws.on('message', (d) => {
      const msg = JSON.parse(d.toString());
      this.messages.push(msg);
      if (this.waiters.length) {
        for (const w of [...this.waiters]) {
          if (w.match(msg)) {
            w.resolve(msg);
            this.waiters.splice(this.waiters.indexOf(w), 1);
          }
        }
      }
    });
    this.waiters = [];
  }

  ready() {
    return new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  waitFor(match, timeoutMs = 4000) {
    const found = this.messages.find(match);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name}: timeout waiting for message`)), timeoutMs);
      this.waiters.push({
        match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        }
      });
    });
  }

  close() {
    this.ws.close();
  }
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'dist', 'index.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => process.stderr.write(d));

  // wait for the HTTP health endpoint
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${HTTP}/health`);
      if (res.ok) {
        up = true;
        break;
      }
    } catch {
      /* not up yet */
    }
    await wait(150);
  }
  check('server boots and answers /health', up, HTTP);
  if (!up) {
    server.kill();
    process.exit(1);
  }

  // A human may never join under a nickname reserved for the AI pool.
  const intruder = new Client('C');
  await intruder.ready();
  intruder.send({ t: 'hello', protocol: 1, name: '루나' });
  const reserved = await intruder.waitFor((m) => m.t === 'error');
  check('reserved AI nickname is rejected', String(reserved.message).includes('AI'), reserved.message);
  intruder.close();

  const a = new Client('A');
  await a.ready();
  a.send({ t: 'hello', protocol: 1, name: '테스터A' });
  const welcome = await a.waitFor((m) => m.t === 'welcome');
  check('client receives welcome', !!welcome.id, `id=${welcome.id}`);
  check('welcome carries the lobby user list', Array.isArray(welcome.users), JSON.stringify(welcome.users));

  a.send({ t: 'createRoom', name: '테스트 방', mode: 'item', teamMode: 'solo', maxPlayers: 4 });
  const roomMsg = await a.waitFor((m) => m.t === 'room' && m.room && m.room.players.length === 1);
  const roomId = roomMsg.room.id;
  check('room created', !!roomId, `room=${roomId}`);
  check('creator becomes host', roomMsg.room.hostId === roomMsg.room.players[0].id);

  const b = new Client('B');
  await b.ready();
  b.send({ t: 'hello', protocol: 1, name: '테스터B' });
  await b.waitFor((m) => m.t === 'welcome');
  b.send({ t: 'joinRoom', roomId, name: '테스터B' });
  const bRoom = await b.waitFor((m) => m.t === 'room' && m.room && m.room.id === roomId);
  check('second player joins', bRoom.room.players.length === 2, `players=${bRoom.room.players.length}`);
  check('room carries a lobby channel', bRoom.room.channel === 'free', bRoom.room.channel);

  // Lobby presence list: both humans are visible with their status.
  const usersMsg = await a.waitFor((m) => m.t === 'users' && m.users.length >= 2);
  check('lobby online users broadcast', usersMsg.users.length >= 2, JSON.stringify(usersMsg.users));
  check(
    'users carry status and mini-character',
    usersMsg.users.every((u) => typeof u.status === 'string' && typeof u.avatarId === 'string')
  );

  // Lobby chat is delivered to everyone.
  b.send({ t: 'lobbyChat', text: '대기실 안녕하세요' });
  const lobbyChat = await a.waitFor((m) => m.t === 'lobbyChat' && m.text === '대기실 안녕하세요');
  check('lobby chat broadcast', lobbyChat.name === '테스터B', lobbyChat.name);

  // Whisper only to the target (and the sender).
  const aId = welcome.id;
  b.send({ t: 'whisper', toId: aId, text: '귓속말입니다' });
  const whisper = await a.waitFor((m) => m.t === 'whisper' && m.text === '귓속말입니다');
  check('whisper delivered to its target', whisper.toId === aId && whisper.fromName === '테스터B', JSON.stringify(whisper));

  // Invite: host invites B into the room.
  b.send({ t: 'leaveRoom' });
  await b.waitFor((m) => m.t === 'room' && m.room === null);
  await wait(120);
  a.send({ t: 'invite', toId: whisper.fromId, roomId });
  const invite = await b.waitFor((m) => m.t === 'invite');
  check('room invite reaches the guest', invite.roomId === roomId && invite.fromName === '테스터A', JSON.stringify(invite));
  b.send({ t: 'joinRoom', roomId, name: '테스터B' });
  await b.waitFor((m) => m.t === 'room' && m.room && m.room.id === roomId);

  // Host-only AI management over the protocol.
  b.send({ t: 'addBot', slot: 3 });
  const denied = await b.waitFor((m) => m.t === 'error');
  check('guest cannot add AI', String(denied.message).includes('방장'), denied.message);

  a.send({ t: 'addBot', slot: 3 });
  const withBot = await a.waitFor(
    (m) => m.t === 'room' && m.room && m.room.players.some((p) => p.slot === 3 && p.isBot)
  );
  const bot = withBot.room.players.find((p) => p.slot === 3);
  check(
    'host adds an AI whose company rank sets its tier',
    !!bot && bot.isBot && bot.botRank >= 0 && bot.botRank <= 12,
    JSON.stringify(bot)
  );
  check('room no longer carries a manual AI level', !!bot && !('botLevel' in bot));

  a.send({ t: 'removeBot', slot: 3 });
  const removed = await a.waitFor(
    (m) => m.t === 'room' && m.room && !m.room.players.some((p) => p.slot === 3)
  );
  check('host removes the AI', !!removed);

  a.send({ t: 'ready', ready: true });
  b.send({ t: 'ready', ready: true });
  await wait(120);
  a.send({ t: 'start' });

  const startA = await a.waitFor((m) => m.t === 'start');
  const startB = await b.waitFor((m) => m.t === 'start');
  check('match starts for both players', !!startA.seed && !!startB.seed, `seed=${startA.seed}`);

  const snap = await a.waitFor((m) => m.t === 'snapshot' && m.players.length >= 2);
  check('authoritative snapshots broadcast', snap.players.length >= 2, `players=${snap.players.length}`);
  check('snapshot contains engine state', typeof snap.players[0].engine.board[0] === 'string');

  // Drive player A with real inputs
  for (let i = 0; i < 8; i++) {
    a.send({ t: 'input', action: { type: 'move', dir: i % 2 === 0 ? -1 : 1 } });
    a.send({ t: 'input', action: { type: 'rotate', dir: 1 } });
    a.send({ t: 'input', action: { type: 'hardDrop' } });
    await wait(60);
  }

  await wait(400);
  const later = [...a.messages].reverse().find((m) => m.t === 'snapshot');
  const me = later.players.find((p) => p.id === welcome.id);
  const blocks = me.engine.board.join('').split('').filter((c) => c !== '.').length;
  check('inputs move the real board', blocks > 0, `${blocks} cells settled`);
  check('drops add no score (line clears only)', me.engine.score === 0, `score=${me.engine.score}`);

  // Chat
  a.send({ t: 'chat', text: '안녕하세요' });
  const chat = await b.waitFor((m) => m.t === 'chat');
  check('chat relays to the other player', chat.text === '안녕하세요', `from=${chat.name}`);

  // Target selection
  const bId = bRoom.room.players.find((p) => p.id !== welcome.id).id;
  a.send({ t: 'setTarget', targetId: bId });
  await wait(300);
  const withTarget = [...a.messages].reverse().find((m) => m.t === 'snapshot');
  const meTarget = withTarget.players.find((p) => p.id === welcome.id);
  check('target selection is stored', meTarget.target === bId, `target=${meTarget.target}`);

  // Leaving mid-match finishes it; the room must survive with its roster.
  b.send({ t: 'leaveRoom' });
  await wait(250);
  const finished = await a.waitFor((m) => m.t === 'finished', 3000);
  check('leaving mid-match finishes the match', Array.isArray(finished.winnerIds), `winners=${finished.winnerIds.length}`);
  const afterLeave = await a.waitFor((m) => m.t === 'room' && m.room && m.room.players.length === 1, 3000);
  check('leaving removes the player', afterLeave.room.players.length === 1);
  check('room stays alive and rejoins the lobby', afterLeave.room.status === 'waiting', afterLeave.room.status);

  // A fresh client still sees the room while its host (a human) is in it.
  const watcher = new Client('D');
  await watcher.ready();
  watcher.send({ t: 'hello', protocol: 1, name: '테스터D' });
  await watcher.waitFor((m) => m.t === 'welcome');
  watcher.send({ t: 'listRooms' });
  const stillThere = await watcher.waitFor((m) => m.t === 'rooms', 3000);
  check('room is listed after the match', stillThere.rooms.some((r) => r.id === roomId));

  // The last human leaves: only bots remain, so the room is deleted.
  a.send({ t: 'leaveRoom' });
  await wait(300);
  watcher.send({ t: 'listRooms' });
  const gone = await watcher.waitFor(
    (m) => m.t === 'rooms' && !m.rooms.some((r) => r.id === roomId),
    3000
  );
  check('room is deleted when no human is left', !!gone);

  a.close();
  b.close();
  watcher.close();
  server.kill();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE ERROR', err);
  process.exit(1);
});
