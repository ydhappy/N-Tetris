import Phaser from 'phaser';
import './styles.css';
import {
  ITEMS,
  applyMatchResult,
  rankProgress,
  type EffectEvent,
  type GameMode,
  type ItemCode,
  type LocalMatchResult,
  type PlayerProfile,
  type PlayerSnapshot,
  type RankUpdate,
  type RoomInfo,
  type RoomState,
  type TeamMode
} from '@ntetris/core';
import { Net, defaultServerUrl } from './net';
import { ArenaScene } from './scene';
import { Hud } from './hud';
import { InputController } from './input';
import { LocalHub, LocalMatch } from './local';
import { audio } from './audio';
import { profileStore } from './profile';
import type { PlayerView } from './types';

/* ------------------------------------------------------------------ *
 * tiny dom helpers
 * ------------------------------------------------------------------ */

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

type ScreenName = 'lobby' | 'room' | 'game';

/* ------------------------------------------------------------------ *
 * app state
 * ------------------------------------------------------------------ */

const hub = new LocalHub();

const state = {
  screen: 'lobby' as ScreenName,
  selfId: '',
  room: null as RoomState | null,
  rooms: [] as RoomInfo[],
  players: [] as PlayerView[],
  targetId: null as string | null,
  mode: profileStore.value.preference.mode as GameMode,
  /** Full local match (lobby → room → arena) or null while online. */
  solo: null as LocalMatch | null,
  /** Solo practice board used after being knocked out of a server match. */
  practice: null as LocalMatch | null,
  local: false,
  finished: false,
  rankApplied: false,
  lastTs: 0,
  viewTick: 0
};

const net = new Net();
const hud = new Hud();

/* ------------------------------------------------------------------ *
 * profile / rank / settings
 * ------------------------------------------------------------------ */

function renderProfile(): void {
  const profile = profileStore.value;
  const progress = rankProgress(profile.rank.rp);
  const { wins, losses, games, lines, rp } = profile.rank;

  byId('rankBadge').textContent = progress.name;
  byId('rankName').textContent = progress.name;
  byId('rankRp').textContent = `${rp} RP`;
  byId('rankChipName').textContent = progress.name;
  byId('rankChipRp').textContent = `${rp} RP`;
  byId('rankGames').textContent = `${games}전 ${wins}승 ${losses}패`;
  byId('rankRecord').textContent = `${wins}승 ${losses}패 · ${lines}줄`;
  byId('rankBar').style.width = `${Math.round(progress.ratio * 100)}%`;
  byId('rankNext').textContent =
    progress.nextName && progress.ceiling !== null
      ? `다음 ${progress.nextName}까지 ${progress.ceiling - rp} RP`
      : '최고 직급 달성 · 회장';

  byId('saveNote').textContent = profileStore.canPersist
    ? '닉네임 · 직급/RP · 전적 · 설정은 이 브라우저에 자동 저장됩니다.'
    : '브라우저 저장소를 사용할 수 없어 이번 세션에만 유지됩니다.';

  renderStorageStatus();
}

/** 🔒 badge for the sealed profile slot (AES-GCM only claims "encrypted"). */
function renderStorageStatus(): void {
  const badge = byId('secureNote');
  const protection = profileStore.protection;
  badge.hidden = !profileStore.canPersist;
  badge.dataset.protection = protection ?? 'none';

  if (protection === 'aes-gcm') {
    byId('secureIcon').textContent = '🔒';
    byId('secureText').textContent = '프로필 암호화 저장';
    byId('secureDetail').textContent = 'AES-256-GCM · Web Crypto';
  } else if (protection === 'obfuscated') {
    byId('secureIcon').textContent = '🛡️';
    byId('secureText').textContent = '프로필 보호 저장';
    byId('secureDetail').textContent = '이 브라우저는 Web Crypto를 지원하지 않습니다';
  } else {
    byId('secureIcon').textContent = '💾';
    byId('secureText').textContent = '프로필 저장 준비 중';
    byId('secureDetail').textContent = '';
  }

  // A tampered or unreadable slot was replaced by defaults — say so quietly.
  byId('storageWarn').hidden = !profileStore.recovered;
}

function syncSettingsUI(): void {
  const settings = profileStore.value.settings;
  const preference = profileStore.value.preference;

  byId<HTMLInputElement>('setDas').value = String(settings.das);
  byId<HTMLInputElement>('setArr').value = String(settings.arr);
  byId<HTMLInputElement>('setSoft').value = String(settings.softDrop);
  byId<HTMLInputElement>('setVolume').value = String(Math.round(settings.volume * 100));
  byId<HTMLInputElement>('setMute').checked = settings.muted;
  byId('dasVal').textContent = String(settings.das);
  byId('arrVal').textContent = String(settings.arr);
  byId('softVal').textContent = String(settings.softDrop);
  byId('volVal').textContent = String(Math.round(settings.volume * 100));

  byId<HTMLSelectElement>('prefMode').value = preference.mode;
  byId<HTMLSelectElement>('prefTeam').value = preference.teamMode;

  input.setSettings({ das: settings.das, arr: settings.arr, softDrop: settings.softDrop });
  audio.setMuted(settings.muted);
  audio.setVolume(settings.volume);
}

function applySettings(): void {
  syncSettingsUI();
  byId<HTMLSelectElement>('newRoomMode').value = profileStore.value.preference.mode;
  byId<HTMLSelectElement>('newRoomTeam').value = profileStore.value.preference.teamMode;
}

function bindSettings(): void {
  const bindRange = (id: string, apply: (value: number) => void) => {
    const el = byId<HTMLInputElement>(id);
    el.addEventListener('input', () => {
      const value = Number(el.value);
      if (!Number.isFinite(value)) return;
      apply(value);
      syncSettingsUI();
    });
  };

  bindRange('setDas', (value) =>
    profileStore.update((p) => {
      p.settings.das = value;
    })
  );
  bindRange('setArr', (value) =>
    profileStore.update((p) => {
      p.settings.arr = value;
    })
  );
  bindRange('setSoft', (value) =>
    profileStore.update((p) => {
      p.settings.softDrop = value;
    })
  );
  bindRange('setVolume', (value) =>
    profileStore.update((p) => {
      p.settings.volume = value / 100;
    })
  );

  byId<HTMLInputElement>('setMute').addEventListener('change', (event) => {
    const muted = (event.target as HTMLInputElement).checked;
    profileStore.update((p) => {
      p.settings.muted = muted;
    });
    syncSettingsUI();
  });

  const bindPref = (id: string, apply: (p: PlayerProfile) => void) => {
    byId<HTMLSelectElement>(id).addEventListener('change', () => {
      profileStore.update(apply);
      syncSettingsUI();
      byId<HTMLSelectElement>('newRoomMode').value = profileStore.value.preference.mode;
      byId<HTMLSelectElement>('newRoomTeam').value = profileStore.value.preference.teamMode;
    });
  };
  bindPref('prefMode', (p) => {
    p.preference.mode = byId<HTMLSelectElement>('prefMode').value as GameMode;
  });
  bindPref('prefTeam', (p) => {
    p.preference.teamMode = byId<HTMLSelectElement>('prefTeam').value as TeamMode;
  });

  byId<HTMLInputElement>('playerName').addEventListener('input', () => {
    const value = byId<HTMLInputElement>('playerName').value;
    profileStore.update((p) => {
      p.nickname = value;
    });
  });
}

function saveName(): string {
  const input = byId<HTMLInputElement>('playerName');
  const value = input.value.trim() || profileStore.value.nickname || '플레이어';
  input.value = value;
  profileStore.update((p) => {
    p.nickname = value;
  });
  return value;
}

function selfRankName(): string {
  return rankProgress(profileStore.value.rank.rp).name;
}

/** Rank label for a player: your real rank, seeded ranks for local bots. */
function rankLabelFor(id: string): string | null {
  if (id === state.selfId) return selfRankName();
  if (state.solo) {
    const player = state.solo.room.players.find((p) => p.id === id);
    if (player?.bot) return state.solo.rankFor(id);
  }
  return null;
}

function applyRankOnce(outcome: { won: boolean; lines: number; placement: number; players: number }): RankUpdate | null {
  if (state.rankApplied) return null;
  state.rankApplied = true;
  const update = applyMatchResult(profileStore.value.rank, outcome);
  profileStore.update((p) => {
    p.rank = update.state;
    p.preference.mode = state.mode;
  });
  renderProfile();
  return update;
}

function renderRankResult(update: RankUpdate | null, selfLines: number, placement: number, players: number): void {
  const box = byId('resultRank');
  const rank = selfRankName();
  const rp = profileStore.value.rank.rp;
  if (!update) {
    box.innerHTML = `<div class="rank-delta"><b>${rank}</b><span>${rp} RP</span></div>`;
    return;
  }
  const sign = update.delta >= 0 ? '+' : '';
  const badge = update.promoted ? '승급!' : update.demoted ? '강등' : '';
  box.innerHTML = `
    <div class="rank-delta ${update.promoted ? 'up' : update.demoted ? 'down' : ''}">
      <div class="rank-delta-head">
        <b>${badge ? `${badge} ` : ''}${update.after}</b>
        <span class="rp-change">${sign}${update.delta} RP</span>
      </div>
      <div class="rank-delta-sub">
        ${update.promoted || update.demoted ? `${update.before} → ${update.after} · ` : ''}${rp} RP · ${placement}/${players}위 · ${selfLines}줄
      </div>
    </div>`;
}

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
 * phaser lifecycle
 * ------------------------------------------------------------------ */

let game: Phaser.Game | null = null;
let scene: ArenaScene | null = null;
let attaching = false;

function ensurePhaser(): void {
  if (game) {
    if (!scene && !attaching) attachScene();
    return;
  }
  const created = new Phaser.Game({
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
  game = created;
  attachScene();
}

function attachScene(): void {
  if (attaching) return;
  attaching = true;
  let attempts = 0;
  const attach = () => {
    if (!game) {
      attaching = false;
      return;
    }
    let candidate: ArenaScene | undefined;
    try {
      candidate = game.scene.getScene('arena') as ArenaScene | undefined;
    } catch {
      attaching = false;
      return;
    }
    if (candidate && candidate.scene.isActive()) {
      scene = candidate;
      attaching = false;
      scene.onSelectTarget = (id) => {
        const player = viewList().find((p) => p.id === id);
        if (player) useItemOnSlot(player.slot);
      };
      scene.setViews(buildViews(), state.selfId);
      return;
    }
    if (attempts++ < 240) requestAnimationFrame(attach);
    else attaching = false;
  };
  attach();
}

function teardownArena(): void {
  attaching = false;
  if (scene) {
    scene.dispose();
    scene = null;
  }
  if (game) {
    game.destroy(true);
    game = null;
  }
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

function syncScene(): void {
  if (!scene) {
    ensurePhaser();
    return;
  }
  scene.setViews(buildViews(), state.selfId);
}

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
  input.reset();
  gameChatInput.focus();
  input.enabled = false;
  byId('focusHint').innerHTML = '채팅 입력 중 · <kbd>Esc</kbd> 게임으로';
}

function closeChat(): void {
  chatOpen = false;
  gameChatInput.blur();
  chatDock.hidden = true;
  input.reset();
  input.enabled = true;
  byId('focusHint').innerHTML = '게임 조작 중 · <kbd>Esc</kbd> 채팅';
}

function toggleChat(): void {
  if (state.screen !== 'game') return;
  if (chatOpen) closeChat();
  else openChat();
}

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

function viewList(): PlayerView[] {
  if (state.solo) return buildViews();
  if (state.practice) return buildViews();
  return state.players;
}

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

function selfView(): PlayerView | null {
  const views = buildViews();
  return views.find((p) => p.id === state.selfId) ?? views[0] ?? null;
}

function selfTeam(): number {
  return selfView()?.team ?? -1;
}

function isEnemyView(player: PlayerView): boolean {
  if (player.id === state.selfId) return false;
  if (state.room && state.room.teamMode !== 'solo') return player.team !== selfTeam();
  return true;
}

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
  const views = buildViews();
  const target =
    views.find((p) => p.id === state.targetId && p.alive && isEnemyView(p)) ??
    views.find((p) => p.alive && isEnemyView(p));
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

function setLocalMode(local: boolean): void {
  state.local = local;
  byId('offlineNotice').hidden = !local;
  if (local) {
    setConn('off', '오프라인 모드');
    state.rooms = hub.list();
    renderRoomList();
  } else {
    state.rooms = [];
    renderRoomList();
  }
}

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
      const joinable = room.status === 'waiting' && (state.local || room.playerCount < room.maxPlayers);
      return `<div class="room-item">
        <div>
          <div class="title">${escapeHtml(room.name)}</div>
          <div class="meta">${modeChip}${teamChip}${statusChip}<span class="chip">${room.playerCount}/${room.maxPlayers}명</span>${state.local ? '<span class="chip ai">AI</span>' : ''}</div>
        </div>
        <button class="mini-btn" data-room="${escapeHtml(room.id)}" ${joinable ? '' : 'disabled'}>${joinable ? '입장' : '만석'}</button>
      </div>`;
    })
    .join('');
}

byId('roomList').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-room]');
  if (!button) return;
  if (state.local) {
    const match = hub.join(button.dataset.room!);
    if (match) enterLocalRoom(match);
    return;
  }
  saveName();
  net.send({ t: 'hello', protocol: 1, name: profileStore.value.nickname });
  net.send({ t: 'joinRoom', roomId: button.dataset.room!, name: profileStore.value.nickname });
});

function createLocalRoom(): void {
  const name = saveName();
  const mode = byId<HTMLSelectElement>('newRoomMode').value as GameMode;
  const teamMode = byId<HTMLSelectElement>('newRoomTeam').value as TeamMode;
  const title = byId<HTMLInputElement>('newRoomName').value.trim() || `${name}의 방`;
  const match = hub.create(title, mode, teamMode);
  enterLocalRoom(match);
}

byId('createRoomBtn').addEventListener('click', () => {
  const name = saveName();
  if (state.local || !net.connected) {
    if (!state.local) setLocalMode(true);
    createLocalRoom();
    return;
  }
  net.send({ t: 'hello', protocol: 1, name });
  net.send({
    t: 'createRoom',
    name: byId<HTMLInputElement>('newRoomName').value.trim() || `${name}의 방`,
    mode: byId<HTMLSelectElement>('newRoomMode').value as 'item' | 'normal',
    teamMode: byId<HTMLSelectElement>('newRoomTeam').value as 'solo' | 'team2' | 'team3',
    maxPlayers: 6
  });
});

byId('refreshBtn').addEventListener('click', () => {
  if (state.local) {
    state.rooms = hub.list();
    renderRoomList();
  } else {
    net.send({ t: 'listRooms' });
  }
});

byId('soloBtn').addEventListener('click', () => {
  const name = saveName();
  audio.unlock();
  const mode = byId<HTMLSelectElement>('newRoomMode').value as GameMode;
  const match = hub.create('혼자 연습', mode, 'solo');
  match.renameSelf(name);
  match.onEffect = handleLocalEffect;
  match.onFinished = (result) => finishLocalMatch(result);
  match.start();
  state.solo = match;
  state.selfId = match.selfId;
  state.mode = mode;
  state.rankApplied = false;
  state.finished = false;
  state.players = match.views();
  state.room = match.roomState();
  enterGame();
});

byId('offlineBtn').addEventListener('click', () => {
  audio.unlock();
  if (!state.local) setLocalMode(true);
  createLocalRoom();
});

byId('reconnectBtn').addEventListener('click', () => void connect());

/* ------------------------------------------------------------------ *
 * local room
 * ------------------------------------------------------------------ */

function enterLocalRoom(match: LocalMatch): void {
  match.onEffect = handleLocalEffect;
  match.onFinished = (result) => finishLocalMatch(result);
  state.solo = match;
  state.practice = null;
  state.selfId = match.selfId;
  state.mode = match.mode;
  state.room = match.roomState();
  state.players = [];
  state.finished = false;
  state.rankApplied = false;
  byId('roomMsg').textContent = '';
  renderRoom(state.room);
  showScreen('room');
}

function startLocalMatch(): void {
  const match = state.solo;
  if (!match || match.status !== 'waiting') return;
  saveName();
  match.renameSelf(profileStore.value.nickname || '플레이어');
  match.start();
  state.room = match.roomState();
  state.players = match.views();
  state.finished = false;
  state.rankApplied = false;
  enterGame();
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

  const local = !!state.solo;
  byId('roomRankLine').innerHTML = `내 직급 <b>${escapeHtml(selfRankName())}</b> · ${profileStore.value.rank.rp} RP`;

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
      const rank = rankLabelFor(player.id);
      if (rank) tags.push(`<span class="tag rank">${escapeHtml(rank)}</span>`);
      const me = player.id === state.selfId;
      return `<div class="slot-card filled ${me ? 'me' : ''}"><span class="slot-no">${slot}</span><span class="slot-name">${escapeHtml(player.name)}${me ? ' (나)' : ''}</span><span class="slot-tags">${tags.join('')}</span></div>`;
    })
    .join('');

  const me = room.players.find((p) => p.id === state.selfId);
  const isHost = room.hostId === state.selfId;
  const readyBtn = byId<HTMLButtonElement>('readyBtn');
  readyBtn.hidden = local;
  readyBtn.textContent = me?.ready ? '준비 취소' : '준비';
  readyBtn.disabled = room.status !== 'waiting';
  const startBtn = byId<HTMLButtonElement>('startBtn');
  startBtn.disabled = local ? room.status !== 'waiting' : !isHost || room.status !== 'waiting';
  startBtn.textContent = local ? '시작 (AI 채우기)' : isHost ? '시작' : '방장만 시작';
}

byId('readyBtn').addEventListener('click', () => {
  const me = state.room?.players.find((p) => p.id === state.selfId);
  net.send({ t: 'ready', ready: !me?.ready });
});

byId('startBtn').addEventListener('click', () => {
  if (state.solo) {
    startLocalMatch();
    return;
  }
  net.send({ t: 'start' });
});

byId('roomExitBtn').addEventListener('click', () => {
  const match = state.solo;
  if (match && match.status === 'waiting') hub.remove(match.id);
  state.solo = null;
  state.room = null;
  state.players = [];
  if (net.connected) {
    net.send({ t: 'leaveRoom' });
    net.send({ t: 'listRooms' });
  }
  if (state.local) {
    state.rooms = hub.list();
    renderRoomList();
  }
  showScreen('lobby');
});

byId('gameExitBtn').addEventListener('click', () => leaveGame());
byId('resultLobbyBtn').addEventListener('click', () => {
  byId('overlay-result').classList.remove('open');
  leaveGame();
});

function leaveGame(): void {
  input.reset();
  state.practice = null;
  if (state.solo) hub.remove(state.solo.id);
  state.solo = null;
  state.players = [];
  state.finished = false;
  state.rankApplied = false;
  state.targetId = null;
  byId('overlay-result').classList.remove('open');
  teardownArena();
  if (net.connected) net.send({ t: 'leaveRoom' });
  state.room = null;
  showScreen('lobby');
  if (state.local) {
    state.rooms = hub.list();
    renderRoomList();
  } else {
    net.send({ t: 'listRooms' });
  }
  profileStore.flush();
}

const roomChatForm = byId<HTMLFormElement>('roomChatForm');
roomChatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const inputEl = byId<HTMLInputElement>('roomChatInput');
  const text = inputEl.value.trim();
  if (!text) return;
  if (state.solo && state.room?.mode) {
    addRoomChat(profileStore.value.nickname || '나', text);
  } else {
    net.send({ t: 'chat', text });
  }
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

function enterGame(): void {
  const already = state.screen === 'game';
  showScreen('game');
  hud.renderItems([]);
  state.players = state.solo ? state.solo.views() : state.players;
  hud.renderSelf(selfView());
  hud.renderPills(buildViews(), state.selfId, state.targetId);
  if (!already) hud.addChat('', '게임 시작!', true);
  audio.unlock();
  syncScene();
}

function buildViews(): PlayerView[] {
  if (state.solo) return state.players;
  if (state.practice && state.players.length > 0) {
    const practiceView = state.practice.views()[0];
    if (!practiceView) return state.players;
    return state.players.map((player) =>
      player.id === state.selfId
        ? {
            ...practiceView,
            id: player.id,
            name: player.name,
            slot: player.slot,
            team: player.team,
            rank: player.rank,
            rp: player.rp
          }
        : player
    );
  }
  return state.players;
}

function handleLocalEffect(effect: EffectEvent): void {
  const nameOf = (id?: string) => buildViews().find((p) => p.id === id)?.name ?? '상대';
  if (effect.t === 'clear') {
    if (effect.playerId === state.selfId) {
      hud.banner(effect.label ?? `${effect.lines}줄`, effect.tspin ? 'good' : '');
      audio.clear(effect.lines);
      const pos = scene?.boardCenter(state.selfId);
      if (pos) scene?.burst(pos.x, pos.y, 0xffd447, 12 + effect.lines * 8);
    } else if (effect.lines >= 4) {
      const pos = scene?.boardCenter(effect.playerId);
      if (pos) scene?.burst(pos.x, pos.y, 0x48d3ff, 16);
    }
    return;
  }
  if (effect.t === 'attack') {
    if (effect.toId === state.selfId) {
      audio.garbage();
      scene?.shake();
      scene?.flash(state.selfId, 0xff5470);
      hud.toast(`${nameOf(effect.fromId)}에게서 ${effect.amount}줄 공격받음!`, 'bad');
    } else if (effect.fromId === state.selfId) {
      audio.attack();
      scene?.flash(effect.toId, 0xff5470);
      hud.toast(`${nameOf(effect.toId)}에게 ${effect.amount}줄 공격!`, 'good');
    }
    return;
  }
  if (effect.t === 'garbage') {
    if (effect.playerId === state.selfId) {
      audio.garbage();
      scene?.shake();
    }
    return;
  }
  if (effect.t === 'item') {
    const item = ITEMS[effect.code as ItemCode]?.name ?? '아이템';
    audio.item();
    hud.toast(`${nameOf(effect.fromId)} → ${effect.toId ? nameOf(effect.toId) : '자신'} : ${item}`);
    return;
  }
  if (effect.t === 'ko' && effect.playerId === state.selfId) {
    beginPractice();
  }
}

function beginPractice(): void {
  if (state.solo) {
    if (state.solo.inPractice) return;
    if (state.solo.beginPractice()) showPracticeNotice();
    return;
  }
  if (state.practice) return;
  const practice = new LocalMatch({
    name: '연습',
    mode: 'normal',
    teamMode: 'solo',
    players: [{ name: selfView()?.name ?? '나' }]
  });
  practice.onEffect = (effect) => {
    if (effect.t === 'clear' && effect.playerId === practice.selfId) {
      audio.clear(effect.lines);
      const pos = scene?.boardCenter(state.selfId);
      if (pos) scene?.burst(pos.x, pos.y, 0xffd447, 12 + effect.lines * 8);
    }
  };
  practice.start();
  state.practice = practice;
  showPracticeNotice();
}

function showPracticeNotice(): void {
  hud.setStatus('연습게임 · 탈락 후 자유 연습');
  hud.banner('연습게임', 'good');
  hud.addChat('', '탈락했습니다. 연습게임으로 계속 플레이할 수 있습니다. 아이템은 적용되지 않습니다.', true);
}

/* ------------------------------------------------------------------ *
 * network wiring
 * ------------------------------------------------------------------ */

async function connect(): Promise<void> {
  setConn('wait', '연결 확인 중…');
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('timeout')), 1800);
      net
        .connect(defaultServerUrl())
        .then(() => {
          window.clearTimeout(timer);
          resolve();
        })
        .catch((error) => {
          window.clearTimeout(timer);
          reject(error);
        });
    });
    if (!net.connected) throw new Error('closed');
    setConn('on', '서버 연결됨');
    setLocalMode(false);
    net.send({ t: 'hello', protocol: 1, name: profileStore.value.nickname || '플레이어' });
  } catch {
    net.disconnect();
    setLocalMode(true);
  }
}

net.on('welcome', (message) => {
  state.selfId = message.id;
  const name = profileStore.value.nickname;
  if (!name) {
    profileStore.update((p) => {
      p.nickname = message.name;
    });
    byId<HTMLInputElement>('playerName').value = message.name;
  }
  state.rooms = message.rooms;
  if (state.screen === 'lobby') renderRoomList();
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
  state.rankApplied = false;
  state.targetId = null;
  if (state.room) renderRoom(state.room);
  enterGame();
});

net.on('snapshot', (message) => {
  if (state.screen !== 'game') return;
  state.players = message.players.map((player) => toView(player, message.players));
  syncScene();
  hud.renderSelf(selfView());
  hud.renderItems(selfView()?.slots ?? []);
  hud.renderPills(buildViews(), state.selfId, state.targetId);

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
  const selfRow = message.ranking.find((row) => row.id === state.selfId);
  const placement = Math.max(1, message.ranking.findIndex((row) => row.id === state.selfId) + 1);
  const update = applyRankOnce({
    won: message.winnerIds.includes(state.selfId),
    lines: selfRow?.lines ?? 0,
    placement,
    players: message.ranking.length
  });
  showResultTable(message.ranking, message.winnerIds);
  renderRankResult(update, selfRow?.lines ?? 0, placement, message.ranking.length);
});

net.on('error', (message) => {
  hud.toast(message.message, 'bad');
  byId('roomMsg').textContent = message.message;
});

net.onClose(() => {
  if (state.screen === 'game') {
    hud.toast('서버 연결이 끊겼습니다. 로비로 나가면 오프라인 대전을 계속할 수 있습니다.', 'bad');
    setConn('off', '연결 끊김');
    return;
  }
  setLocalMode(true);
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
    connected: player.connected,
    rank: player.id === state.selfId ? selfRankName() : undefined,
    rp: player.id === state.selfId ? profileStore.value.rank.rp : null
  };
}

/* ------------------------------------------------------------------ *
 * result screen
 * ------------------------------------------------------------------ */

function finishLocalMatch(result: LocalMatchResult): void {
  const match = state.solo;
  if (!match) return;
  state.finished = true;
  state.players = match.views();

  const selfSlot = match.room.self?.slot ?? 1;
  const selfRow = result.ranking.find((row) => row.id === match.selfId);
  const placement = Math.max(1, result.ranking.findIndex((row) => row.id === match.selfId) + 1);
  const winnerIds = result.winnerSlots
    .map((slot) => match.room.players.find((p) => p.slot === slot)?.id)
    .filter((id): id is string => !!id);
  const update = applyRankOnce({
    won: result.winnerSlots.includes(selfSlot),
    lines: selfRow?.lines ?? 0,
    placement,
    players: result.ranking.length
  });

  showResultTable(
    result.ranking.map((row) => ({ id: row.id, name: row.name, score: row.score, lines: row.lines })),
    winnerIds
  );
  renderRankResult(update, selfRow?.lines ?? 0, placement, result.ranking.length);
  if (result.winnerSlots.includes(selfSlot)) audio.win();
}

function showResultTable(
  ranking: Array<{ id: string; name: string; score: number; lines: number }>,
  winnerIds: string[]
): void {
  const overlay = byId('overlay-result');
  const wins = ranking.filter((r) => winnerIds.includes(r.id));
  const selfWon = winnerIds.includes(state.selfId);
  byId('resultTitle').textContent = selfWon ? '🏆 승리!' : '게임 종료';
  byId('resultSub').textContent = wins.length
    ? `${wins.map((w) => w.name).join(', ')} 승리`
    : '모두 탈락했습니다';
  byId('resultList').innerHTML = ranking
    .map((row, index) => {
      const rank = rankLabelFor(row.id);
      return `<div class="result-row ${winnerIds.includes(row.id) ? 'win' : ''}">
          <span>${index + 1}. ${escapeHtml(row.name)}${rank ? ` <span class="tag rank">${escapeHtml(rank)}</span>` : ''}</span>
          <span>${row.score.toLocaleString()}점 · ${row.lines}줄</span>
        </div>`;
    })
    .join('');
  overlay.classList.add('open');
  input.reset();
}

/* ------------------------------------------------------------------ *
 * main loop
 * ------------------------------------------------------------------ */

function frame(timestamp: number): void {
  const dt = state.lastTs ? Math.min(64, timestamp - state.lastTs) : 16;
  state.lastTs = timestamp;

  input.enabled = state.screen === 'game' && !state.finished && !chatOpen;
  input.update(dt);

  if (state.solo && state.solo.status === 'playing' && !state.finished) {
    state.solo.update(dt);
    state.players = state.solo.views();
    if (!state.finished && !state.solo.selfAlive && !state.solo.inPractice) beginPractice();
  } else if (state.practice) {
    state.practice.update(dt);
  }

  if (state.screen === 'game' && (state.solo || state.practice)) {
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

async function boot(): Promise<void> {
  // Wait for the sealed profile to be read (and any plaintext one migrated)
  // before touching the UI or writing anything back.
  await profileStore.ready;
  state.mode = profileStore.value.preference.mode as GameMode;
  profileStore.subscribe(() => renderProfile());

  const nameInput = byId<HTMLInputElement>('playerName');
  nameInput.value = profileStore.value.nickname || `플레이어${Math.floor(Math.random() * 900 + 100)}`;
  profileStore.update((p) => {
    p.nickname = nameInput.value;
  });

  bindSettings();
  applySettings();
  renderProfile();

  requestAnimationFrame(frame);

  const forceLocal = new URLSearchParams(location.search).get('local');
  const host = location.hostname;
  const staticHost =
    host.endsWith('github.io') ||
    host.endsWith('githack.com') ||
    host.endsWith('statically.io') ||
    host.endsWith('netlify.app') ||
    host.endsWith('vercel.app') ||
    location.protocol === 'file:';
  if (forceLocal !== null || staticHost) {
    setLocalMode(true);
  } else {
    void connect();
  }
}

void boot();

// keep the server informed about the current target (for garbage routing)
void (function watchTarget() {
  window.setInterval(() => {
    if (state.targetId && net.connected && state.screen === 'game' && !state.solo) {
      net.send({ t: 'setTarget', targetId: state.targetId });
    }
  }, 3000);
})();
