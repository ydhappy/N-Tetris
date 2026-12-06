import Phaser from 'phaser';
import './styles.css';
import {
  DEFAULT_INPUT,
  ITEMS,
  RANKS,
  AI_LEVEL_LABELS,
  AI_NAME_ERROR,
  CHANNEL_LABELS,
  DEFAULT_AVATAR_ID,
  applyMatchResult,
  generateNickname,
  isAiLevel,
  isAiNickname,
  isAvatarId,
  isChannelKind,
  rankProgress,
  validateNickname,
  type AiLevel,
  type AvatarId,
  type ChannelKind,
  type EffectEvent,
  type GameMode,
  type ItemCode,
  type LocalMatchResult,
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
import { mountHelp } from './help';
import { rankBadgeSvg } from './icons';
import { avatarBadge, avatarLabel, avatarPickerHtml, avatarSvg } from './avatars';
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
  /** Lobby channel filter (전체 + 초보/등급/자유채널). */
  channel: 'all' as 'all' | ChannelKind,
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
const help = mountHelp();

/* ------------------------------------------------------------------ *
 * top-bar menu · settings popup
 * ------------------------------------------------------------------ */

let settingsOpen = false;
let menuOpen = false;

function setMenu(open: boolean): void {
  menuOpen = open;
  byId('menuDropdown').hidden = !open;
  byId('menuBtn').classList.toggle('is-open', open);
  byId('gameMenuBtn').classList.toggle('is-open', open);
  byId('menuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  byId('gameMenuBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
}

function openSettings(): void {
  syncSettingsUI();
  byId('overlay-settings').classList.add('open');
  settingsOpen = true;
}

function closeSettings(): void {
  byId('overlay-settings').classList.remove('open');
  settingsOpen = false;
}

byId('menuBtn').addEventListener('click', (event) => {
  event.stopPropagation();
  audio.unlock();
  setMenu(!menuOpen);
});
byId('gameMenuBtn').addEventListener('click', (event) => {
  event.stopPropagation();
  setMenu(!menuOpen);
});
byId('menuDropdown').addEventListener('click', (event) => {
  const item = (event.target as HTMLElement).closest<HTMLElement>('[data-menu]');
  if (!item) return;
  setMenu(false);
  if (item.dataset.menu === 'help') help.open();
  else if (item.dataset.menu === 'settings') openSettings();
});
byId('settingsCloseBtn').addEventListener('click', () => closeSettings());
byId('overlay-settings').addEventListener('pointerdown', (event) => {
  if (event.target === byId('overlay-settings')) closeSettings();
});
document.addEventListener('pointerdown', (event) => {
  if (!menuOpen) return;
  const target = event.target as Element;
  if (target.closest('#menuDropdown') || target.closest('#menuBtn') || target.closest('#gameMenuBtn')) return;
  setMenu(false);
});

/* ------------------------------------------------------------------ *
 * profile / rank / settings
 * ------------------------------------------------------------------ */

function renderProfile(): void {
  const profile = profileStore.value;
  const progress = rankProgress(profile.rank.rp);
  const { wins, losses, games, lines, rp } = profile.rank;

  byId('rankBadgeIcon').innerHTML = rankBadgeSvg(progress.index, 'lobby-rank');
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
    ? '닉네임 · 캐릭터 · 직급/RP · 전적 · 설정은 이 브라우저에 자동 저장됩니다.'
    : '브라우저 저장소를 사용할 수 없어 이번 세션에만 유지됩니다.';

  renderAvatarPickers();
  renderStorageStatus();
}

/* ------------------------------------------------------------------ *
 * mini-character picker (lobby · first visit · settings)
 * ------------------------------------------------------------------ */

/** Avatar chosen in the nickname gate before the profile is written. */
let pendingAvatar: AvatarId = DEFAULT_AVATAR_ID;

function currentAvatar(): AvatarId {
  const value = profileStore.value.avatarId;
  return isAvatarId(value) ? value : DEFAULT_AVATAR_ID;
}

function renderAvatarPickers(): void {
  const avatar = currentAvatar();
  byId('lobbyAvatar').innerHTML = avatarSvg(avatar, 'lobby-avatar-face');
  byId('lobbyAvatarName').textContent = avatarLabel(avatar);

  const nickGrid = document.getElementById('nickAvatarGrid');
  if (nickGrid) {
    nickGrid.innerHTML = avatarPickerHtml({
      selected: pendingAvatar,
      dataAttr: 'nickavatar',
      className: 'nick-avatar-card'
    });
  }

  const settingsGrid = document.getElementById('settingsAvatarGrid');
  if (settingsGrid) {
    settingsGrid.innerHTML = avatarPickerHtml({ selected: avatar, dataAttr: 'setavatar' });
  }
}

/** Applies a chosen mini-character everywhere (profile + live room). */
function chooseAvatar(avatarId: AvatarId): void {
  if (!isAvatarId(avatarId)) return;
  profileStore.update((p) => {
    p.avatarId = avatarId;
  });
  state.solo?.setAvatar(avatarId);
  if (state.room && state.solo) {
    state.room = state.solo.roomState();
    renderRoom(state.room);
  }
  renderAvatarPickers();
  void profileStore.saveNow();
  audio.itemGain();
}

function bindAvatarPickers(): void {
  byId('nickAvatarGrid').addEventListener('click', (event) => {
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-nickavatar]');
    if (!card) return;
    const value = card.dataset.nickavatar ?? '';
    if (!isAvatarId(value)) return;
    pendingAvatar = value;
    audio.item();
    renderAvatarPickers();
  });

  byId('settingsAvatarGrid').addEventListener('click', (event) => {
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-setavatar]');
    if (!card) return;
    const value = card.dataset.setavatar ?? '';
    if (isAvatarId(value)) chooseAvatar(value);
  });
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

  byId<HTMLInputElement>('setBgm').checked = settings.bgm;
  byId<HTMLInputElement>('setSfx').checked = settings.sfx;
  byId<HTMLInputElement>('setBgmVol').value = String(Math.round(settings.bgmVolume * 100));
  byId<HTMLInputElement>('setSfxVol').value = String(Math.round(settings.sfxVolume * 100));
  byId('bgmVal').textContent = String(Math.round(settings.bgmVolume * 100));
  byId('sfxVal').textContent = String(Math.round(settings.sfxVolume * 100));

  audio.configure(settings);
  renderSettingsSecure();
}

/** 🔒 badge at the bottom of the Settings popup. */
function renderSettingsSecure(): void {
  const badge = byId('settingsSecure');
  const protection = profileStore.protection;
  badge.dataset.protection = protection ?? 'none';
  if (protection === 'aes-gcm') {
    byId('settingsSecureIcon').textContent = '🔒';
    byId('settingsSecureText').textContent = '설정 · 프로필 암호화 저장 (AES-256-GCM) · Web Crypto';
  } else if (protection === 'obfuscated') {
    byId('settingsSecureIcon').textContent = '🛡️';
    byId('settingsSecureText').textContent = '설정 · 프로필 보호 저장 (Web Crypto 미지원 환경)';
  } else {
    byId('settingsSecureIcon').textContent = '💾';
    byId('settingsSecureText').textContent = '설정 저장 준비 중';
  }
}

function applySettings(): void {
  syncSettingsUI();
  // Movement feel is a fixed classic constant now; the UI no longer exposes
  // DAS / ARR / soft-drop tuning.
  input.setSettings({ ...DEFAULT_INPUT });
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

  byId<HTMLInputElement>('setBgm').addEventListener('change', () => {
    const on = byId<HTMLInputElement>('setBgm').checked;
    profileStore.update((p) => {
      p.settings.bgm = on;
    });
    audio.setBgm(on, profileStore.value.settings.bgmVolume);
    syncSettingsUI();
  });

  byId<HTMLInputElement>('setSfx').addEventListener('change', () => {
    const on = byId<HTMLInputElement>('setSfx').checked;
    profileStore.update((p) => {
      p.settings.sfx = on;
    });
    audio.setSfx(on, profileStore.value.settings.sfxVolume);
    syncSettingsUI();
  });

  bindRange('setBgmVol', (value) => {
    profileStore.update((p) => {
      p.settings.bgmVolume = value / 100;
    });
    audio.setBgm(profileStore.value.settings.bgm, value / 100);
  });

  bindRange('setSfxVol', (value) => {
    profileStore.update((p) => {
      p.settings.sfxVolume = value / 100;
    });
    audio.setSfx(profileStore.value.settings.sfx, value / 100);
  });

  byId<HTMLInputElement>('playerName').addEventListener('input', () => {
    const field = byId<HTMLInputElement>('playerName');
    const raw = field.value;
    // Typing is never interrupted for length/characters (validation runs when
    // the room is created), but a nickname reserved for the AI roster is
    // refused immediately with a Korean explanation.
    if (isAiNickname(raw)) {
      byId('nameError').textContent = AI_NAME_ERROR;
      byId('nameError').hidden = false;
      field.value = profileStore.value.nickname;
      return;
    }
    byId('nameError').hidden = true;
    profileStore.update((p) => {
      p.nickname = raw.trim().slice(0, 14);
    });
  });
}

function saveName(): string {
  const input = byId<HTMLInputElement>('playerName');
  const check = validateNickname(input.value, { allowEmpty: true });
  if (!check.ok) {
    byId('nameError').textContent = check.message;
    byId('nameError').hidden = false;
    input.value = profileStore.value.nickname;
    return profileStore.value.nickname;
  }
  const value = check.value || profileStore.value.nickname || generateNickname();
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
  const index = rankIndexFor(id);
  return index === null ? null : RANKS[index];
}

/** 0-based rank index used for the SVG badge. */
function rankIndexFor(id: string): number | null {
  if (id === state.selfId) return rankProgress(profileStore.value.rank.rp).index;
  if (state.solo) {
    return state.solo.rankIndexFor(id);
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
        ${rankBadgeSvg(update.afterIndex, 'delta-rank')}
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
      scene.setControlInset(touchInset);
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
  syncTouchUi();
  if (state.screen === 'game') resizeArena();
});

function syncScene(): void {
  if (!scene) {
    ensurePhaser();
    return;
  }
  scene.setControlInset(touchInset);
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
  if (help.isOpen()) {
    help.close();
    return;
  }
  if (settingsOpen) {
    closeSettings();
    return;
  }
  if (menuOpen) {
    setMenu(false);
    return;
  }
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
    else if (action.type === 'softDrop') audio.softDrop();
    else if (action.type === 'move') audio.move();
  },
  onItem: (slot) => useItemOnSlot(slot),
  onToggleChat: toggleChat
});
input.attach();
input.bindPad(byId('touchPad'));

/* ------------------------------------------------------------------ *
 * touch UI detection (desktop hides the pads entirely)
 * ------------------------------------------------------------------ */

const COARSE_POINTER = window.matchMedia('(pointer: coarse)');
let touchInset = 0;

/** True on touch devices and on narrow/test mobile viewports. */
function touchUiActive(): boolean {
  if (COARSE_POINTER.matches) return true;
  if (navigator.maxTouchPoints > 0 && window.innerWidth <= 1024) return true;
  return window.innerWidth <= 820;
}

/**
 * Marks the document so CSS can show the semi-transparent joystick on touch
 * devices and hide every control button on desktop, and tells the arena how
 * much bottom room the overlay covers so the board is never hidden by it.
 */
function syncTouchUi(): void {
  const active = touchUiActive();
  document.body.classList.toggle('touch-ui', active);
  document.body.classList.toggle('desktop-ui', !active);
  touchInset = active ? (window.innerWidth < 420 ? 100 : window.innerWidth < 560 ? 112 : 124) : 0;
  scene?.setControlInset(touchInset);
}

COARSE_POINTER.addEventListener?.('change', () => {
  syncTouchUi();
  if (state.screen === 'game') resizeArena();
});

/** Quick item-target buttons on the mobile overlay. */
function bindTouchTargets(): void {
  const strip = byId('touchTargets');
  strip.addEventListener('pointerdown', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-target-slot]');
    if (!button) return;
    event.preventDefault();
    const slot = Number(button.dataset.targetSlot);
    if (Number.isFinite(slot)) useItemOnSlot(slot);
  });
}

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

/* ------------------------------------------------------------------ *
 * lobby · mode (unified online / local)
 * ------------------------------------------------------------------ */

/** Falls back to the in-browser engine: the lobby works identically. */
function enterLocal(): void {
  state.local = true;
  state.rooms = hub.list();
  renderRoomList();
}

/** The WebSocket server answered: switch the lobby to real players. */
function enterOnline(): void {
  state.local = false;
  state.rooms = [];
  renderRoomList();
}

function renderRoomList(): void {
  const list = byId('roomList');
  const rooms = state.channel === 'all' ? state.rooms : state.rooms.filter((room) => room.channel === state.channel);
  if (rooms.length === 0) {
    const where = state.channel === 'all' ? '' : ` ${CHANNEL_LABELS[state.channel]} 채널에`;
    list.innerHTML = `<p class="muted">${where} 열린 방이 없습니다. 게임시작으로 바로 시작하거나 방을 만들어 보세요.</p>`;
    return;
  }
  list.innerHTML = rooms
    .map((room) => {
      const modeChip = room.mode === 'item' ? '<span class="chip item">아이템전</span>' : '<span class="chip normal">노아이템전</span>';
      const channelChip = `<span class="chip channel">${CHANNEL_LABELS[room.channel]}</span>`;
      const teamChip =
        room.teamMode === 'solo' ? '<span class="chip">개인전</span>' : `<span class="chip">${room.teamMode === 'team2' ? '2:2' : '3:3'} 팀전</span>`;
      const statusChip =
        room.status === 'playing' ? '<span class="chip playing">진행 중</span>' : '<span class="chip">대기</span>';
      const joinable = room.status === 'waiting' && (state.local || room.playerCount < room.maxPlayers);
      // Local rooms know who is a person and who is AI; show the auto-detected mix.
      const players = (room as RoomState).players;
      let peopleChip = '';
      if (players && players.length > 0) {
        const humans = players.filter((p) => !p.isBot).length;
        const bots = players.length - humans;
        peopleChip = `<span class="chip human">👤 ${humans}</span><span class="chip ai">🤖 ${bots}</span>`;
      } else {
        peopleChip = `<span class="chip">${room.playerCount}/${room.maxPlayers}명</span>`;
      }
      return `<div class="room-item">
        <div>
          <div class="title">${escapeHtml(room.name)}</div>
          <div class="meta">${channelChip}${modeChip}${teamChip}${statusChip}${peopleChip}</div>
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
  net.send({ t: 'hello', protocol: 1, name: profileStore.value.nickname, avatarId: currentAvatar() });
  net.send({ t: 'joinRoom', roomId: button.dataset.room!, name: profileStore.value.nickname, avatarId: currentAvatar() });
});

/* ---------------- channel tabs ---------------- */

function selectedChannel(): ChannelKind {
  return state.channel === 'all' ? 'free' : state.channel;
}

byId('channelTabs').addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLElement>('[data-channel]');
  if (!tab) return;
  const value = tab.dataset.channel ?? 'all';
  state.channel = value === 'all' || isChannelKind(value) ? (value as 'all' | ChannelKind) : 'all';
  document.querySelectorAll<HTMLElement>('.channel-tab').forEach((button) => {
    const on = button.dataset.channel === state.channel;
    button.classList.toggle('is-active', on);
    button.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  renderRoomList();
});

function createLocalRoom(): void {
  const name = saveName();
  const mode = byId<HTMLSelectElement>('newRoomMode').value as GameMode;
  const teamMode = byId<HTMLSelectElement>('newRoomTeam').value as TeamMode;
  const title = byId<HTMLInputElement>('newRoomName').value.trim() || `${name}의 방`;
  const match = hub.create(title, mode, teamMode, undefined, 0, selectedChannel());
  enterLocalRoom(match);
}

/** `게임시작` — the one-button path into a match. */
function quickStart(): void {
  audio.unlock();
  const name = saveName();
  const mode = byId<HTMLSelectElement>('newRoomMode').value as GameMode;
  const teamMode = byId<HTMLSelectElement>('newRoomTeam').value as TeamMode;

  if (state.local || !net.connected) {
    if (!state.local) enterLocal();
    const match = hub.create(
      `${name}의 방`,
      mode,
      teamMode,
      undefined,
      teamMode === 'team2' ? 3 : 5,
      selectedChannel()
    );
    match.onEffect = handleLocalEffect;
    match.onFinished = (result) => finishLocalMatch(result);
    match.renameSelf(name);
    enterLocalRoom(match);
    startLocalMatch();
    return;
  }

  net.send({ t: 'hello', protocol: 1, name, avatarId: currentAvatar() });
  net.send({
    t: 'createRoom',
    name: `${name}의 방`,
    mode,
    teamMode,
    channel: selectedChannel(),
    maxPlayers: teamMode === 'team2' ? 4 : 6
  });
}

byId('gameStartBtn').addEventListener('click', quickStart);

byId('createRoomBtn').addEventListener('click', () => {
  const name = saveName();
  if (state.local || !net.connected) {
    if (!state.local) enterLocal();
    createLocalRoom();
    return;
  }
  net.send({ t: 'hello', protocol: 1, name, avatarId: currentAvatar() });
  net.send({
    t: 'createRoom',
    name: byId<HTMLInputElement>('newRoomName').value.trim() || `${name}의 방`,
    mode: byId<HTMLSelectElement>('newRoomMode').value as 'item' | 'normal',
    teamMode: byId<HTMLSelectElement>('newRoomTeam').value as 'solo' | 'team2' | 'team3',
    channel: selectedChannel(),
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

/* The connection is fully automatic now: no reconnect button in the UI. */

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

  // Classic lobby: fill the missing numbered slots with AI, then apply the
  // strict even-team check (2:2 = 4 players, 3:3 = 6 players).
  const need = match.teamMode === 'solo' ? 2 : match.teamMode === 'team2' ? 4 : 6;
  if (match.room.players.length < need) match.fillWithAi(currentAiDefault());
  const ready = match.canStart();
  if (!ready.ok) {
    byId('roomMsg').textContent = ready.reason ?? '시작할 수 없습니다';
    return;
  }
  byId('roomMsg').textContent = '';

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
  byId('roomMeta').textContent = `${CHANNEL_LABELS[room.channel]} · ${modeText} · ${teamText} · ${room.players.length}/${room.maxPlayers}명`;

  const local = !!state.solo;
  const me = room.players.find((p) => p.id === state.selfId);
  const isHost = room.hostId === state.selfId;
  byId('roomRankLine').innerHTML = `내 직급 <b>${escapeHtml(selfRankName())}</b> · ${profileStore.value.rank.rp} RP`;

  const slots = Array.from({ length: room.maxPlayers }, (_, i) => i + 1);
  byId('slotGrid').innerHTML = slots
    .map((slot) => {
      const player = room.players.find((p) => p.slot === slot);
      if (!player) {
        const addButton = isHost
          ? `<button class="mini-btn ai-add" data-aiact="add" data-slot="${slot}">+ AI 추가</button>`
          : '<span class="tag">AI 대기</span>';
        return `<div class="slot-card"><span class="slot-no">${slot}</span><span class="slot-avatar empty">＋</span><span class="slot-name muted">빈 자리</span><span class="slot-tags">${addButton}</span></div>`;
      }
      const tags: string[] = [];
      if (room.teamMode !== 'solo') tags.push(`<span class="tag team${player.team}">${player.team === 0 ? '블루' : '레드'}</span>`);
      if (player.isHost) tags.push('<span class="tag host">방장</span>');
      // Auto-detected player type: a real connected person vs an AI bot.
      if (player.isBot) tags.push('<span class="tag bot">🤖 AI</span>');
      else if (player.id !== state.selfId) tags.push('<span class="tag human">👤 접속</span>');
      if (player.ready) tags.push('<span class="tag ready">준비</span>');
      const rank = rankLabelFor(player.id);
      const rankIdx = rankIndexFor(player.id);
      if (rank && rankIdx !== null) {
        tags.push(`<span class="tag rank">${rankBadgeSvg(rankIdx, 'tag-rank')}${escapeHtml(rank)}</span>`);
      }

      let controls = '';
      if (player.isBot && isHost && room.status === 'waiting') {
        const levels = (['easy', 'normal', 'hard'] as AiLevel[])
          .map(
            (level) =>
              `<option value="${level}" ${player.botLevel === level ? 'selected' : ''}>${AI_LEVEL_LABELS[level]}</option>`
          )
          .join('');
        controls = `<div class="ai-controls">
            <select class="ai-level" data-ailevel="1" data-slot="${slot}" aria-label="AI 난이도">${levels}</select>
            <button class="mini-btn danger-mini" data-aiact="remove" data-slot="${slot}">AI 제거</button>
          </div>`;
      }

      const me = player.id === state.selfId;
      const teamClass = room.teamMode === 'solo' ? '' : player.team === 0 ? 'team-blue' : 'team-red';
      return `<div class="slot-card filled ${me ? 'me' : ''} ${teamClass}"><span class="slot-no">${slot}</span><span class="slot-avatar">${avatarSvg(player.avatarId)}</span><span class="slot-name">${escapeHtml(player.name)}${me ? ' (나)' : ''}</span><span class="slot-tags">${tags.join('')}</span>${controls}</div>`;
    })
    .join('');

  byId('aiDefaultWrap').hidden = !isHost || room.status !== 'waiting';
  byId('roomHostHint').hidden = local || isHost;
  const readyBtn = byId<HTMLButtonElement>('readyBtn');
  readyBtn.hidden = local;
  readyBtn.textContent = me?.ready ? '준비 취소' : '준비';
  readyBtn.disabled = room.status !== 'waiting';

  // The room's one big action: host-only, unmissable, and always responsive.
  const startBtn = byId<HTMLButtonElement>('startBtn');
  startBtn.disabled = local ? room.status !== 'waiting' : !isHost || room.status !== 'waiting';
  startBtn.classList.toggle('is-host', isHost || local);
  startBtn.innerHTML = `<span class="cta-main">▶ 게임시작</span><span class="cta-sub">${
    !local && !isHost
      ? '방장만 시작할 수 있습니다'
      : room.mode === 'item'
        ? '아이템전 · 빈 자리는 AI가 자동으로 채웁니다'
        : '노아이템전 · 빈 자리는 AI가 자동으로 채웁니다'
  }</span>`;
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
  // The host presses one button: ready + start, so the classic 게임시작 flow
  // never gets stuck on a "모든 플레이어가 준비해야 합니다" error.
  net.send({ t: 'ready', ready: true });
  net.send({ t: 'start' });
});

/* ---------------- host AI management ---------------- */

function currentAiDefault(): AiLevel {
  const value = byId<HTMLSelectElement>('aiDefaultLevel').value;
  return isAiLevel(value) ? value : 'normal';
}

/** Applies a local room action; online rooms are re-rendered from the server. */
function applyRoomAction(result: { ok: boolean; reason?: string }): void {
  if (!result.ok) {
    byId('roomMsg').textContent = result.reason ?? '실행할 수 없습니다';
    return;
  }
  byId('roomMsg').textContent = '';
  const match = state.solo;
  if (match) {
    state.room = match.roomState();
    renderRoom(state.room);
  }
}

byId('slotGrid').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-aiact]');
  if (!button) return;
  const slot = Number(button.dataset.slot);
  if (!Number.isFinite(slot)) return;
  const match = state.solo;

  if (button.dataset.aiact === 'add') {
    const level = currentAiDefault();
    if (match) applyRoomAction(match.addBot(slot, level));
    else net.send({ t: 'addBot', slot, level });
    return;
  }
  if (button.dataset.aiact === 'remove') {
    if (match) applyRoomAction(match.removeBot(slot));
    else net.send({ t: 'removeBot', slot });
  }
});

byId('slotGrid').addEventListener('change', (event) => {
  const select = (event.target as HTMLElement).closest<HTMLSelectElement>('[data-ailevel]');
  if (!select) return;
  const slot = Number(select.dataset.slot);
  const level = select.value;
  if (!Number.isFinite(slot) || !isAiLevel(level)) return;
  const match = state.solo;
  if (match) applyRoomAction(match.setBotLevel(slot, level));
  else net.send({ t: 'setBotLevel', slot, level });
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
byId('resultRoomBtn').addEventListener('click', () => {
  byId('overlay-result').classList.remove('open');
  if (state.room) {
    renderRoom(state.room);
    showScreen('room');
  } else {
    leaveGame();
  }
});
byId('resultLobbyBtn').addEventListener('click', () => {
  byId('overlay-result').classList.remove('open');
  leaveGame();
});

/** Leaves the room completely; a room with 0 humans is deleted. */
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
  closeKo();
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
  koShown = false;
  koDismissed = false;
  showScreen('game');
  hud.renderItems([]);
  state.players = state.solo ? state.solo.views() : state.players;
  hud.renderSelf(selfView());
  hud.renderPills(buildViews(), state.selfId, state.targetId);
  if (!already) hud.addChat('', '게임 시작!', true);
  audio.unlock();
  audio.onGameStart();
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
            avatarId: player.avatarId,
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
      hud.banner(effect.label ?? `${effect.lines}줄`);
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
  if (effect.t === 'itemGain') {
    if (effect.playerId === state.selfId) audio.itemGain();
    return;
  }
  if (effect.t === 'item') {
    const item = ITEMS[effect.code as ItemCode]?.name ?? '아이템';
    audio.item();
    hud.toast(`${nameOf(effect.fromId)} → ${effect.toId ? nameOf(effect.toId) : '자신'} : ${item}`);
    return;
  }
  if (effect.t === 'ko' && effect.playerId === state.selfId) {
    showKoOverlay();
  }
}

/* ------------------------------------------------------------------ *
 * KO overlay → 연습하기
 * ------------------------------------------------------------------ */

let koShown = false;
/** The player chose "관전 계속": keep the overlay closed until the next match. */
let koDismissed = false;

/**
 * A knocked-out player chooses: 연습하기 starts an isolated practice board on
 * the same screen, 관전 continues watching the live match.
 */
function showKoOverlay(): void {
  if (koShown || koDismissed || state.finished || state.practice || state.solo?.inPractice) return;
  koShown = true;
  input.reset();
  const sub = document.getElementById('koSub');
  if (sub) {
    sub.textContent =
      state.solo || state.room ? '탈락했습니다. 연습하기로 계속 플레이하거나 관전을 계속하세요.' : '탈락했습니다.';
  }
  byId('overlay-ko').classList.add('open');
  audio.ko();
}

function closeKo(): void {
  koShown = false;
  byId('overlay-ko').classList.remove('open');
}

function dismissKo(): void {
  koDismissed = true;
  closeKo();
}

function beginPractice(): void {
  closeKo();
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
    players: [{ name: selfView()?.name ?? '나', avatarId: currentAvatar() }]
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
 * network wiring (automatic online detection)
 * ------------------------------------------------------------------ */

function serverUrl(): string {
  const override = new URLSearchParams(location.search).get('server');
  return override || defaultServerUrl();
}

/**
 * Is this page served by the Node game server (or the Vite dev proxy)?
 *
 * The server injects `<meta name="nt-server" content="1">` into index.html,
 * so detection is a DOM read: no failed HTTP request and no failed WebSocket
 * handshake in the console on static hosting such as GitHub Pages.
 */
function serverLikelyAvailable(): boolean {
  if (new URLSearchParams(location.search).get('server')) return true;
  if (document.querySelector('meta[name="nt-server"]')) return true;
  // Vite dev / preview proxy /ws to the game server on :3000.
  return ['5173', '4173'].includes(location.port);
}

/**
 * Connects to the WebSocket server when this page was served by it; there is
 * no mode switch in the UI, and every other host uses the in-browser engine.
 */
async function tryConnect(): Promise<void> {
  if (!serverLikelyAvailable()) {
    enterLocal();
    return;
  }

  const ok = await new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), 1500);
    net
      .connect(serverUrl())
      .then(() => {
        window.clearTimeout(timer);
        resolve(true);
      })
      .catch(() => {
        window.clearTimeout(timer);
        resolve(false);
      });
  });

  if (!ok || !net.connected) {
    net.disconnect();
    enterLocal();
    return;
  }

  enterOnline();
  net.send({ t: 'hello', protocol: 1, name: profileStore.value.nickname || '플레이어', avatarId: currentAvatar() });
  net.send({ t: 'listRooms' });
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
  state.players = message.players.map((player) => toView(player));
  syncScene();
  hud.renderSelf(selfView());
  hud.renderItems(selfView()?.slots ?? []);
  hud.renderPills(buildViews(), state.selfId, state.targetId);

  const me = state.players.find((p) => p.id === state.selfId);
  if (me && !me.alive && !state.practice && !state.finished) showKoOverlay();
});

net.on('effects', (message) => {
  if (state.screen !== 'game') return;
  for (const effect of message.events) {
    if (effect.t === 'clear') {
      if (effect.playerId === state.selfId) {
        hud.banner(effect.label);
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
    } else if (effect.t === 'itemGain') {
      if (effect.playerId === state.selfId) audio.itemGain();
    } else if (effect.t === 'ko') {
      const player = state.players.find((p) => p.id === effect.playerId);
      hud.addChat('', `${player?.name ?? '플레이어'} 탈락!`, true);
      if (effect.playerId === state.selfId) showKoOverlay();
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
  if (message.winnerIds.includes(state.selfId)) audio.win();
  else audio.lose();

  // The server keeps the room alive and sends it back in waiting state; show
  // that room behind the result popup so the next match is one press away.
  state.players = [];
  state.finished = false;
  state.rankApplied = false;
  closeKo();
  teardownArena();
  if (state.room) {
    renderRoom(state.room);
    showScreen('room');
  }
});

net.on('error', (message) => {
  hud.toast(message.message, 'bad');
  byId('roomMsg').textContent = message.message;
});

net.onClose(() => {
  if (state.screen === 'game') {
    hud.toast('서버 연결이 끊겼습니다. 로비로 나가면 로컬 대전을 계속할 수 있습니다.', 'bad');
    return;
  }
  enterLocal();
});

/* ------------------------------------------------------------------ *
 * snapshot -> view
 * ------------------------------------------------------------------ */

function toView(player: PlayerSnapshot): PlayerView {
  return {
    id: player.id,
    name: player.name,
    avatarId: isAvatarId(player.avatarId) ? player.avatarId : DEFAULT_AVATAR_ID,
    slot: player.slot,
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
    queue: player.engine.queue,
    slots: player.engine.slots,
    connected: player.connected,
    rank: player.id === state.selfId ? selfRankName() : undefined,
    rankIndex: player.id === state.selfId ? rankProgress(profileStore.value.rank.rp).index : null,
    rp: player.id === state.selfId ? profileStore.value.rank.rp : null
  };
}

/* ------------------------------------------------------------------ *
 * result screen
 * ------------------------------------------------------------------ */

function finishLocalMatch(result: LocalMatchResult): void {
  const match = state.solo;
  if (!match) return;
  closeKo();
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
  else audio.lose();

  // The room survives the match: clear the boards, keep the roster and put
  // the player back in the room screen behind the result popup.
  match.backToRoom();
  state.room = match.roomState();
  state.players = [];
  state.practice = null;
  teardownArena();
  renderRoom(state.room);
  showScreen('room');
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
      const rankIdx = rankIndexFor(row.id);
      const badge = rank && rankIdx !== null ? `${rankBadgeSvg(rankIdx, 'result-rank')}<span class="tag rank">${escapeHtml(rank)}</span>` : '';
      return `<div class="result-row ${winnerIds.includes(row.id) ? 'win' : ''}">
          <span class="result-who">${index + 1}. ${escapeHtml(row.name)} ${badge}</span>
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
    if (!state.finished && !state.solo.selfAlive && !state.solo.inPractice) showKoOverlay();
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
 * nickname gate (first visit) / boot
 * ------------------------------------------------------------------ */

function nicknameGateNeeded(): boolean {
  // `empty` means nothing was ever stored; a damaged slot also has no readable
  // profile, so both count as a first visit. A sealed profile with a nickname
  // skips the gate forever after.
  if (profileStore.profileSource === 'empty') return true;
  return !profileStore.value.nickname;
}

function openNicknameGate(): void {
  const overlay = byId('overlay-nickname');
  pendingAvatar = currentAvatar();
  renderAvatarPickers();
  overlay.classList.add('open');
  input.enabled = false;
  const field = byId<HTMLInputElement>('nickInput');
  field.value = '';
  byId('nickError').hidden = true;
  window.setTimeout(() => field.focus(), 60);
}

function closeNicknameGate(): void {
  byId('overlay-nickname').classList.remove('open');
  input.enabled = state.screen === 'game' && !state.finished && !chatOpen;
}

/** Fills the field with a clean Korean nickname (no AI names, no duplicates). */
function autoFillNickname(): void {
  const field = byId<HTMLInputElement>('nickInput');
  field.value = generateNickname(Math.random, hub.list().flatMap((room) => room.players.map((p) => p.name)));
  byId('nickError').hidden = true;
  field.focus();
  audio.itemGain();
}

async function submitNickname(): Promise<void> {
  const field = byId<HTMLInputElement>('nickInput');
  const error = byId('nickError');
  // Blank input is fine on the first visit: a clean nickname is generated.
  const check = validateNickname(field.value, { allowEmpty: true });
  if (!check.ok) {
    error.textContent = check.message;
    error.hidden = false;
    field.focus();
    return;
  }

  const value = check.value || generateNickname();
  error.hidden = true;
  profileStore.update((p) => {
    p.nickname = value;
    p.avatarId = pendingAvatar;
    // A brand-new profile always starts at 수습사원 (createRankState).
  });
  byId<HTMLInputElement>('playerName').value = value;
  // Wait for the AES-GCM sealed payload to be written before entering.
  await profileStore.saveNow();
  renderProfile();
  closeNicknameGate();
}

function bindNicknameGate(): void {
  byId('nickStartBtn').addEventListener('click', () => void submitNickname());
  byId('nickAutoBtn').addEventListener('click', () => autoFillNickname());
  byId<HTMLInputElement>('nickInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitNickname();
    }
  });
  byId<HTMLInputElement>('nickInput').addEventListener('input', () => {
    byId('nickError').hidden = true;
  });
}

function bindKoOverlay(): void {
  byId('koPracticeBtn').addEventListener('click', () => beginPractice());
  byId('koWatchBtn').addEventListener('click', () => dismissKo());
}

async function boot(): Promise<void> {
  // Wait for the sealed profile to be read (and any plaintext one migrated)
  // before touching the UI or writing anything back.
  await profileStore.ready;
  state.mode = profileStore.value.preference.mode as GameMode;
  profileStore.subscribe(() => renderProfile());

  byId<HTMLInputElement>('playerName').value = profileStore.value.nickname;

  bindSettings();
  bindNicknameGate();
  bindAvatarPickers();
  bindKoOverlay();
  bindTouchTargets();
  syncTouchUi();
  applySettings();
  renderProfile();

  // Local engine first: the lobby is usable immediately even on GitHub Pages.
  enterLocal();
  requestAnimationFrame(frame);

  if (nicknameGateNeeded()) openNicknameGate();

  const params = new URLSearchParams(location.search);
  if (params.get('local') !== null) return; // forced local mode (tests/offline)
  void tryConnect();
}

void boot();

/* Verification hook for the headless smoke scripts (no gameplay effect). */
Object.defineProperty(window, '__ntArena', {
  value: () => {
    const canvas = document.querySelector('#arena canvas') as HTMLCanvasElement | null;
    const rect = canvas?.getBoundingClientRect();
    return {
      layout: scene?.debugLayout() ?? null,
      canvas: canvas ? { width: canvas.width, height: canvas.height, cssW: rect?.width, cssH: rect?.height } : null,
      screen: state.screen,
      touchInset
    };
  },
  configurable: true
});

// keep the server informed about the current target (for garbage routing)
void (function watchTarget() {
  window.setInterval(() => {
    if (state.targetId && net.connected && state.screen === 'game' && !state.solo) {
      net.send({ t: 'setTarget', targetId: state.targetId });
    }
  }, 3000);
})();
