/**
 * Server-side AI world (ServerAiWorld) end-to-end test.
 *
 *   node test/ai-world.mjs
 *
 * Boots the built server and checks that the AI characters open rooms by
 * themselves, appear in 접속자/방 목록, that the AI 운영 관리 protocol drives
 * the world (settings, per-character difficulty/persona, create/start/dissolve),
 * that a person can walk into an AI room and take it over, and that finished
 * matches land in each AI's career record.
 */
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3500 + Math.floor(Math.random() * 300);
const HTTP = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + String(detail).slice(0, 220) : ''}`);
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class Client {
  constructor(name) {
    this.name = name;
    this.messages = [];
    this.waiters = [];
    this.ws = new WebSocket(WS_URL);
    this.ws.on('message', (d) => {
      const msg = JSON.parse(d.toString());
      this.messages.push(msg);
      for (const w of [...this.waiters]) {
        if (w.match(msg)) {
          w.resolve(msg);
          this.waiters.splice(this.waiters.indexOf(w), 1);
        }
      }
    });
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

  /** Resolves with the first *new* message matching the predicate. */
  waitNext(match, timeoutMs = 5000) {
    const start = this.messages.length;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== wrapped);
        reject(new Error(`${this.name}: timeout waiting for message`));
      }, timeoutMs);
      const wrapped = (m) => {
        clearTimeout(timer);
        resolve(m);
      };
      this.waiters.push({ match: (m) => this.messages.indexOf(m) >= start && match(m), resolve: wrapped });
    });
  }

  close() {
    this.ws.close();
  }
}

/** Asks for the live AI 운영 관리 state and returns the newest answer. */
async function freshState(client) {
  const before = client.messages.length;
  client.send({ t: 'aiOps', action: { op: 'state' } });
  await wait(180);
  const states = client.messages.slice(before).filter((m) => m.t === 'aiState');
  return states[states.length - 1]?.state ?? null;
}

const AI_STATUSES = ['lobby', 'room', 'playing'];
const PERSONAS = ['attacker', 'combo', 'stable', 'speed'];

async function health() {
  const res = await fetch(`${HTTP}/health`);
  return res.json();
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'dist', 'index.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => process.stderr.write(d));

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
  check('server boots', up, HTTP);
  if (!up) {
    server.kill();
    process.exit(1);
  }

  /* ---------------- AI rooms exist without a single human ---------------- */

  await wait(1200);
  const h = await health();
  check('health reports AI rooms', h.aiRooms >= 1, JSON.stringify(h));
  check('health reports waiting AI', h.aiWaiting >= 1, `waiting=${h.aiWaiting}`);
  check('health reports four personas', h.aiPersonas === 4, `personas=${h.aiPersonas}`);

  const a = new Client('A');
  await a.ready();
  a.send({ t: 'hello', protocol: 1, name: 'AI테스터' });
  const welcome = await a.waitNext((m) => m.t === 'welcome');
  const aiUsers = (welcome.users ?? []).filter((u) => u.bot);
  check('welcome lists AI characters in 접속자', aiUsers.length >= 2, `ai=${aiUsers.length}`);
  check(
    'AI rows carry status · tier · persona · career',
    aiUsers.every(
      (u) =>
        AI_STATUSES.includes(u.status) &&
        Number.isInteger(u.tier) &&
        u.tier >= 1 &&
        u.tier <= 7 &&
        PERSONAS.includes(u.persona) &&
        typeof u.wins === 'number' &&
        typeof u.losses === 'number'
    ),
    JSON.stringify(aiUsers[0])
  );
  const waiting = aiUsers.filter((u) => u.status === 'lobby');
  check('대기 AI pool is exposed as 대기중 rows', waiting.length === h.aiWaiting, `lobbyRows=${waiting.length}`);

  const aiRooms = (welcome.rooms ?? []).filter((r) => r.aiRoom);
  check('lobby list carries AI rooms', aiRooms.length >= 1, `aiRooms=${aiRooms.length}`);
  check(
    'AI rooms stay joinable (one open seat)',
    aiRooms.every((r) => r.playerCount < r.maxPlayers),
    JSON.stringify(aiRooms.map((r) => `${r.playerCount}/${r.maxPlayers}`))
  );

  /* ---------------- AI 운영 관리 protocol ---------------- */

  let state = await freshState(a);
  check('aiOps state describes the world', state.autoCreate === true && state.activeRooms >= 1, `rooms=${state.activeRooms}`);
  check('aiOps state lists characters', state.characters.length >= 2, `chars=${state.characters.length}`);
  check('aiOps state carries room rows', state.rooms.length === state.activeRooms, `rooms=${state.rooms.length}`);
  check(
    'characters expose tier 1..7 and a persona',
    state.characters.every((c) => c.tier >= 1 && c.tier <= 7 && PERSONAS.includes(c.persona)),
    JSON.stringify(state.characters[0])
  );
  const recordBefore = new Map(state.characters.map((c) => [c.name, c.wins + c.losses]));

  a.send({ t: 'aiOps', action: { op: 'settings', targetRooms: 1, targetWaiting: 6 } });
  await a.waitNext((m) => m.t === 'aiState' && m.state.activeRooms === 1);
  state = await freshState(a);
  check('targetRooms = 1 closes the extra AI rooms', state.activeRooms === 1, `rooms=${state.activeRooms}`);
  check('targetWaiting = 6 fills the lobby pool', state.waitingAi === 6, `waiting=${state.waitingAi}`);
  check(
    'lobby rows follow the new target',
    state.characters.filter((c) => c.status === 'lobby').length === 6,
    `lobby=${state.characters.filter((c) => c.status === 'lobby').length}`
  );

  const seated = state.characters.find((c) => c.roomId);
  check('a seated character is available to tune', !!seated, seated?.name);
  a.send({ t: 'aiOps', action: { op: 'set', name: seated.name, tier: 7, persona: 'attacker' } });
  await a.waitNext(
    (m) => m.t === 'aiState' && m.state.characters.some((c) => c.name === seated.name && c.tier === 7 && c.persona === 'attacker')
  );
  state = await freshState(a);
  const tuned = state.characters.find((c) => c.name === seated.name);
  check('per-character difficulty/persona change sticks', tuned.tier === 7 && tuned.persona === 'attacker', JSON.stringify(tuned));

  a.send({ t: 'aiOps', action: { op: 'createRoom' } });
  await a.waitNext((m) => m.t === 'aiState' && m.state.activeRooms === 2);
  state = await freshState(a);
  check('immediate AI room creation', state.activeRooms === 2, `rooms=${state.activeRooms}`);

  const created = state.rooms[state.rooms.length - 1];
  check('a new AI room waits for its 매치 시작', created.status === 'waiting', created.status);
  a.send({ t: 'aiOps', action: { op: 'startMatch', roomId: created.id } });
  await a.waitNext(
    (m) => m.t === 'aiState' && m.state.rooms.some((r) => r.id === created.id && r.status === 'playing')
  );
  state = await freshState(a);
  check('매치 시작 starts the waiting AI room', state.rooms.find((r) => r.id === created.id)?.status === 'playing', JSON.stringify(state.rooms.map((r) => r.status)));

  a.send({ t: 'aiOps', action: { op: 'dissolveRoom', roomId: created.id } });
  await a.waitNext((m) => m.t === 'aiState' && m.state.activeRooms === 1);
  state = await freshState(a);
  check('AI room dissolve', state.activeRooms === 1, `rooms=${state.activeRooms}`);

  /* ---------------- walking into an AI room ---------------- */

  const aiRoom = state.rooms[0];
  a.send({ t: 'aiOps', action: { op: 'settings', autoCreate: false } });
  await a.waitNext((m) => m.t === 'aiState' && m.state.autoCreate === false);
  a.send({ t: 'joinRoom', roomId: aiRoom.id, name: 'AI테스터' });
  const joined = await a.waitNext((m) => m.t === 'room' && m.room && m.room.id === aiRoom.id);
  const me = joined.room.players.find((p) => !p.isBot);
  check('a human can walk into an AI room', !!me && joined.room.players.length >= 3, `players=${joined.room.players.length}`);
  check('the newcomer becomes the host', joined.room.hostId === me?.id, `host=${joined.room.hostId}`);
  check(
    'the room keeps its AI roster and seats the human',
    joined.room.players.filter((p) => p.isBot).length >= 2,
    `bots=${joined.room.players.filter((p) => p.isBot).length}`
  );
  check('the AI room drops to 대기 on take-over', joined.room.status === 'waiting', joined.room.status);
  check(
    'seated bots keep their operating profile',
    joined.room.players.filter((p) => p.isBot).every((p) => p.aiTier >= 1 && p.aiTier <= 7 && PERSONAS.includes(p.persona)),
    JSON.stringify(joined.room.players.find((p) => p.isBot))
  );

  state = await freshState(a);
  check('auto-create off leaves no replacement room', state.activeRooms === 0, `rooms=${state.activeRooms}`);
  check('the taken room is no longer an AI room', !state.rooms.some((r) => r.id === aiRoom.id));

  /* ---------------- a real match inside the taken room ---------------- */

  a.send({ t: 'ready', ready: true });
  a.send({ t: 'start' });
  const started = await a.waitNext((m) => m.t === 'start' && m.room.id === aiRoom.id);
  check('the human starts the room with its AI roster', started.room.status === 'playing', `players=${started.room.players.length}`);
  const snap = await a.waitNext((m) => m.t === 'snapshot' && m.players.length >= 3);
  check('snapshots stream a real AI match', snap.players.length >= 3, `players=${snap.players.length}`);

  // Give the bots a few seconds, then look at their boards again.
  await wait(3500);
  a.send({ t: 'input', action: { type: 'rotate', dir: 1 } });
  const late = await a.waitNext((m) => m.t === 'snapshot');
  const botBlocks = late.players
    .filter((p) => p.bot)
    .map((p) => p.engine.board.join('').split('').filter((ch) => ch !== '.').length);
  check('AI boards are really playing', botBlocks.some((n) => n > 0), `blocks=${JSON.stringify(botBlocks)}`);
  check(
    'AI boards carry the live piece queue and score fields',
    late.players.filter((p) => p.bot).every((p) => Array.isArray(p.engine.queue) && typeof p.engine.score === 'number'),
    `bots=${late.players.filter((p) => p.bot).length}`
  );

  // Leave the taken room: it goes back to the AI world's target.
  a.send({ t: 'leaveRoom' });
  await a.waitNext((m) => m.t === 'room' && m.room === null);
  a.send({ t: 'aiOps', action: { op: 'settings', autoCreate: true, targetRooms: 2 } });
  await a.waitNext((m) => m.t === 'aiState' && m.state.activeRooms === 2);
  state = await freshState(a);
  check('auto-create brings the AI rooms back', state.activeRooms === 2, `rooms=${state.activeRooms}`);

  /* ---------------- matches land in the career records ---------------- */

  // A full AI match takes a minute or two of real time: the rooms keep
  // playing while we poll, exactly like the live lobby.
  let grew = false;
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && !grew) {
    await wait(3000);
    state = await freshState(a);
    grew = state.characters.some((c) => (c.wins + c.losses) !== recordBefore.get(c.name));
  }
  check(
    'finished matches land in the AI career records',
    grew,
    JSON.stringify(state.characters.slice(0, 4).map((c) => `${c.name}:${c.wins}/${c.losses}`))
  );

  // Two rooms may be in their 2.6s restart pause at the same moment: retry.
  let playing = 0;
  for (let attempt = 0; attempt < 6 && playing < 2; attempt++) {
    state = await freshState(a);
    playing = state.characters.filter((c) => c.status === 'playing').length;
    if (playing >= 2) break;
    await wait(1500);
  }
  check('AI rooms are playing without a human', playing >= 2, `playing=${playing}`);
  check(
    'every AI room reports playing/waiting status',
    state.rooms.every((r) => r.status === 'playing' || r.status === 'waiting'),
    JSON.stringify(state.rooms.map((r) => `${r.name}:${r.status}`))
  );

  a.close();
  server.kill();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('AI WORLD TEST ERROR', err);
  process.exit(1);
});
