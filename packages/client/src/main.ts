import Phaser from 'phaser';
import './styles.css';
import { ITEMS, type ItemCode, type PlayerSnapshot, type RoomInfo, type RoomState } from '@ntetris/core';
import { Net, defaultServerUrl } from './net';
import { ArenaScene } from './scene';
import { Hud } from './hud';
import { InputController } from './input';
import { LocalMatch } from './local';
import { audio } from './audio';
import type { PlayerView } from './types';

/* ------------------------------------------------------------------ *
 * tiny dom helpers
 * ------------------------------------------------------------------ */

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

type ScreenName = 'lobby' | 'room' | 'game';

/* ------------------------------------------------------------------ *
 * app state
 * ------------------------------------------------------------------ */

const state = {
  screen: 'lobby' as ScreenName,
  selfId: '',
  name: localStorage.getItem('nt_name') ?? '',
  room: null as RoomState | null,
  rooms: [] as RoomInfo[],
  players: [] as PlayerView[],
  targetId: null as string | null,
  mode: 'item' as 'item' | 'normal',
  solo: null as LocalMatch | null,
  practice: null as LocalMatch | null,
  finished: false,
  lastTs: 0,
  viewTick: 0
};

const net = new Net();
const hud = new Hud();

/* ------------------------------------------------------------------ *
 * screens
 * ------------------------------------------------------------------ */

function showScreen(name: ScreenName): void {
  for (const s of ['lobby', 'room', 'game'] as ScreenName[]) {
    byId(`screen-${s}`).classList.toggle('is-active', s === name);
  }
  state.screen = name;
  document.body.dataset.screen = name;
  if (name === 'game') {
    ensurePhaser();
    requestAnimationFrame(resizeArena);
  }
}

function setConn(status: 'on' | 'off' | 'wait', text: string): void {
  const dot = byId('connDot');
  dot.className = `dot ${status === 'on' ? 'on' : status === 'off' ? 'off' : ''}`;
  byId('connText').textContent = text;
  byId<HTMLButtonElement>('reconnectBtn').hidden = status !== 'off';
}

/* ------------------------------------------------------------------ *
 * phaser
 * ------------------------------------------------------------------ */

let game: Phaser.Game | null = null;
let scene: ArenaScene | null = null;

function ensurePhaser(): void {
  if (game) return;
  game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'arena',
    backgroundColor: '#050a18',
    transparent: false,
    scale: {
      mode: Phaser.Scale.RESIZE,
      width: 320,
      height: 480
    },
    banner: false,
    audio: { noAudio: true },
    scene: [ArenaScene]
  });
  let attempts = 0;
  const attach = () => {
    const candidate = game?.scene.getScene('arena') as ArenaScene | undefined;
    if (candidate && candidate.scene.isActive()) {
      scene = candidate;
      scene.onSelectTarget = (id) => {
        const player = state.players.find((p) => p.id === id);
        if (player) useItemOnSlot(player.slot);
      };
      scene.setViews(state.players, state.selfId);
      return;
    }
    if (attempts++ < 240) requestAnimationFrame(attach);
  };
  attach();
}

function resizeArena(): void {
  if (!game) return;
  const host = byId('arena');
  const width = host.clientWidth;
  const height = host.clientHeight;
  if (width > 0 && height > 0) game.scale.resize(width, height);
}

window.addEventListener('resize', () => {
  if (state.screen === 'game') resizeArena();
});

/* ------------------------------------------------------------------ *
 * hud / chat
 * ------------------------------------------------------------------ */

hud.bind();

const chatDock = byId('chatDock');
const gameChatInput = byId<HTMLInputElement>('gameChatInput');
let chatOpen = false;

function openChat(): void {
  chatOpen = true;
  chatDock.hidden = false;
  gameChatInput.focus();
  input.enabled = false;
  byId('focusHint').innerHTML = '채팅 입력 중 · <kbd>Esc</kbd> 게임으로';
}

function closeChat(): void {
  chatOpen = false;
  gameChatInput.blur();
  chatDock.hidden = true;
  input.enabled = true;
  byId('focusHint').innerHTML = '게임 조작 중 · <kbd>Esc</kbd> 채팅';
}

function toggleChat(): void {
  if (chatOpen) closeChat();
  else openChat();
}

// pointerdown fires before the browser moves focus, so the toggle cannot be
// swallowed by the chat input's blur handler.
byId('chatToggle').addEventListener('pointerdown', (event) => {
  event.preventDefault();
  toggleChat();
});

byId<HTMLFormElement>('gameChatForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = gameChatInput.value.trim();
  if (!text) return;
  if (state.solo || state.practice) {
    hud.addChat('나', text);
  } else {
    net.send({ t: 'chat', text });
  }
  gameChatInput.value = '';
  closeChat();
});

/* ------------------------------------------------------------------ *
 * input
 * ------------------------------------------------------------------ */

const input = new InputController({
  onIntent: (action) => {
    audio.unlock();
    if (state.practice) state.practice.input(action);
    else if (state.solo) state.solo.input(action);
    else net.send({ t: 'input', action });
    if (action.type === 'rotate') audio.rotate();
    else if (action.type === 'hardDrop') audio.lock();
    else if (action.type === 'hold') audio.hold();
    else if (action.type === 'move') audio.move();
  },
  onItem: (slot) => useItemOnSlot(slot),
  onDiscard: () => {
    if (state.practice) state.practice.discard();
    else if (state.solo) state.solo.discard();
    else net.send({ t: 'discardItem', slot: 0 });
  },
  onToggleChat: toggleChat
});
input.attach();
input.bindPad(byId('touchPad'));

function useItemOnSlot(slot: number): void {
  if (state.practice) {
    hud.toast('연습 중에는 아이템이 상대에게 적용되지 않습니다');
    return;
  }
  if (state.solo) {
    const result = state.solo.useItemOnSlot(slot);
    if (!result.ok && result.reason) hud.toast(result.reason, 'bad');
    else audio.item();
    return;
  }
  const target = state.players.find((p) => p.slot === slot);
  if (!target) return;
  state.targetId = target.id;
  net.send({ t: 'useItem', slot: 0, targetId: target.id });
  net.send({ t: 'setTarget', targetId: target.id });
  audio.item();
}

hud.onTarget = (slot) => useItemOnSlot(slot);
hud.onUseItem = () => {
  const target =
    state.players.find((p) => p.id === state.targetId && p.alive) ??
    state.players.find((p) => p.id !== state.selfId && p.alive);
  if (!target) {
    hud.toast('사용할 대상이 없습니다', 'bad');
    return;
  }
  useItemOnSlot(target.slot);
};

byId('discardBtn').addEventListener('click', () => {
  if (state.practice) state.practice.discard();
  else if (state.solo) state.solo.discard();
  else net.send({ t: 'discardItem', slot: 0 });
});

/* ------------------------------------------------------------------ *
 * lobby
 * ------------------------------------------------------------------ */

function renderRoomList(): void {
  const list = byId('roomList');
  if (state.rooms.length === 0) {
    list.innerHTML = '<p class="muted">열린 방이 없습니다. 방을 만들어 보세요.</p>';
    return;
  }
  list.innerHTML = state.rooms
    .map((room) => {
      const modeChip = room.mode === 'item' ? '<span class="chip item">아이템전</span>' : '<span class="chip normal">노아이템전</span>';
      const teamChip =
        room.teamMode === 'solo' ? '<span class="chip">개인전</span>' : `<span class="chip">${room.teamMode === 'team2' ? '2:2' : '3:3'} 팀전</span>`;
      const statusChip =
        room.status === 'playing' ? '<span class="chip playing">진행 중</span>' : '<span class="chip">대기</span>';
      const joinable = room.status === 'waiting' && room.playerCount < room.maxPlayers;
      return `<div class="room-item">
        <div>
          <div class="title">${escapeHtml(room.name)}</div>
          <div class="meta">${modeChip}${teamChip}${statusChip}<span class="chip">${room.playerCount}/${room.maxPlayers}명</span></div>
        </div>
        <button class="mini-btn" data-room="${room.id}" ${joinable ? '' : 'disabled'}>${joinable ? '입장' : '만석'}</button>
      </div>`;
    })
    .join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

byId('roomList').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-room]');
  if (!button) return;
  saveName();
  // refresh the server side nickname before entering the room
  net.send({ t: 'hello', protocol: 1, name: state.name });
  net.send({ t: 'joinRoom', roomId: button.dataset.room!, name: state.name });
});

byId('createRoomBtn').addEventListener('click', () => {
  saveName();
  if (!net.connected) {
    hud.toast('서버에 연결되어 있지 않습니다', 'bad');
    return;
  }
  net.send({ t: 'hello', protocol: 1, name: state.name });
  net.send({
    t: 'createRoom',
    name: byId<HTMLInputElement>('newRoomName').value.trim() || `${state.name}의 방`,
    mode: byId<HTMLSelectElement>('newRoomMode').value as 'item' | 'normal',
    teamMode: byId<HTMLSelectElement>('newRoomTeam').value as 'solo' | 'team2' | 'team3',
    maxPlayers: 6
  });
});

byId('refreshBtn').addEventListener('click', () => net.send({ t: 'listRooms' }));

byId('soloBtn').addEventListener('click', () => {
  saveName();
  audio.unlock();
  startSolo();
});

byId('reconnectBtn').addEventListener('click', () => void connect());

function saveName(): void {
  const value = byId<HTMLInputElement>('playerName').value.trim();
  state.name = value || state.name || '플레이어';
  byId<HTMLInputElement>('playerName').value = state.name;
  localStorage.setItem('nt_name', state.name);
}

/* ------------------------------------------------------------------ *
 * room screen
 * ------------------------------------------------------------------ */

function renderRoom(room: RoomState): void {
  state.room = room;
  state.mode = room.mode;
  byId('roomTitle').textContent = room.name;
  const modeText = room.mode === 'item' ? '아이템전' : '노아이템전';
  const teamText = room.teamMode === 'solo' ? '개인전' : room.teamMode === 'team2' ? '2:2 팀전' : '3:3 팀전';
  byId('roomMeta').textContent = `${modeText} · ${teamText} · ${room.players.length}/${room.maxPlayers}명`;

  const slots = Array.from({ length: room.maxPlayers }, (_, i) => i + 1);
  byId('slotGrid').innerHTML = slots
    .map((slot) => {
      const player = room.players[slot - 1];
      if (!player) {
        return `<div class="slot-card"><span class="slot-no">${slot}</span><span class="slot-name muted">빈 자리</span><span class="slot-tags"><span class="tag">AI 대기</span></span></div>`;
      }
      const tags: string[] = [];
      if (room.teamMode !== 'solo') tags.push(`<span class="tag team${player.team}">${player.team === 0 ? '블루' : '레드'}</span>`);
      if (player.isHost) tags.push('<span class="tag host">방장</span>');
      if (player.isBot) tags.push('<span class="tag bot">AI</span>');
      if (player.ready) tags.push('<span class="tag ready">준비</span>');
      const me = player.id === state.selfId;
      return `<div class="slot-card filled ${me ? 'me' : ''}"><span class="slot-no">${slot}</span><span class="slot-name">${escapeHtml(player.name)}${me ? ' (나)' : ''}</span><span class="slot-tags">${tags.join('')}</span></div>`;
    })
    .join('');

  const me = room.players.find((p) => p.id === state.selfId);
  const isHost = room.hostId === state.selfId;
  const readyBtn = byId<HTMLButtonElement>('readyBtn');
  readyBtn.textContent = me?.ready ? '준비 취소' : '준비';
  readyBtn.disabled = room.status !== 'waiting';
  const startBtn = byId<HTMLButtonElement>('startBtn');
  startBtn.disabled = !isHost || room.status !== 'waiting';
  startBtn.textContent = isHost ? '시작' : '방장만 시작';
}

byId('readyBtn').addEventListener('click', () => {
  const me = state.room?.players.find((p) => p.id === state.selfId);
  net.send({ t: 'ready', ready: !me?.ready });
});

byId('startBtn').addEventListener('click', () => net.send({ t: 'start' }));

byId('roomExitBtn').addEventListener('click', () => {
  net.send({ t: 'leaveRoom' });
  state.room = null;
  showScreen('lobby');
});

byId('gameExitBtn').addEventListener('click', () => {
  leaveGame();
});

byId('resultLobbyBtn').addEventListener('click', () => {
  byId('overlay-result').classList.remove('open');
  leaveGame();
});

function leaveGame(): void {
  state.solo = null;
  state.practice = null;
  state.players = [];
  state.finished = false;
  byId('overlay-result').classList.remove('open');
  if (net.connected) net.send({ t: 'leaveRoom' });
  state.room = null;
  showScreen('lobby');
  net.send({ t: 'listRooms' });
}

const roomChatForm = byId<HTMLFormElement>('roomChatForm');
roomChatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const inputEl = byId<HTMLInputElement>('roomChatInput');
  const text = inputEl.value.trim();
  if (!text) return;
  net.send({ t: 'chat', text });
  inputEl.value = '';
});

function addRoomChat(name: string, text: string, system = false): void {
  const log = byId('roomChatLog');
  const line = document.createElement('div');
  if (system) {
    line.className = 'chat-line system';
    line.textContent = text;
  } else {
    line.className = 'chat-line';
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = name;
    line.appendChild(who);
    line.appendChild(document.createTextNode(text));
  }
  log.appendChild(line);
  while (log.children.length > 100) log.removeChild(log.firstChild!);
  log.scrollTop = log.scrollHeight;
  if (state.screen === 'game') hud.addChat(name, text, system);
}

/* ------------------------------------------------------------------ *
 * game flow
 * ------------------------------------------------------------------ */

function startSolo(): void {
  const bots = ['네오', '루나', '제트', '코코', '버디'];
  const match = new LocalMatch({
    mode: byId<HTMLSelectElement>('newRoomMode').value as 'item' | 'normal',
    names: [state.name, ...bots],
    botFlags: [false, true, true, true, true],
    practice: false
  });
  state.solo = match;
  state.practice = null;
  state.selfId = match.selfId;
  state.mode = match.mode;
  state.players = match.views();
  state.finished = false;
  match.onEffect = (effect) => handleLocalEffect(effect);
  match.onFinished = (winnerId) => showResult(winnerId);
  enterGame();
  hud.setStatus(null);
}

function enterGame(): void {
  const already = state.screen === 'game';
  showScreen('game');
  hud.renderItems([]);
  hud.renderSelf(selfView());
  hud.renderPills(state.players, state.selfId, state.targetId);
  if (!already) hud.addChat('', '게임 시작!', true);
  audio.unlock();
  syncScene();
}

function syncScene(): void {
  if (!scene) return;
  scene.setViews(buildViews(), state.selfId);
}

function buildViews(): PlayerView[] {
  if (state.practice) {
    const practiceViews = state.practice.views();
    const self = practiceViews[0];
    const previousSelf = state.players.find((p) => p.id === state.selfId);
    if (previousSelf) {
      self.name = previousSelf.name;
      self.slot = previousSelf.slot;
    }
    const others = state.players.filter((p) => p.id !== state.selfId);
    return [self, ...others];
  }
  return state.players;
}

function selfView(): PlayerView | null {
  return buildViews().find((p) => p.id === state.selfId) ?? buildViews()[0] ?? null;
}

function handleLocalEffect(effect: {
  type: string;
  fromId?: string;
  toId?: string;
  playerId?: string;
  lines?: number;
  label?: string;
  amount?: number;
  code?: ItemCode;
  tspin?: boolean;
}): void {
  const nameOf = (id?: string) => state.players.find((p) => p.id === id)?.name ?? '?';
  if (effect.type === 'clear' && effect.playerId) {
    if (effect.playerId === state.selfId) {
      hud.banner(effect.label ?? `${effect.lines}줄`, effect.tspin ? 'good' : '');
      audio.clear(effect.lines ?? 1);
      const pos = scene?.boardCenter(state.selfId);
      if (pos) scene?.burst(pos.x, pos.y, 0xffd447, 12 + (effect.lines ?? 1) * 8);
    }
  } else if (effect.type === 'attack') {
    if (effect.toId === state.selfId) {
      audio.garbage();
      scene?.shake();
      hud.toast(`${nameOf(effect.fromId)}에게서 ${effect.amount}줄 공격받음!`, 'bad');
    } else if (effect.fromId === state.selfId) {
      audio.attack();
      hud.toast(`${nameOf(effect.toId)}에게 ${effect.amount}줄 공격!`, 'good');
    }
  } else if (effect.type === 'item') {
    const item = effect.code ? ITEMS[effect.code].name : '아이템';
    hud.toast(`${nameOf(effect.fromId)} → ${effect.toId ? nameOf(effect.toId) : '자신'} : ${item}`);
  } else if (effect.type === 'ko' && effect.playerId) {
    if (effect.playerId === state.selfId) beginPractice();
  }
}

/* ------------------------------------------------------------------ *
 * practice after KO
 * ------------------------------------------------------------------ */

function beginPractice(): void {
  if (state.practice) return;
  const match = new LocalMatch({
    mode: state.mode,
    names: ['연습'],
    botFlags: [false],
    practice: true
  });
  state.practice = match;
  match.onEffect = (effect) => {
    if (effect.type === 'clear') audio.clear(effect.lines ?? 1);
  };
  hud.setStatus('연습게임 · 탈락 후 자유 연습');
  hud.banner('연습게임', 'good');
  hud.addChat('', '탈락했습니다. 연습게임으로 계속 플레이할 수 있습니다.', true);
}

/* ------------------------------------------------------------------ *
 * network wiring
 * ------------------------------------------------------------------ */

async function connect(): Promise<void> {
  setConn('wait', '연결 중…');
  try {
    await net.connect(defaultServerUrl());
    setConn('on', '서버 연결됨');
    net.send({ t: 'hello', protocol: 1, name: state.name || '플레이어' });
  } catch {
    setConn('off', '서버 연결 실패');
    hud.toast('서버에 연결할 수 없습니다. 혼자 연습은 사용할 수 있습니다.', 'bad');
  }
}

net.on('welcome', (message) => {
  state.selfId = message.id;
  if (!state.name) {
    state.name = message.name;
    byId<HTMLInputElement>('playerName').value = state.name;
  }
  state.rooms = message.rooms;
  renderRoomList();
});

net.on('rooms', (message) => {
  state.rooms = message.rooms;
  if (state.screen === 'lobby') renderRoomList();
});

net.on('room', (message) => {
  if (!message.room) {
    if (state.screen === 'room') {
      state.room = null;
      showScreen('lobby');
    }
    return;
  }
  const previous = state.room;
  state.room = message.room;
  if (state.screen !== 'game' && state.screen !== 'room') {
    showScreen('room');
  }
  renderRoom(message.room);
  if (message.room.status === 'playing' && state.screen === 'room' && !state.solo) {
    // The host started: jump into the arena.
    enterGame();
  }
  if (previous && previous.status !== message.room.status) {
    addRoomChat('', message.room.status === 'playing' ? '게임이 시작되었습니다.' : '대기 중', true);
  }
});

net.on('start', () => {
  state.solo = null;
  state.practice = null;
  state.finished = false;
  state.targetId = null;
  if (state.room) renderRoom(state.room);
  enterGame();
});

net.on('snapshot', (message) => {
  if (state.screen !== 'game') return;
  state.players = message.players.map((player) => toView(player, message.players));
  if (!state.practice) syncScene();
  hud.renderSelf(selfView());
  hud.renderItems(selfView()?.slots ?? []);
  hud.renderPills(state.players, state.selfId, state.targetId);

  const me = state.players.find((p) => p.id === state.selfId);
  if (me && !me.alive && !state.practice && !state.finished) beginPractice();
});

net.on('effects', (message) => {
  if (state.screen !== 'game') return;
  for (const effect of message.events) {
    if (effect.t === 'clear') {
      if (effect.playerId === state.selfId) {
        hud.banner(effect.label, effect.tspin ? 'good' : '');
        audio.clear(effect.lines);
        const pos = scene?.boardCenter(state.selfId);
        if (pos) scene?.burst(pos.x, pos.y, 0xffd447, 10 + effect.lines * 8);
      } else if (effect.lines >= 4) {
        const pos = scene?.boardCenter(effect.playerId);
        if (pos) scene?.burst(pos.x, pos.y, 0x48d3ff, 16);
      }
    } else if (effect.t === 'attack') {
      const toMe = effect.toId === state.selfId;
      const fromMe = effect.fromId === state.selfId;
      if (toMe) {
        audio.garbage();
        scene?.shake();
        scene?.flash(state.selfId, 0xff5470);
      } else if (fromMe) {
        audio.attack();
        scene?.flash(effect.toId, 0xff5470);
      }
      const target = state.players.find((p) => p.id === effect.toId);
      const from = state.players.find((p) => p.id === effect.fromId);
      if (toMe) hud.toast(`${from?.name ?? '상대'}에게서 ${effect.amount}줄 공격받음`, 'bad');
      else if (fromMe) hud.toast(`${target?.name ?? '상대'}에게 ${effect.amount}줄 공격!`, 'good');
    } else if (effect.t === 'item') {
      audio.item();
      const from = state.players.find((p) => p.id === effect.fromId);
      const to = state.players.find((p) => p.id === effect.toId);
      hud.toast(`${from?.name ?? '?'} → ${to?.name ?? '자신'} : ${ITEMS[effect.code].name}`);
    } else if (effect.t === 'ko') {
      const player = state.players.find((p) => p.id === effect.playerId);
      hud.addChat('', `${player?.name ?? '플레이어'} 탈락!`, true);
      if (effect.playerId === state.selfId) beginPractice();
    }
  }
});

net.on('chat', (message) => {
  if (state.screen === 'game') hud.addChat(message.name, message.text);
  else addRoomChat(message.name, message.text);
  audio.chat();
});

net.on('finished', (message) => {
  state.finished = true;
  showResultTable(message.ranking, message.winnerIds);
});

net.on('error', (message) => {
  hud.toast(message.message, 'bad');
  const roomMsg = byId('roomMsg');
  roomMsg.textContent = message.message;
});

net.onClose(() => {
  setConn('off', '연결 끊김');
});

/* ------------------------------------------------------------------ *
 * snapshot -> view
 * ------------------------------------------------------------------ */

function toView(player: PlayerSnapshot, all: PlayerSnapshot[]): PlayerView {
  const slot = all.findIndex((p) => p.id === player.id) + 1;
  return {
    id: player.id,
    name: player.name,
    slot,
    team: player.team,
    board: player.engine.board,
    boardItems: player.engine.boardItems,
    active: player.engine.active,
    ghost: player.engine.ghost,
    pending: player.engine.pending,
    alive: player.engine.alive,
    practice: false,
    bot: player.bot,
    score: player.engine.score,
    lines: player.engine.lines,
    level: player.engine.level,
    combo: player.engine.combo,
    b2b: player.engine.b2b,
    hold: player.engine.hold,
    queue: player.engine.queue,
    slots: player.engine.slots,
    connected: player.connected
  };
}

/* ------------------------------------------------------------------ *
 * result screen
 * ------------------------------------------------------------------ */

function showResult(winnerId: string | null): void {
  const ranking = state.players
    .map((p) => ({ id: p.id, name: p.name, score: p.score, lines: p.lines }))
    .sort((a, b) => b.score - a.score);
  showResultTable(ranking, winnerId ? [winnerId] : []);
}

function showResultTable(
  ranking: Array<{ id: string; name: string; score: number; lines: number }>,
  winnerIds: string[]
): void {
  const overlay = byId('overlay-result');
  const wins = ranking.filter((r) => winnerIds.includes(r.id));
  byId('resultTitle').textContent = wins.some((w) => w.id === state.selfId) ? '🏆 승리!' : '게임 종료';
  byId('resultSub').textContent = wins.length
    ? `${wins.map((w) => w.name).join(', ')} 승리`
    : '모두 탈락했습니다';
  byId('resultList').innerHTML = ranking
    .map(
      (row, index) =>
        `<div class="result-row ${winnerIds.includes(row.id) ? 'win' : ''}">
          <span>${index + 1}. ${escapeHtml(row.name)}</span>
          <span>${row.score.toLocaleString()}점 · ${row.lines}줄</span>
        </div>`
    )
    .join('');
  overlay.classList.add('open');
  if (wins.some((w) => w.id === state.selfId)) audio.win();
}

/* ------------------------------------------------------------------ *
 * main loop
 * ------------------------------------------------------------------ */

function frame(timestamp: number): void {
  const dt = state.lastTs ? Math.min(64, timestamp - state.lastTs) : 16;
  state.lastTs = timestamp;

  input.enabled = state.screen === 'game' && document.activeElement !== gameChatInput;
  input.update(dt);

  if (state.solo) {
    state.solo.update(dt);
    state.players = state.solo.views();
    if (!state.practice && !state.finished && !state.solo.self.engine.alive) {
      beginPractice();
    }
  }
  if (state.practice) state.practice.update(dt);

  if (state.solo || state.practice) {
    state.viewTick += dt;
    if (state.viewTick > 33) {
      state.viewTick = 0;
      syncScene();
      hud.renderSelf(selfView());
      hud.renderItems(state.practice ? [] : selfView()?.slots ?? []);
      hud.renderPills(buildViews(), state.selfId, state.targetId);
    }
  }

  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ *
 * boot
 * ------------------------------------------------------------------ */

function boot(): void {
  const nameInput = byId<HTMLInputElement>('playerName');
  nameInput.value = state.name || `플레이어${Math.floor(Math.random() * 900 + 100)}`;
  state.name = nameInput.value;

  byId('newRoomName').addEventListener('focus', () => {
    const el = byId<HTMLInputElement>('newRoomName');
    if (!el.value) el.value = `${state.name}의 방`;
  });

  requestAnimationFrame(frame);
  void connect();
}

boot();

// keep the server informed about the current target (for garbage routing)
void (function watchTarget() {
  window.setInterval(() => {
    if (state.targetId && net.connected && state.screen === 'game') {
      net.send({ t: 'setTarget', targetId: state.targetId });
    }
  }, 3000);
})();
