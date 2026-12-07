import Phaser from 'phaser';
import './styles.css';
import {
  DEFAULT_INPUT,
  ITEMS,
  RANKS,
  AI_NAME_ERROR,
  AI_PERSONAS,
  AI_PERSONA_ICONS,
  AI_PERSONA_LABELS,
  CHANNEL_LABELS,
  USER_STATUS_LABELS,
  aiTierForRank,
  isAiNickname,
  isOpponentItem,
  isSelfItem,
  DEFAULT_AVATAR_ID,
  applyMatchResult,
  evaluateClear,
  generateNickname,
  isAvatarId,
  isChannelKind,
  rankProgress,
  validateNickname,
  type AiOpsAction,
  type AiOpsState,
  type AiPersona,
  type AvatarId,
  type ChannelKind,
  type EffectEvent,
  type GameMode,
  type ItemCode,
  type LocalMatchResult,
  type OnlineUser,
  type PlayerSnapshot,
  type RankUpdate,
  type RoomInfo,
  type RoomState,
  type TeamMode
} from '@ntetris/core';
import { Net, configuredServerUrl, defaultServerUrl, normalizeWsUrl, saveServerUrl, storedServerUrl } from './net';
import { ArenaScene } from './scene';
import { Hud } from './hud';
import { InputController } from './input';
import { LocalHub, LocalMatch } from './local';
import { presence, type PeerRoom, type PeerUser } from './presence';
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
  /** Guest tab joined another tab's room over BroadcastChannel. */
  remote: null as null | { roomId: string; hostPeer: string; selfId: string; playing: boolean },
  /** Lobby people (server or same-browser tabs). */
  users: [] as OnlineUser[],
  /** Rooms advertised by other tabs (serverless online). */
  peerRooms: [] as PeerRoom[],
  /** A whisper conversation partner chosen from the 접속자 list. */
  whisperTo: null as { id: string; name: string } | null,
  /** Attack item waiting for an opponent board tap (null = nothing armed). */
  armed: null as ItemCode | null,
  /** 접속자 row whose profile popup the last long-press opened. */
  profileUser: null as OnlineUser | null,
  /** Room invite waiting for 수락/거절. */
  invite: null as null | { fromId: string; fromName: string; roomId: string; roomName: string },
  /** AI 운영 관리 panel: server mode keeps the last pushed snapshot. */
  ai: { open: false, timer: 0, server: null as AiOpsState | null },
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
  renderServerStatus();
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
  else if (item.dataset.menu === 'aiops') openAiPanel();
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

  renderAvatarPickers();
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

  const serverField = byId<HTMLInputElement>('setServerUrl');
  serverField.value = storedServerUrl();
  byId('setServerConnect').addEventListener('click', () => void connectToServer(serverField.value));
  byId('setServerClear').addEventListener('click', () => {
    saveServerUrl('');
    serverField.value = '';
    net.disconnect();
    enterLocal();
    renderServerStatus('서버 연결 해제 · 서버 없이도 플레이할 수 있습니다');
  });
  renderServerStatus();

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
  if (id === state.selfId && !state.remote) return rankProgress(profileStore.value.rank.rp).index;
  if (state.solo) return state.solo.rankIndexFor(id);
  const view = state.players.find((p) => p.id === id);
  if (view && typeof view.rankIndex === 'number') return view.rankIndex;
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

function renderRankResult(update: RankUpdate | null, selfCombo: number, placement: number, players: number): void {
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
        ${update.promoted || update.demoted ? `${update.before} → ${update.after} · ` : ''}${rp} RP · ${placement}/${players}위 · 최고 콤보 ${selfCombo}
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ *
 * AI 운영 관리 (AI operations console)
 *
 * One panel drives whichever AI world is live: the local `AiWorld` when the
 * page runs on GitHub Pages, or the server's `ServerAiWorld` over the
 * `aiOps` protocol once a WebSocket is connected. It shows the AI rooms, the
 * AI characters (rank · tier · persona · career) and the auto-create switch.
 * ------------------------------------------------------------------ */

function aiStateNow(): AiOpsState | null {
  return net.connected ? state.ai.server : hub.aiState();
}

function aiStatusLabel(status: 'lobby' | 'room' | 'playing'): string {
  return status === 'playing' ? '게임중' : status === 'room' ? '방 안' : '대기중';
}

/** Neutral difficulty words — the tier ladder is separate from 직급. */
const AI_TIER_HINTS = ['입문', '초급', '중급', '상급', '고수', '달인', '최강'];

function aiTierOptions(selected: number): string {
  return AI_TIER_HINTS.map(
    (hint, index) =>
      `<option value="${index + 1}" ${index + 1 === selected ? 'selected' : ''}>${index + 1}단계 · ${hint}</option>`
  ).join('');
}

function aiPersonaOptions(selected: AiPersona): string {
  return AI_PERSONAS.map(
    (persona) =>
      `<option value="${persona}" ${persona === selected ? 'selected' : ''}>${AI_PERSONA_ICONS[persona]} ${AI_PERSONA_LABELS[persona]}</option>`
  ).join('');
}

function renderAiOps(): void {
  const snapshot = aiStateNow();
  const roomList = byId('aiRoomList');
  const charList = byId('aiCharList');
  const source = byId('aiSource');

  source.textContent = net.connected ? '서버 AI 월드' : '로컬 AI 월드';
  source.className = `chip ${net.connected ? 'ai-live' : ''}`.trim();

  if (!snapshot) {
    byId('aiSummary').textContent = 'AI 월드 상태를 불러오는 중…';
    byId('aiRoomCount').textContent = '';
    byId('aiCharCount').textContent = '';
    roomList.innerHTML = '<p class="muted small-text">불러오는 중…</p>';
    charList.innerHTML = '';
    return;
  }

  byId<HTMLInputElement>('aiAuto').checked = snapshot.autoCreate;
  byId<HTMLInputElement>('aiTargetRooms').value = String(snapshot.targetRooms);
  byId<HTMLInputElement>('aiTargetWaiting').value = String(snapshot.targetWaiting);
  byId('aiTargetRoomsVal').textContent = String(snapshot.targetRooms);
  byId('aiTargetWaitingVal').textContent = String(snapshot.targetWaiting);
  byId('aiSummary').textContent = `활성 ${snapshot.activeRooms}방 · 대기 AI ${snapshot.waitingAi}명 · 로스터 ${snapshot.rosterSize}명`;
  byId('aiRoomCount').textContent = `${snapshot.rooms.length}개`;
  byId('aiCharCount').textContent = `${snapshot.characters.length}명`;

  roomList.innerHTML = snapshot.rooms.length
    ? snapshot.rooms
        .map((room) => {
          const status = room.status === 'playing' ? '게임중' : room.status === 'waiting' ? '대기' : '종료';
          const mode = room.mode === 'item' ? '아이템전' : '노아이템전';
          const team = room.teamMode === 'solo' ? '개인전' : room.teamMode === 'team2' ? '2:2 팀전' : '3:3 팀전';
          return `<div class="ai-room" data-airoom="${escapeHtml(room.id)}">
            <div class="ai-room-head">
              <b>${escapeHtml(room.name)}</b>
              <span class="status-chip ${room.status === 'playing' ? 'playing' : ''}">${status}</span>
            </div>
            <div class="ai-room-meta">
              <span class="chip">${CHANNEL_LABELS[room.channel]}</span>
              <span class="chip">${mode}</span>
              <span class="chip">${team}</span>
              <span class="chip">${room.playerCount}/${room.maxPlayers}명</span>
            </div>
            <div class="ai-room-actions">
              <button type="button" class="mini-btn" data-airoom-act="start" ${room.status === 'playing' ? 'disabled' : ''}>매치 시작</button>
              <button type="button" class="mini-btn danger-mini" data-airoom-act="dissolve">해산</button>
            </div>
          </div>`;
        })
        .join('')
    : '<p class="muted small-text">열린 AI 방이 없습니다. 위에서 즉시 생성하거나 자동 생성을 켜 두세요.</p>';

  charList.innerHTML = snapshot.characters
    .map((character) => {
      const rankName = RANKS[Math.max(0, Math.min(RANKS.length - 1, character.rankIndex))];
      const persona = AI_PERSONA_LABELS[character.persona];
      const status = aiStatusLabel(character.status);
      const where = character.roomName ? escapeHtml(character.roomName) : '대기실';
      return `<div class="ai-char" data-aichar="${escapeHtml(character.name)}">
        <span class="ai-char-avatar">${avatarSvg(character.avatarId)}</span>
        <div class="ai-char-body">
          <div class="ai-char-name">
            ${escapeHtml(character.name)}
            <span class="status-chip ${character.status === 'playing' ? 'playing' : ''}">${status}</span>
          </div>
          <div class="ai-char-sub">
            ${rankBadgeSvg(character.rankIndex, 'ai-rank-icon')}${escapeHtml(rankName)}
            <span class="ai-char-record">${character.wins}승 ${character.losses}패</span>
            <span class="ai-char-where">${where}</span>
          </div>
        </div>
        <div class="ai-char-controls">
          <select class="ai-select" data-ai-tier="${escapeHtml(character.name)}" aria-label="${escapeHtml(character.name)} 난이도">
            ${aiTierOptions(character.tier)}
          </select>
          <select class="ai-select" data-ai-persona="${escapeHtml(character.name)}" aria-label="${escapeHtml(character.name)} 성향">
            ${aiPersonaOptions(character.persona)}
          </select>
          <span class="ai-char-persona-hint">${persona}</span>
        </div>
      </div>`;
    })
    .join('');
}

/** Applies an 운영 관리 action to the live world (server or browser). */
function aiAction(action: AiOpsAction): void {
  if (net.connected) {
    net.send({ t: 'aiOps', action });
    window.setTimeout(() => {
      if (state.ai.open && net.connected) net.send({ t: 'aiOps', action: { op: 'state' } });
    }, 140);
    return;
  }

  switch (action.op) {
    case 'settings':
      hub.setAiSettings({
        autoCreate: action.autoCreate,
        targetRooms: action.targetRooms,
        targetWaiting: action.targetWaiting
      });
      break;
    case 'set':
      hub.setAiCharacter(action.name, { tier: action.tier, persona: action.persona });
      break;
    case 'createRoom':
      hub.createAiRoom();
      break;
    case 'dissolveRoom':
      hub.dissolveAiRoom(action.roomId);
      break;
    case 'startMatch':
      hub.startAiMatch(action.roomId);
      break;
    default:
      break;
  }
  renderAiOps();
  refreshLobby();
}

/** Keeps the lobby list and 접속자 rows in sync with the AI world. */
function refreshLobby(): void {
  if (state.local) {
    state.rooms = hub.list();
    if (state.screen === 'lobby') renderRoomList();
  }
  renderUsers();
}

function openAiPanel(): void {
  state.ai.open = true;
  byId('overlay-ai').classList.add('open');
  if (net.connected) {
    state.ai.server = null;
    net.send({ t: 'aiOps', action: { op: 'state' } });
  }
  renderAiOps();
  window.clearInterval(state.ai.timer);
  state.ai.timer = window.setInterval(() => {
    if (!state.ai.open) return;
    if (net.connected) net.send({ t: 'aiOps', action: { op: 'state' } });
    else renderAiOps();
  }, 2500);
}

function closeAiPanel(): void {
  state.ai.open = false;
  byId('overlay-ai').classList.remove('open');
  window.clearInterval(state.ai.timer);
  state.ai.timer = 0;
}

function stepAiTarget(which: 'rooms' | 'waiting', delta: number): void {
  const input = byId<HTMLInputElement>(which === 'rooms' ? 'aiTargetRooms' : 'aiTargetWaiting');
  const min = Number(input.min || 0);
  const max = Number(input.max || 20);
  const next = Math.max(min, Math.min(max, Number(input.value) + delta));
  input.value = String(next);
  byId(which === 'rooms' ? 'aiTargetRoomsVal' : 'aiTargetWaitingVal').textContent = String(next);
  aiAction(which === 'rooms' ? { op: 'settings', targetRooms: next } : { op: 'settings', targetWaiting: next });
}

function bindAiOps(): void {
  byId('aiCloseBtn').addEventListener('click', () => closeAiPanel());
  byId('overlay-ai').addEventListener('pointerdown', (event) => {
    if (event.target === byId('overlay-ai')) closeAiPanel();
  });
  byId('roomAiBtn').addEventListener('click', () => openAiPanel());

  byId<HTMLInputElement>('aiAuto').addEventListener('change', () => {
    aiAction({ op: 'settings', autoCreate: byId<HTMLInputElement>('aiAuto').checked });
  });

  for (const [id, key] of [
    ['aiTargetRooms', 'rooms'],
    ['aiTargetWaiting', 'waiting']
  ] as const) {
    const input = byId<HTMLInputElement>(id);
    const label = byId(key === 'rooms' ? 'aiTargetRoomsVal' : 'aiTargetWaitingVal');
    input.addEventListener('input', () => {
      label.textContent = input.value;
    });
    input.addEventListener('change', () => {
      const value = Number(input.value);
      label.textContent = String(value);
      aiAction(key === 'rooms' ? { op: 'settings', targetRooms: value } : { op: 'settings', targetWaiting: value });
    });
  }

  byId('overlay-ai').addEventListener('click', (event) => {
    const step = (event.target as HTMLElement).closest<HTMLElement>('[data-aistep]');
    if (!step) return;
    const value = step.dataset.aistep ?? '';
    if (value === 'rooms-') stepAiTarget('rooms', -1);
    else if (value === 'rooms+') stepAiTarget('rooms', 1);
    else if (value === 'waiting-') stepAiTarget('waiting', -1);
    else if (value === 'waiting+') stepAiTarget('waiting', 1);
  });

  byId('aiCreateBtn').addEventListener('click', () => {
    audio.item();
    aiAction({ op: 'createRoom' });
    hud.toast('AI 방을 열었습니다', 'good');
  });

  byId('aiRefreshBtn').addEventListener('click', () => {
    if (net.connected) net.send({ t: 'aiOps', action: { op: 'state' } });
    else renderAiOps();
    refreshLobby();
  });

  byId('aiRoomList').addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-airoom-act]');
    if (!button) return;
    const room = button.closest<HTMLElement>('[data-airoom]');
    const roomId = room?.dataset.airoom ?? '';
    if (!roomId) return;
    if (button.dataset.airoomAct === 'start') {
      aiAction({ op: 'startMatch', roomId });
      hud.toast('AI 매치를 시작했습니다', 'good');
    } else {
      aiAction({ op: 'dissolveRoom', roomId });
      hud.toast('AI 방을 해산했습니다', 'good');
    }
  });

  byId('aiCharList').addEventListener('change', (event) => {
    const target = event.target as HTMLSelectElement;
    const name = target.dataset.aiTier ?? target.dataset.aiPersona ?? '';
    if (!name) return;
    if (target.dataset.aiTier) {
      aiAction({ op: 'set', name, tier: Number(target.value) });
      hud.toast(`${name} · ${target.value}단계로 변경`, 'good');
      return;
    }
    const persona = target.value as AiPersona;
    if (!AI_PERSONAS.includes(persona)) return;
    aiAction({ op: 'set', name, persona });
    hud.toast(`${name} · ${AI_PERSONA_LABELS[persona]}으로 변경`, 'good');
  });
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
  if (name !== 'lobby') {
    closeProfilePopup();
    state.armed = null;
    updateItemTargeting();
  }
  syncPresence();
  if (name === 'game') {
    ensurePhaser();
    requestAnimationFrame(() => {
      syncTouchUi();
      resizeArena();
    });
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
    backgroundColor: 'rgba(0,0,0,0)',
    transparent: true,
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
      scene.onSelectTarget = (id) => handleBoardTap(id);
      scene.onGesture = (gesture) => {
        const action =
          gesture === 'left'
            ? ({ type: 'move', dir: -1 } as const)
            : gesture === 'right'
              ? ({ type: 'move', dir: 1 } as const)
              : gesture === 'rotate'
                ? ({ type: 'rotate', dir: 1 } as const)
                : gesture === 'softDrop'
                  ? ({ type: 'softDrop' } as const)
                  : ({ type: 'hardDrop' } as const);
        audio.unlock();
        if (action.type === 'rotate') audio.rotate();
        if (action.type === 'hardDrop') audio.lock();
        if (state.remote) presence.send({ k: 'input', from: presence.id, roomId: state.remote.roomId, action });
        else if (state.practice) state.practice.input(action);
        else if (state.solo) state.solo.input(action);
        else if (net.connected) net.send({ t: 'input', action });
      };
      scene.setControlInset(touchInset);
      scene.setViews(buildViews(), state.selfId);
      updateItemTargeting();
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
  updateItemTargeting();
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
  if (state.remote) {
    hud.addChat(myDisplayName(), text);
  } else if (state.solo || state.practice) {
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
    if (state.remote) presence.send({ k: 'input', from: presence.id, roomId: state.remote.roomId, action });
    else if (state.practice) state.practice.input(action);
    else if (state.solo) state.solo.input(action);
    else net.send({ t: 'input', action });
    if (action.type === 'rotate') audio.rotate();
    else if (action.type === 'hardDrop') audio.lock();
    else if (action.type === 'softDrop') audio.softDrop();
    else if (action.type === 'move') audio.move();
  },
  onTargetIndex: (index) => useItemOnIndex(index),
  onUseItem: () => {
    audio.unlock();
    pressItemQueue();
  },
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
  const hint = document.getElementById('focusHint');
  if (hint) {
    hint.innerHTML = active
      ? '보드 탭=회전 · 좌우 드래그=이동 · 아래로=소프트 · 튕기기=하드드롭'
      : '게임 조작 중 · <kbd>Esc</kbd> 채팅';
  }
  // The thumb clusters are large now, so measure how much of the arena they
  // really cover and keep the main board above them.
  touchInset = 0;
  scene?.setControlInset(touchInset);
  if (active) measureTouchInset();
}

/**
 * Reserves exactly the height the floating thumb clusters occupy (left
 * ▲ / ◀ ▼ ▶ cross pad, right SPACE circle) so the main board is never hidden
 * behind them.
 */
function measureTouchInset(): void {
  const arena = byId('arenaWrap');
  const pad = byId('touchPad');
  if (!arena || !pad) return;
  const box = arena.getBoundingClientRect();
  if (box.height <= 0) return;
  if (getComputedStyle(pad).display === 'none') return;
  let top = box.bottom;
  pad.querySelectorAll<HTMLElement>('.dpad, .touch-right').forEach((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.top < top) top = rect.top;
  });
  const next = Math.max(0, Math.round(box.bottom - top) + 6);
  if (next !== touchInset) {
    touchInset = next;
    scene?.setControlInset(touchInset);
  }
}

COARSE_POINTER.addEventListener?.('change', () => {
  syncTouchUi();
  if (state.screen === 'game') resizeArena();
});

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

/** Enemy boards in slot order: desktop badge 1~5 and key 1~5 use this order. */
function enemyViews(): PlayerView[] {
  return buildViews()
    .filter((player) => isEnemyView(player) && player.slot !== selfView()?.slot)
    .sort((a, b) => a.slot - b.slot);
}

function oldestItem(): ItemCode | null {
  return selfView()?.slots[0] ?? null;
}

function selfSlotNumber(): number {
  return selfView()?.slot ?? 1;
}

/**
 * One press on the item queue. A self item fires immediately; an attack item
 * is armed and waits for the player to pick an enemy board (tap on mobile,
 * click or key 1~5 on desktop).
 */
function pressItemQueue(): void {
  if (state.practice) {
    hud.toast('연습 중에는 아이템이 적용되지 않습니다');
    return;
  }
  const code = oldestItem();
  if (!code) {
    hud.toast('아이템이 없습니다', 'bad');
    return;
  }
  if (isSelfItem(code)) {
    state.armed = null;
    useItemOnSelf();
    return;
  }
  if (state.armed === code) {
    state.armed = null;
    updateItemTargeting();
    hud.toast('아이템 선택을 취소했습니다');
    return;
  }
  state.armed = code;
  updateItemTargeting();
  audio.item();
  hud.toast(
    touchUiActive()
      ? `${ITEMS[code].name} · 상대 화면을 터치하세요`
      : `${ITEMS[code].name} · 상대 보드를 클릭하거나 1~5 키`,
    'good'
  );
}

/** Self items: the oldest one is applied to my own board straight away. */
function useItemOnSelf(): void {
  if (state.remote) {
    if (!state.remote.playing) return;
    presence.send({ k: 'item', from: presence.id, roomId: state.remote.roomId, slot: selfSlotNumber() });
    audio.item();
    return;
  }
  if (state.practice) {
    hud.toast('연습 중에는 아이템이 적용되지 않습니다');
    return;
  }
  if (state.solo) {
    const result = state.solo.useItemSelf();
    if (!result.ok) {
      if (result.reason) hud.toast(result.reason, 'bad');
      return;
    }
    audio.item();
    return;
  }
  net.send({ t: 'useItem', slot: 0, targetId: null });
  audio.item();
}

/** Fires the armed (or oldest) attack item at one enemy by room slot. */
function useItemOnSlot(slot: number): void {
  const target = buildViews().find((player) => player.slot === slot);
  if (!target || target.id === state.selfId) {
    useItemOnSelf();
    return;
  }
  if (!state.armed) {
    const code = oldestItem();
    if (code && isSelfItem(code)) {
      useItemOnSelf();
      return;
    }
    if (code) {
      state.armed = code;
      updateItemTargeting();
    }
  }
  if (state.remote) {
    if (!state.remote.playing) return;
    presence.send({ k: 'item', from: presence.id, roomId: state.remote.roomId, slot });
    state.armed = null;
    updateItemTargeting();
    audio.item();
    return;
  }
  if (state.practice) {
    hud.toast('연습 중에는 아이템이 상대에게 적용되지 않습니다');
    return;
  }
  if (state.solo) {
    const result = state.solo.useItemOnSlot(slot);
    if (!result.ok && result.reason) {
      hud.toast(result.reason, 'bad');
      return;
    }
    state.armed = null;
    updateItemTargeting();
    audio.item();
    return;
  }
  const online = state.players.find((player) => player.slot === slot);
  if (!online) return;
  state.targetId = online.id;
  net.send({ t: 'useItem', slot: 0, targetId: online.id });
  net.send({ t: 'setTarget', targetId: online.id });
  state.armed = null;
  updateItemTargeting();
  audio.item();
}

/** Board tap on the canvas: mobile fires directly, desktop does the same. */
function handleBoardTap(id: string): void {
  const view = buildViews().find((player) => player.id === id);
  if (!view) return;
  if (state.mode !== 'item') {
    hud.toast(`${view.name} · ${view.score.toLocaleString()}점`);
    return;
  }
  if (!state.armed && !oldestItem()) {
    hud.toast(`${view.name} · ${view.score.toLocaleString()}점`);
    return;
  }
  useItemOnSlot(view.slot);
}

/** Desktop keyboard 1~5: that numbered enemy board. */
function useItemOnIndex(index: number): void {
  if (state.mode !== 'item') return;
  const enemies = enemyViews();
  const target = enemies[index - 1];
  if (!target) {
    hud.toast(`${index}번 상대가 없습니다`, 'bad');
    return;
  }
  useItemOnSlot(target.slot);
}

hud.onUseItem = () => {
  audio.unlock();
  pressItemQueue();
};

/** Tells the arena which boards carry a number badge / glow. */
function updateItemTargeting(): void {
  const itemMode = state.mode === 'item' && state.screen === 'game';
  const enemies = itemMode ? enemyViews().map((player) => player.id) : [];
  scene?.setItemTargeting(itemMode && !touchUiActive(), !!state.armed, enemies);
  const hint = document.getElementById('itemArmHint');
  if (hint) {
    const armedLabel = state.armed ? ITEMS[state.armed].name : '';
    const show = itemMode && !!state.armed;
    hint.hidden = !show;
    hint.textContent = show
      ? touchUiActive()
        ? `${armedLabel} · 상대 화면을 터치하세요`
        : `${armedLabel} · 상대 보드를 클릭하거나 1~5 키`
      : '';
  }
}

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
  type Row = RoomInfo & { peerId?: string; peer?: boolean };
  // Both modes fill the list from `state.rooms`: the browser hub's rooms in
  // local mode, the server's rooms (humans + AI rooms) when connected.
  const own: Row[] = state.rooms.slice();
  const peers: Row[] = state.local
    ? state.peerRooms
        .filter((room) => room.status !== 'finished')
        .map((room) => ({ ...room, peer: true }))
    : [];
  const seen = new Set(own.map((room) => room.id));
  const merged: Row[] = [...own, ...peers.filter((room) => !seen.has(room.id))];
  const rooms = state.channel === 'all' ? merged : merged.filter((room) => room.channel === state.channel);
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
      const players = (room as RoomState).players;
      // A room where every seat is an AI is one of the living AI rooms: it is
      // always running, and the player may walk in and take the open seat.
      // The server marks its AI rooms with `aiRoom`; local rooms are detected
      // from the roster (the server only sends RoomInfo).
      const aiRoom = !!room.aiRoom || (!!players && players.length > 0 && players.every((p) => p.isBot));
      const statusChip = aiRoom
        ? '<span class="chip ai-live">AI 대전</span>'
        : room.status === 'playing'
          ? '<span class="chip playing">진행 중</span>'
          : '<span class="chip">대기</span>';
      const joinable = aiRoom
        ? room.playerCount < room.maxPlayers
        : room.status === 'waiting' &&
          ((room as Row).peer ? room.playerCount < room.maxPlayers : state.local || room.playerCount < room.maxPlayers);
      const roomId = (room as Row).id;
      // Local rooms know who is a person and who is AI; show the auto-detected mix.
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
        <button class="mini-btn" data-room="${escapeHtml(roomId)}" data-peer="${(room as Row).peer ? '1' : ''}" data-airoom="${aiRoom ? '1' : ''}" ${joinable ? '' : 'disabled'}>${joinable ? '입장' : '만석'}</button>
      </div>`;
    })
    .join('');
}

byId('roomList').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-room]');
  if (!button) return;
  const roomId = button.dataset.room!;
  if (button.dataset.peer === '1') {
    joinRoomById(roomId);
    return;
  }
  if (state.local) {
    const match = hub.join(roomId);
    if (match) enterLocalRoom(match);
    return;
  }
  saveName();
  net.send({ t: 'hello', protocol: 1, name: profileStore.value.nickname, avatarId: currentAvatar(), rankIndex: myRankIndex() });
  net.send({
    t: 'joinRoom',
    roomId,
    name: profileStore.value.nickname,
    avatarId: currentAvatar(),
    rankIndex: myRankIndex()
  });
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
  syncPresence();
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
    attachMatchHandlers(match);
    match.renameSelf(name);
    enterLocalRoom(match);
    startLocalMatch();
    return;
  }

  net.send({ t: 'hello', protocol: 1, name, avatarId: currentAvatar(), rankIndex: myRankIndex() });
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
  net.send({ t: 'hello', protocol: 1, name, avatarId: currentAvatar(), rankIndex: myRankIndex() });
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
  attachMatchHandlers(match);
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

function attachMatchHandlers(match: LocalMatch): void {
  match.onEffect = (effect) => {
    handleLocalEffect(effect);
    if (!state.remote && presence.supported && seatsIn(match.id).length > 0) {
      presence.send({ k: 'fx', from: presence.id, roomId: match.id, events: [effect] });
    }
  };
  match.onFinished = (result) => finishLocalMatch(result);
}

function enterLocalRoom(match: LocalMatch): void {
  attachMatchHandlers(match);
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
  syncPresence();
  publishRoomState(match);
}

function startLocalMatch(): void {
  const match = state.solo;
  if (!match || match.status !== 'waiting') return;
  saveName();
  match.renameSelf(profileStore.value.nickname || '플레이어');

  // Classic lobby: fill the missing numbered slots with AI, then apply the
  // strict even-team check (2:2 = 4 players, 3:3 = 6 players). Every filled
  // bot receives its own company rank, which sets its AI tier.
  const need = match.teamMode === 'solo' ? 2 : match.teamMode === 'team2' ? 4 : 6;
  if (match.room.players.length < need) match.fillWithAi();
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
  if (presence.supported && seatsIn(match.id).length > 0) {
    presence.send({ k: 'start', from: presence.id, roomId: match.id, room: match.roomState(), seed: match.room.seed });
  }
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

      // A bot shows only its mini-character, nickname and company rank — the
      // internal AI tier stays hidden.
      let controls = '';
      if (player.isBot && isHost && room.status === 'waiting') {
        controls = `<div class="ai-controls">
            <button class="mini-btn danger-mini" data-aiact="remove" data-slot="${slot}">AI 제거</button>
          </div>`;
      }

      const me = player.id === state.selfId;
      const teamClass = room.teamMode === 'solo' ? '' : player.team === 0 ? 'team-blue' : 'team-red';
      return `<div class="slot-card filled ${me ? 'me' : ''} ${teamClass}"><span class="slot-no">${slot}</span><span class="slot-avatar">${avatarSvg(player.avatarId)}</span><span class="slot-name">${escapeHtml(player.name)}${me ? ' (나)' : ''}</span><span class="slot-tags">${tags.join('')}</span>${controls}</div>`;
    })
    .join('');

  byId('roomHostHint').hidden = local || isHost;
  const readyBtn = byId<HTMLButtonElement>('readyBtn');
  readyBtn.hidden = local || !!state.remote;
  readyBtn.textContent = me?.ready ? '준비 취소' : '준비';
  byId('roomInviteBtn').hidden = !!state.remote;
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
    publishRoomState(match);
  }
}

byId('slotGrid').addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-aiact]');
  if (!button) return;
  const slot = Number(button.dataset.slot);
  if (!Number.isFinite(slot)) return;
  const match = state.solo;

  if (button.dataset.aiact === 'add') {
    if (match) applyRoomAction(match.addBot(slot));
    else net.send({ t: 'addBot', slot });
    return;
  }
  if (button.dataset.aiact === 'remove') {
    if (match) applyRoomAction(match.removeBot(slot));
    else net.send({ t: 'removeBot', slot });
  }
});

byId('roomExitBtn').addEventListener('click', () => {
  if (state.remote) {
    leaveRemoteRoom();
    return;
  }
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
  if (state.remote) {
    leaveRemoteRoom();
    return;
  }
  input.reset();
  state.practice = null;
  if (state.solo) {
    const roomId = state.solo.id;
    for (const peerId of seatsIn(roomId)) peerSeats.delete(peerId);
    hub.remove(roomId);
  }
  state.solo = null;
  state.players = [];
  state.finished = false;
  state.rankApplied = false;
  state.targetId = null;
  state.armed = null;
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
  if (state.remote) {
    addRoomChat(myDisplayName(), text);
    presence.send({ k: 'chat', from: presence.id, roomId: state.remote.roomId, name: myDisplayName(), text, ts: Date.now() });
  } else if (state.solo && state.room?.mode) {
    addRoomChat(profileStore.value.nickname || '나', text);
    if (presence.supported) {
      const match = state.solo;
      for (const peerId of seatsIn(match.id)) {
        presence.sendTo(peerId, { k: 'chat', from: presence.id, roomId: match.id, name: myDisplayName(), text, ts: Date.now() });
      }
    }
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
  if (state.room) state.mode = state.room.mode;
  state.armed = null;
  showScreen('game');
  hud.setMode(state.mode === 'item');
  hud.renderItems([], null);
  state.players = state.solo ? state.solo.views() : state.players;
  hud.renderSelf(selfView());
  if (!already) hud.addChat('', '게임 시작!', true);
  audio.unlock();
  audio.onGameStart();
  syncScene();
  updateItemTargeting();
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
  const params = new URLSearchParams(location.search);
  const override = params.get('ws') || params.get('server');
  return (override ? normalizeWsUrl(override) : '') || defaultServerUrl();
}

/**
 * Is this page served by the Node game server (or the Vite dev proxy)?
 *
 * The server injects `<meta name="nt-server" content="1">` into index.html,
 * so detection is a DOM read: no failed HTTP request and no failed WebSocket
 * handshake in the console on static hosting such as GitHub Pages.
 */
function serverLikelyAvailable(): boolean {
  const params = new URLSearchParams(location.search);
  if (params.get('ws') || params.get('server')) return true;
  if (configuredServerUrl()) return true;
  if (document.querySelector('meta[name="nt-server"]')) return true;
  // Vite dev / preview proxy /ws to the game server on :3001.
  return ['5173', '4173'].includes(location.port);
}

function renderServerStatus(extra?: string): void {
  const el = document.getElementById('serverStatus');
  if (!el) return;
  if (extra) {
    el.textContent = extra;
    return;
  }
  if (net.connected) {
    el.textContent = '온라인 서버 연결됨 · 다른 기기와 대전';
  } else {
    el.textContent = '연결 안 됨 · 서버 없이도 같은 브라우저 탭끼리 대전';
  }
}

/** Applies a server address from Settings: connect, or fall back silently. */
async function connectToServer(raw: string): Promise<void> {
  const normalized = saveServerUrl(raw);
  const field = byId<HTMLInputElement>('setServerUrl');
  field.value = normalized;
  net.disconnect();
  if (!normalized) {
    enterLocal();
    renderServerStatus('서버 연결 해제 · 서버 없이도 플레이할 수 있습니다');
    return;
  }
  renderServerStatus('서버에 연결하는 중…');
  const ok = await new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), 4000);
    net
      .connect(normalized)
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
    renderServerStatus('서버에 연결하지 못했습니다 · 서버 없이 계속 플레이합니다');
    hud.toast('서버에 연결하지 못해 로컬 모드로 계속합니다', 'bad');
    return;
  }
  enterOnline();
  net.send({ t: 'hello', protocol: 1, name: myDisplayName(), avatarId: currentAvatar(), rankIndex: myRankIndex() });
  net.send({ t: 'listRooms' });
  renderServerStatus();
  hud.toast('온라인 서버에 연결했습니다', 'good');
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

  // An explicitly configured server may be a free Render instance waking up,
  // so give it a little longer than the zero-config probe.
  const probeMs = configuredServerUrl() ? 5000 : 1500;
  const ok = await new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), probeMs);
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
  state.users = message.users ?? [];
  renderUsers();
  renderServerStatus();
  if (state.screen === 'lobby') renderRoomList();
});

net.on('users', (message) => {
  state.users = message.users;
  renderUsers();
});

net.on('lobbyChat', (message) => {
  if (message.fromId === state.selfId) return; // already shown locally
  addLobbyChat(message.name, message.text, 'chat');
  audio.chat();
});

net.on('whisper', (message) => {
  if (message.fromId === state.selfId) return; // already shown locally
  addLobbyChat(message.fromName, message.text, 'whisper', '나에게');
  audio.chat();
});

net.on('invite', (message) => {
  showInvite({
    fromId: message.fromId,
    fromName: message.fromName,
    roomId: message.roomId,
    roomName: message.roomName
  });
});

net.on('rooms', (message) => {
  state.rooms = message.rooms;
  if (state.screen === 'lobby') renderRoomList();
});

net.on('aiState', (message) => {
  state.ai.server = message.state;
  if (state.ai.open) renderAiOps();
  if (state.screen === 'lobby') renderUsers();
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
  hud.renderItems(selfView()?.slots ?? [], state.armed);

  const me = state.players.find((p) => p.id === state.selfId);
  if (me && !me.alive && !state.practice && !state.finished) showKoOverlay();
});

function handleNetEffects(events: EffectEvent[]): void {
  if (state.screen !== 'game') return;
  for (const effect of events) {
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
}

net.on('effects', (message) => handleNetEffects(message.events));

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
  renderRankResult(update, selfRow?.maxCombo ?? 0, placement, message.ranking.length);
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
  renderServerStatus('서버 연결이 끊겼습니다 · 서버 없이 계속 플레이합니다');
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
    botTier: player.bot ? aiTierForRank(player.rankIndex ?? 0) : null,
    score: player.engine.score,
    lines: player.engine.lines,
    level: player.engine.level,
    combo: player.engine.combo,
    queue: player.engine.queue,
    slots: player.engine.slots,
    connected: player.connected,
    rank: player.id === state.selfId ? selfRankName() : RANKS[Math.max(0, Math.min(12, player.rankIndex ?? 0))],
    rankIndex: player.id === state.selfId ? rankProgress(profileStore.value.rank.rp).index : (player.rankIndex ?? 0),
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
    result.ranking.map((row) => ({
      id: row.id,
      name: row.name,
      score: row.score,
      lines: row.lines,
      maxCombo: row.maxCombo
    })),
    winnerIds
  );
  renderRankResult(update, selfRow?.maxCombo ?? 0, placement, result.ranking.length);
  if (result.winnerSlots.includes(selfSlot)) audio.win();
  else audio.lose();

  if (!state.remote && presence.supported) {
    presence.send({
      k: 'finish',
      from: presence.id,
      roomId: match.id,
      winnerIds,
      ranking: result.ranking.map((row) => ({
        id: row.id,
        name: row.name,
        score: row.score,
        lines: row.lines,
        maxCombo: row.maxCombo
      }))
    });
  }

  // The room survives the match: clear the boards, keep the roster and put
  // the player back in the room screen behind the result popup.
  match.backToRoom();
  if (!state.remote) publishRoomState(match);
  state.room = match.roomState();
  state.players = [];
  state.practice = null;
  teardownArena();
  renderRoom(state.room);
  showScreen('room');
}

function showResultTable(
  ranking: Array<{ id: string; name: string; score: number; lines?: number; maxCombo?: number }>,
  winnerIds: string[]
): void {
  const overlay = byId('overlay-result');
  const wins = ranking.filter((r) => winnerIds.includes(r.id));
  const selfWon = winnerIds.includes(state.selfId);
  byId('resultTitle').textContent = selfWon ? '🏆 승리!' : '게임 종료';
  byId('resultSub').textContent = wins.length
    ? `${wins.map((w) => w.name).join(', ')} 승리`
    : '모두 탈락했습니다';
  // 줄 수 is gone from the table: the highest combo tells the story better.
  byId('resultList').innerHTML = ranking
    .map((row, index) => {
      const rank = rankLabelFor(row.id);
      const rankIdx = rankIndexFor(row.id);
      const badge = rank && rankIdx !== null ? `${rankBadgeSvg(rankIdx, 'result-rank')}<span class="tag rank">${escapeHtml(rank)}</span>` : '';
      const combo = row.maxCombo ?? 0;
      return `<div class="result-row ${winnerIds.includes(row.id) ? 'win' : ''}">
          <span class="result-who">${index + 1}. ${escapeHtml(row.name)} ${badge}</span>
          <span class="result-stats"><b>${row.score.toLocaleString()}점</b><span class="result-combo">최고 콤보 ${combo}</span></span>
        </div>`;
    })
    .join('');
  overlay.classList.add('open');
  input.reset();
}

/* ------------------------------------------------------------------ *
 * lobby social — 접속자 목록 · 대기실 채팅 · 귓속말 · 초대
 * ------------------------------------------------------------------ */

type SocialKind = 'chat' | 'mine' | 'whisper' | 'system';

function userRankIndex(user: { rankIndex?: number } | OnlineUser | PeerUser): number {
  const value = Number((user as { rankIndex?: number }).rankIndex ?? 0);
  return Math.max(0, Math.min(12, Math.floor(Number.isFinite(value) ? value : 0)));
}

function addLobbyChat(name: string, text: string, kind: SocialKind = 'chat', prefix = ''): void {
  const log = byId('lobbyChatLog');
  const line = document.createElement('div');
  line.className = `chat-line ${kind === 'whisper' ? 'whisper' : kind === 'system' ? 'system' : kind === 'mine' ? 'mine' : ''}`.trim();
  if (kind === 'system') {
    line.textContent = text;
  } else {
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = kind === 'whisper' ? `[귓속말] ${name}` : name;
    line.appendChild(who);
    line.appendChild(document.createTextNode(` ${prefix ? `${prefix} ` : ''}${text}`));
  }
  log.appendChild(line);
  while (log.children.length > 120) log.removeChild(log.firstChild!);
  log.scrollTop = log.scrollHeight;
}

/** Two tabs share one profile; the later tab gets a `2` suffix so the 접속자
 * list (and the room) can tell them apart. */
let tabAlias = '';

function myDisplayName(): string {
  return `${profileStore.value.nickname || '플레이어'}${tabAlias}`;
}

function myRankIndex(): number {
  return rankProgress(profileStore.value.rank.rp).index;
}

/** The waiting room this tab hosts (local or server), null for guests. */
function invitableRoom(): RoomState | null {
  if (state.remote) return null;
  const room = currentRoomState();
  if (!room || room.status !== 'waiting') return null;
  const host = !!state.solo || room.hostId === state.selfId;
  return host ? room : null;
}

function currentRoomState(): RoomState | null {
  if (state.remote) return state.room;
  if (state.solo) return state.solo.roomState();
  return state.room;
}

/**
 * The 접속자 list: me, the other tabs on the BroadcastChannel (or the users of
 * the online server) and the AI players who live in the AI rooms. Every row
 * carries a career record so the long-press profile popup can show it.
 */
function lobbyUsers(): OnlineUser[] {
  const base = state.users.slice();
  const extra: OnlineUser[] = net.connected ? [] : hub.aiUsers();
  const merged: OnlineUser[] = [];
  const seen = new Set<string>();
  for (const user of [...base, ...extra]) {
    const key = `${user.name}#${user.bot ? 'ai' : 'human'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(user);
  }
  return merged;
}

/** Career record for one 접속자 row (my sealed profile, peers, or AI). */
function recordForUser(user: OnlineUser): { wins: number; losses: number } {
  const me = user.id === presence.id || user.id === state.selfId;
  if (me) return { wins: profileStore.value.rank.wins, losses: profileStore.value.rank.losses };
  if (typeof user.wins === 'number' || typeof user.losses === 'number') {
    return { wins: user.wins ?? 0, losses: user.losses ?? 0 };
  }
  const seeded = hub.aiRecordFor(user.name);
  return seeded ?? { wins: 0, losses: 0 };
}

function userStatusLabel(user: OnlineUser): string {
  return USER_STATUS_LABELS[user.status] ?? (user.bot ? '방 안' : '대기중');
}

function renderUsers(): void {
  const users = lobbyUsers();
  const counter = document.getElementById('userCount');
  if (counter) counter.textContent = `${users.length}명`;
  const mode = document.getElementById('socialMode');
  if (mode) mode.textContent = net.connected ? '온라인 서버 접속자' : 'AI · 같은 브라우저 탭 자동 연결';
  const list = byId('userList');
  if (users.length === 0) {
    list.innerHTML = `<p class="muted small-text">아직 다른 접속자가 없습니다. 같은 브라우저에서 이 주소를 새 탭으로 열면 자동으로 접속자로 나타나고, 그 탭과 바로 대전할 수 있어요.</p>`;
    return;
  }
  const inviteRoom = invitableRoom();
  list.innerHTML = users
    .map((user) => {
      const idx = userRankIndex(user);
      const me = user.id === presence.id || user.id === state.selfId;
      const status = userStatusLabel(user);
      const badge = `<span class="user-rank">${rankBadgeSvg(idx, 'user-rank-icon')}${escapeHtml(RANKS[idx])}</span>`;
      const record = recordForUser(user);
      const invite =
        inviteRoom && !me && !user.bot
          ? `<button class="user-btn" data-invite-user="${escapeHtml(user.id)}" data-invite-name="${escapeHtml(user.name)}">초대</button>`
          : '';
      const whisper = user.bot
        ? ''
        : `<button class="user-btn" data-whisper-user="${escapeHtml(user.id)}" data-whisper-name="${escapeHtml(user.name)}">귓속말</button>`;
      const botTag = user.bot ? '<span class="bot-mini" aria-label="AI">AI</span>' : '';
      return `<div class="user-row ${me ? 'is-me' : ''}" data-user-row="${escapeHtml(user.id)}" data-user-name="${escapeHtml(user.name)}">
        <span class="user-avatar">${avatarSvg(user.avatarId ?? DEFAULT_AVATAR_ID)}</span>
        <span class="user-name">${escapeHtml(user.name)}${me ? ' (나)' : ''}${botTag}</span>
        ${badge}
        <span class="user-record">${record.wins}승 ${record.losses}패</span>
        <span class="status-chip ${user.status}">${status}</span>
        ${whisper}
        ${invite}
      </div>`;
    })
    .join('');
  // Keep the long-press/tap targets in sync with the fresh rows.
  renderProfilePopupFromState();
}

/* ---------------- 접속자 프로필 팝업 (long-press / tap) ---------------- */

function openProfilePopup(user: OnlineUser): void {
  state.profileUser = user;
  const idx = userRankIndex(user);
  const record = recordForUser(user);
  const games = record.wins + record.losses;
  const rate = games > 0 ? Math.round((record.wins / games) * 100) : 0;
  const me = user.id === presence.id || user.id === state.selfId;
  const box = byId('userPopup');
  box.innerHTML = `
    <div class="popup-avatar">${avatarSvg(user.avatarId ?? DEFAULT_AVATAR_ID)}</div>
    <div class="popup-body">
      <div class="popup-name">${escapeHtml(user.name)}${me ? ' <small>(나)</small>' : ''}</div>
      <div class="popup-rank">${rankBadgeSvg(idx, 'popup-rank-badge')}<b>${escapeHtml(RANKS[idx])}</b><span>Lv.${idx + 1}</span></div>
      <div class="popup-record"><b>${record.wins}승 ${record.losses}패</b><span>승률 ${rate}%</span></div>
      <div class="popup-status">${userStatusLabel(user)}${user.roomName ? ` · ${escapeHtml(user.roomName)}` : ''}</div>
      ${
        user.bot
          ? `<div class="popup-ai">🤖 AI ${typeof user.tier === 'number' ? `${user.tier}단계` : ''} · ${AI_PERSONA_ICONS[user.persona ?? 'stable']} ${AI_PERSONA_LABELS[user.persona ?? 'stable']}</div>`
          : ''
      }
    </div>`;
  byId('userPopupWhisper').hidden = !!user.bot || me;
  byId('userPopupInvite').hidden = !!user.bot || me || !invitableRoom();
  byId('overlay-user').classList.add('open');
  audio.item();
}

function closeProfilePopup(): void {
  state.profileUser = null;
  byId('overlay-user').classList.remove('open');
}

/** Re-opens the popup with the newest record when the roster updates. */
function renderProfilePopupFromState(): void {
  const user = state.profileUser;
  if (!user) return;
  const fresh = lobbyUsers().find((row) => row.id === user.id);
  if (fresh) {
    state.profileUser = fresh;
    const open = byId('overlay-user').classList.contains('open');
    if (open) openProfilePopup(fresh);
  }
}

/**
 * Long-press (450ms) on a 접속자 row opens the profile popup; a quick tap
 * does the same, so it works with a mouse and with a thumb alike. The
 * whisper/invite buttons keep their own behaviour.
 */
function bindUserRows(): void {
  const list = byId('userList');
  let timer = 0;
  let pressed: HTMLElement | null = null;
  let fired = false;

  const clear = () => {
    window.clearTimeout(timer);
    timer = 0;
    pressed = null;
    fired = false;
  };

  list.addEventListener('pointerdown', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('button')) return;
    const row = target.closest<HTMLElement>('[data-user-row]');
    if (!row) return;
    pressed = row;
    fired = false;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      fired = true;
      const user = lobbyUsers().find((u) => u.id === row.dataset.userRow);
      if (user) openProfilePopup(user);
    }, 450);
  });

  list.addEventListener('pointerup', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('button')) {
      clear();
      return;
    }
    const row = target.closest<HTMLElement>('[data-user-row]');
    if (!row || pressed !== row) {
      clear();
      return;
    }
    if (!fired) {
      const user = lobbyUsers().find((u) => u.id === row.dataset.userRow);
      if (user) openProfilePopup(user);
    }
    clear();
  });

  list.addEventListener('pointerleave', () => clear());
  list.addEventListener('pointercancel', () => clear());

  byId('userPopupClose').addEventListener('click', () => closeProfilePopup());
  byId('overlay-user').addEventListener('pointerdown', (event) => {
    if (event.target === byId('overlay-user')) closeProfilePopup();
  });
  byId('userPopupWhisper').addEventListener('click', () => {
    const user = state.profileUser;
    closeProfilePopup();
    if (user) startWhisper(user.id, user.name);
  });
  byId('userPopupInvite').addEventListener('click', () => {
    const user = state.profileUser;
    closeProfilePopup();
    if (user) inviteUser(user.id, user.name);
  });
}

function startWhisper(userId: string, name: string): void {
  state.whisperTo = { id: userId, name };
  const badge = byId('whisperBadge');
  badge.hidden = false;
  badge.innerHTML = `[귓속말] ${escapeHtml(name)} <button type="button" data-whisper-clear>✕</button>`;
  const field = byId<HTMLInputElement>('lobbyChatInput');
  field.placeholder = `${name}에게 귓속말`;
  field.focus();
}

function clearWhisper(): void {
  state.whisperTo = null;
  byId('whisperBadge').hidden = true;
  const field = byId<HTMLInputElement>('lobbyChatInput');
  field.placeholder = '메시지 · /w 닉네임 내용 = 귓속말';
}

/** Sends a lobby message (with `/w 닉네임 내용` whisper support). */
function sendLobbyChat(raw: string): void {
  const text = raw.trim();
  if (!text) return;
  const whisper = text.match(/^\/w\s+(\S+)\s+([\s\S]+)$/);
  let body = text;
  let target: { id: string; name: string } | null = state.whisperTo;
  if (whisper) {
    const [, name, rest] = whisper;
    const found = state.users.find((u) => u.name === name);
    target = found ? { id: found.id, name: found.name } : null;
    body = rest.trim();
    if (!target) {
      addLobbyChat('', `'${name}' 님을 접속자 목록에서 찾지 못했습니다.`, 'system');
      return;
    }
  }
  if (!body) return;

  if (target) {
    if (net.connected) net.send({ t: 'whisper', toId: target.id, text: body });
    else if (presence.supported) presence.whisper(target.id, target.name, body, myDisplayName());
    addLobbyChat(myDisplayName(), body, 'whisper', target.name);
    clearWhisper();
    return;
  }

  if (net.connected) net.send({ t: 'lobbyChat', text: body });
  else if (presence.supported) presence.chat(body, myDisplayName());
  addLobbyChat(myDisplayName(), body, 'mine');
}

function showInvite(invite: { fromId: string; fromName: string; roomId: string; roomName: string }): void {
  state.invite = invite;
  byId('inviteWho').textContent = `${invite.fromName} 님의 초대`;
  byId('inviteRoom').textContent = `'${invite.roomName}' 방에 함께하세요!`;
  byId('inviteBanner').hidden = false;
  audio.itemGain();
}

function hideInvite(): void {
  state.invite = null;
  byId('inviteBanner').hidden = true;
}

/** Joins a room by id — a same-browser tab room first, then the server. */
function joinRoomById(roomId: string): void {
  const peerRoom = state.peerRooms.find((room) => room.id === roomId);
  if (peerRoom && presence.supported) {
    presence.send({
      k: 'joinReq',
      from: presence.id,
      user: { name: myDisplayName(), avatarId: currentAvatar(), rankIndex: myRankIndex() },
      roomId
    });
    hud.toast('방에 연결하는 중…');
    return;
  }
  if (net.connected) {
    const match = hub.all.find((m) => m.id === roomId);
    if (match) {
      enterLocalRoom(match);
      return;
    }
    saveName();
    net.send({ t: 'hello', protocol: 1, name: myDisplayName(), avatarId: currentAvatar(), rankIndex: myRankIndex() });
    net.send({ t: 'joinRoom', roomId, name: myDisplayName(), avatarId: currentAvatar(), rankIndex: myRankIndex() });
    return;
  }
  const local = hub.join(roomId);
  if (local) enterLocalRoom(local);
}

/* ---------------- BroadcastChannel room transport ---------------- */

/** peerId -> seat inside a room this tab hosts. */
const peerSeats = new Map<string, { roomId: string; playerId: string }>();

function toSnapshots(match: LocalMatch): PlayerSnapshot[] {
  return match.room.views().map((view) => ({
    id: view.id,
    name: view.name,
    avatarId: view.avatarId,
    slot: view.slot,
    team: view.team,
    target: null,
    bot: view.bot,
    rankIndex: view.rankIndex,
    connected: true,
    engine: view.engine
  }));
}

function seatsIn(roomId: string): string[] {
  return [...peerSeats.entries()].filter(([, seat]) => seat.roomId === roomId).map(([peerId]) => peerId);
}

function publishRoomState(match: LocalMatch): void {
  if (!presence.supported) return;
  const room = match.roomState();
  presence.send({ k: 'roomState', from: presence.id, roomId: room.id, room });
}

function handlePeerJoinRequest(message: Extract<import('./presence').PresenceMessage, { k: 'joinReq' }>): void {
  const match = hub.all.find((m) => m.id === message.roomId);
  if (!match || match.status !== 'waiting') {
    presence.sendTo(message.from, {
      k: 'joinRes',
      from: presence.id,
      to: message.from,
      ok: false,
      reason: '방이 이미 시작되었거나 닫혔습니다'
    });
    return;
  }
  if (match.room.players.length >= match.room.maxPlayers) {
    presence.sendTo(message.from, {
      k: 'joinRes',
      from: presence.id,
      to: message.from,
      ok: false,
      reason: '방이 가득 찼습니다'
    });
    return;
  }
  const player = match.addHuman(message.user?.name ?? '플레이어', message.user?.avatarId, message.user?.rankIndex ?? 0);
  if (!player) {
    presence.sendTo(message.from, { k: 'joinRes', from: presence.id, to: message.from, ok: false, reason: '입장할 수 없습니다' });
    return;
  }
  peerSeats.set(message.from, { roomId: match.id, playerId: player.id });
  presence.sendTo(message.from, {
    k: 'joinRes',
    from: presence.id,
    to: message.from,
    ok: true,
    room: match.roomState(),
    selfId: player.id
  });
  publishRoomState(match);
  addRoomChat('', `${player.name} 님이 입장했습니다.`, true);
  if (state.room && state.screen === 'room') renderRoom(match.roomState());
  hud.toast(`${player.name} 님이 입장했습니다`, 'good');
}

function leavePeerRoom(peerId: string): void {
  const seat = peerSeats.get(peerId);
  if (!seat) return;
  peerSeats.delete(peerId);
  const match = hub.all.find((m) => m.id === seat.roomId);
  if (!match) return;
  const player = match.room.players.find((p) => p.id === seat.playerId);
  match.removeHuman(seat.playerId);
  if (player) addRoomChat('', `${player.name} 님이 나갔습니다.`, true);
  publishRoomState(match);
  if (state.room && state.screen === 'room') renderRoom(match.roomState());
}

function handlePeerRoomMessage(message: import('./presence').PresenceMessage): void {
  switch (message.k) {
    case 'joinRes': {
      if (message.to !== presence.id) return;
      if (!message.ok || !message.room || !message.selfId) {
        hud.toast(message.reason ?? '방에 입장할 수 없습니다', 'bad');
        return;
      }
      state.remote = { roomId: message.room.id, hostPeer: message.from, selfId: message.selfId, playing: false };
      state.solo = null;
      state.practice = null;
      state.room = message.room;
      state.selfId = message.selfId;
      state.players = [];
      state.finished = false;
      state.rankApplied = false;
      byId('roomMsg').textContent = '';
      renderRoom(message.room);
      showScreen('room');
      syncPresence();
      hud.toast(`${message.room.name} 방에 입장했습니다`, 'good');
      state.rooms = hub.list();
      renderRoomList();
      return;
    }
    case 'roomState': {
      if (!state.remote || message.roomId !== state.remote.roomId) return;
      state.room = message.room;
      if (state.screen === 'room') renderRoom(message.room);
      return;
    }
    case 'start': {
      if (!state.remote || message.roomId !== state.remote.roomId) return;
      state.remote.playing = true;
      state.room = message.room;
      state.players = [];
      state.finished = false;
      state.rankApplied = false;
      enterGame();
      return;
    }
    case 'snap': {
      if (!state.remote || message.roomId !== state.remote.roomId || state.screen !== 'game') return;
      state.players = message.players.map((player) => toView(player));
      syncScene();
      hud.renderSelf(selfView());
      hud.renderItems(selfView()?.slots ?? [], state.armed);
          return;
    }
    case 'fx': {
      if (!state.remote || message.roomId !== state.remote.roomId) return;
      handleNetEffects(message.events);
      return;
    }
    case 'finish': {
      if (!state.remote || message.roomId !== state.remote.roomId) return;
      finishRemoteMatch(message.winnerIds, message.ranking);
      return;
    }
    case 'chat': {
      if (state.remote) {
        if (message.roomId !== state.remote.roomId || message.from === presence.id) return;
        addRoomChat(message.name, message.text);
        return;
      }
      const seat = peerSeats.get(message.from);
      if (!seat || seat.roomId !== message.roomId) return;
      addRoomChat(message.name, message.text);
      for (const peerId of seatsIn(message.roomId)) {
        if (peerId !== message.from) presence.sendTo(peerId, message);
      }
      return;
    }
    case 'input': {
      const seat = peerSeats.get(message.from);
      if (!seat || seat.roomId !== message.roomId) return;
      const match = hub.all.find((m) => m.id === seat.roomId);
      match?.inputFrom(seat.playerId, message.action);
      return;
    }
    case 'item': {
      const seat = peerSeats.get(message.from);
      if (!seat || seat.roomId !== message.roomId) return;
      const match = hub.all.find((m) => m.id === seat.roomId);
      const result = match?.useItemAs(seat.playerId, message.slot);
      if (result && !result.ok && result.reason) hud.toast(result.reason, 'bad');
      return;
    }
    default:
      return;
  }
}

function finishRemoteMatch(
  winnerIds: string[],
  ranking: Array<{ id: string; name: string; score: number; lines: number; maxCombo?: number }>
): void {
  state.finished = true;
  const selfRow = ranking.find((row) => row.id === state.remote?.selfId);
  const placement = Math.max(1, ranking.findIndex((row) => row.id === state.remote?.selfId) + 1);
  // Same-browser tabs share one sealed profile, so the host tab already wrote
  // the RP change; the guest only shows the result, it never applies it twice.
  const update: RankUpdate | null = null;
  showResultTable(ranking, winnerIds);
  renderRankResult(update, selfRow?.maxCombo ?? 0, placement, ranking.length);
  if (state.remote && winnerIds.includes(state.remote.selfId)) audio.win();
  else audio.lose();
  teardownArena();
  closeKo();
  state.finished = false;
  state.rankApplied = false;
  state.players = [];
  if (state.room) {
    renderRoom(state.room);
    showScreen('room');
  }
}

/** Leaves the peer room this tab joined (guest side). */
function leaveRemoteRoom(notify = true): void {
  const remote = state.remote;
  if (!remote) return;
  if (notify && presence.supported) {
    presence.send({ k: 'leave', from: presence.id, roomId: remote.roomId });
  }
  state.remote = null;
  state.room = null;
  state.players = [];
  state.finished = false;
  state.rankApplied = false;
  state.armed = null;
  teardownArena();
  closeKo();
  byId('overlay-result').classList.remove('open');
  showScreen('lobby');
  state.rooms = hub.list();
  renderRoomList();
  syncPresence();
}

/* ---------------- presence lifecycle ---------------- */

let presenceStarted = false;

function syncPresence(): void {
  if (!presenceSupported()) return;
  const room = currentRoomState();
  if (!net.connected) {
    const self: OnlineUser = {
      id: presence.id,
      name: myDisplayName(),
      avatarId: currentAvatar(),
      rankIndex: myRankIndex(),
      status: (state.screen === 'game' ? 'playing' : state.screen === 'room' ? 'room' : 'lobby') as OnlineUser['status'],
      roomId: room?.id ?? null,
      roomName: room?.name ?? null,
      wins: profileStore.value.rank.wins,
      losses: profileStore.value.rank.losses
    };
    state.users = [self, ...state.users.filter((user) => user.id !== presence.id)];
    renderUsers();
  }
  presence.identify({
    name: myDisplayName(),
    avatarId: currentAvatar(),
    rankIndex: myRankIndex(),
    status: state.screen === 'game' ? 'playing' : state.screen === 'room' ? 'room' : 'lobby',
    roomId: room?.id ?? null,
    roomName: room?.name ?? null,
    wins: profileStore.value.rank.wins,
    losses: profileStore.value.rank.losses
  });
  presence.setRooms(hub.list());
  renderUsers();
}

function presenceSupported(): boolean {
  return presence.supported;
}

function startPresence(): void {
  if (presenceStarted) return;
  presenceStarted = true;
  presence.start({
    onUsers: (peers) => {
      if (net.connected) return;
      const room = currentRoomState();
      state.users = [
        {
          id: presence.id,
          name: myDisplayName(),
          avatarId: currentAvatar(),
          rankIndex: myRankIndex(),
          status: state.screen === 'game' ? 'playing' : state.screen === 'room' ? 'room' : 'lobby',
          roomId: room?.id ?? null,
          roomName: room?.name ?? null,
          wins: profileStore.value.rank.wins,
          losses: profileStore.value.rank.losses
        },
        ...peers.map((peer) => ({
          id: peer.peerId,
          name: peer.name,
          avatarId: peer.avatarId,
          rankIndex: peer.rankIndex,
          status: peer.status,
          roomId: peer.roomId,
          roomName: peer.roomName,
          wins: peer.wins,
          losses: peer.losses
        }))
      ];
      // Same-browser tabs share one saved profile: give this tab a suffix so
      // both appear as distinct people in the 접속자 list.
      const baseName = profileStore.value.nickname || '플레이어';
      const clash = peers.find((peer) => peer.name === baseName);
      if (clash && presence.id > clash.peerId) {
        if (tabAlias !== '2') {
          tabAlias = '2';
          window.setTimeout(() => syncPresence(), 0);
        }
      } else if (!clash && tabAlias) {
        tabAlias = '';
        window.setTimeout(() => syncPresence(), 0);
      }

      // A guest whose host tab closed goes back to the lobby.
      if (state.remote && !peers.some((peer) => peer.peerId === state.remote?.hostPeer)) {
        hud.toast('방장과의 연결이 끊겼습니다', 'bad');
        leaveRemoteRoom(false);
      }
      // A seated guest that vanished leaves its seat behind.
      for (const peerId of [...peerSeats.keys()]) {
        if (!peers.some((peer) => peer.peerId === peerId)) leavePeerRoom(peerId);
      }
      renderUsers();
    },
    onRooms: (rooms) => {
      state.peerRooms = rooms;
      if (state.local) renderRoomList();
    },
    onLobbyChat: (message) => addLobbyChat(message.name, message.text, 'chat'),
    onWhisper: (message) => {
      if (message.to !== presence.id) return;
      if (message.from === presence.id) return;
      addLobbyChat(message.fromName, message.text, 'whisper', '나에게');
      audio.chat();
    },
    onInvite: (message) =>
      showInvite({
        fromId: message.from,
        fromName: message.fromName,
        roomId: message.roomId,
        roomName: message.roomName
      }),
    onJoinRequest: (message) => handlePeerJoinRequest(message),
    onRoomMessage: (message) => {
      if (message.k === 'leave') {
        leavePeerRoom(message.from);
        return;
      }
      handlePeerRoomMessage(message);
    }
  });
  syncPresence();
}

function inviteUser(userId: string, name: string): void {
  const room = invitableRoom();
  if (!room) {
    hud.toast('초대하려면 먼저 방을 만들고 대기 중이어야 합니다', 'bad');
    return;
  }
  if (net.connected) net.send({ t: 'invite', toId: userId, roomId: room.id });
  else if (presence.supported) presence.invite(userId, myDisplayName(), room.id, room.name);
  addLobbyChat('', `${name} 님에게 초대를 보냈습니다.`, 'system');
  hud.toast(`${name} 님에게 초대를 보냈습니다`, 'good');
}

function bindSocial(): void {
  bindUserRows();
  byId('userList').addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const whisper = target.closest<HTMLElement>('[data-whisper-user]');
    if (whisper) {
      startWhisper(whisper.dataset.whisperUser ?? '', whisper.dataset.whisperName ?? '');
      return;
    }
    const invite = target.closest<HTMLElement>('[data-invite-user]');
    if (invite) {
      inviteUser(invite.dataset.inviteUser ?? '', invite.dataset.inviteName ?? '');
    }
  });

  byId('whisperBadge').addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('[data-whisper-clear]')) clearWhisper();
  });

  byId<HTMLFormElement>('lobbyChatForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const field = byId<HTMLInputElement>('lobbyChatInput');
    const value = field.value;
    field.value = '';
    sendLobbyChat(value);
    audio.unlock();
  });

  byId('inviteAccept').addEventListener('click', () => {
    const invite = state.invite;
    hideInvite();
    if (invite) joinRoomById(invite.roomId);
  });
  byId('inviteDecline').addEventListener('click', () => hideInvite());

  // Room header: quick invite popover.
  byId('roomInviteBtn').addEventListener('click', (event) => {
    event.stopPropagation();
    const list = byId('roomInviteList');
    if (!list.hidden) {
      list.hidden = true;
      return;
    }
    const candidates = state.users.filter(
      (user) => user.id !== presence.id && user.id !== state.selfId && user.status === 'lobby'
    );
    list.innerHTML = candidates.length
      ? candidates
          .map(
            (user) =>
              `<button class="invite-candidate" data-invite-user="${escapeHtml(user.id)}" data-invite-name="${escapeHtml(user.name)}">
                ${avatarSvg(user.avatarId ?? DEFAULT_AVATAR_ID)}<span>${escapeHtml(user.name)}</span><b>초대</b>
              </button>`
          )
          .join('')
      : '<p class="muted small-text">초대할 접속자가 없습니다. 같은 브라우저에서 새 탭을 열어 보세요.</p>';
    list.hidden = false;
  });
  byId('roomInviteList').addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-invite-user]');
    if (!button) return;
    inviteUser(button.dataset.inviteUser ?? '', button.dataset.inviteName ?? '');
    byId('roomInviteList').hidden = true;
  });
  document.addEventListener('pointerdown', (event) => {
    const list = byId('roomInviteList');
    if (list.hidden) return;
    const target = event.target as Element;
    if (target.closest('#roomInviteList') || target.closest('#roomInviteBtn')) return;
    list.hidden = true;
  });
}

/* ------------------------------------------------------------------ *
 * main loop
 * ------------------------------------------------------------------ */

let lastHostSnap = 0;

/**
 * The living AI rooms are simulated at 20 Hz (4 Hz while the player is in a
 * match and cannot see the lobby) so a busy lobby never costs the game its
 * frame budget. Bots only need coarse steps: they think, move and drop with
 * timers of their own.
 */
let aiAccum = 0;
const AI_WORLD_MS = 50;
const AI_WORLD_MATCH_MS = 250;

function tickAiWorld(dt: number): void {
  const step = state.screen === 'game' ? AI_WORLD_MATCH_MS : AI_WORLD_MS;
  aiAccum = Math.min(aiAccum + dt, step * 3);
  let guard = 0;
  while (aiAccum >= step && guard++ < 3) {
    aiAccum -= step;
    hub.update(step);
  }
}


/** Streams this tab's room to guest tabs (BroadcastChannel online play). */
function broadcastHostSnapshots(match: LocalMatch): void {
  if (!presence.supported || state.remote) return;
  if (seatsIn(match.id).length === 0) return;
  const now = performance.now();
  if (now - lastHostSnap < 55) return;
  lastHostSnap = now;
  presence.send({
    k: 'snap',
    from: presence.id,
    roomId: match.id,
    tick: Math.floor(now),
    players: toSnapshots(match)
  });
}

function frame(timestamp: number): void {
  const dt = state.lastTs ? Math.min(64, timestamp - state.lastTs) : 16;
  state.lastTs = timestamp;

  // The AI 운영 관리 panel pauses keyboard play while it is open.
  input.enabled = state.screen === 'game' && !state.finished && !chatOpen && !state.ai.open;
  input.update(dt);

  tickAiWorld(dt);

  if (state.remote) {
    // Guest tab: boards arrive from the host over BroadcastChannel; the local
    // engine never runs. Only the practice board (none) would tick here.
  } else if (state.solo && state.solo.status === 'playing' && !state.finished) {
    state.solo.update(dt);
    state.players = state.solo.views();
    broadcastHostSnapshots(state.solo);
    if (!state.finished && !state.solo.selfAlive && !state.solo.inPractice) showKoOverlay();
  } else if (state.practice) {
    state.practice.update(dt);
  }

  if (state.screen === 'game' && (state.solo || state.practice)) {
    state.viewTick += dt;
    if (state.viewTick > 33) {
      state.viewTick = 0;
      syncScene();
      hud.setMode(state.mode === 'item' && !state.practice);
      hud.renderSelf(selfView());
      hud.renderItems(state.practice ? [] : selfView()?.slots ?? [], state.armed);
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

let nickBusy = false;
let nickComposing = false;
let nickSubmitPending = false;

function openNicknameGate(prefill?: string): void {
  const overlay = byId('overlay-nickname');
  pendingAvatar = currentAvatar();
  renderAvatarPickers();
  overlay.classList.add('open');
  input.enabled = false;
  const field = byId<HTMLInputElement>('nickInput');
  field.value = prefill ?? profileStore.value.nickname ?? '';
  byId('nickError').hidden = true;
  const button = byId<HTMLButtonElement>('nickStartBtn');
  button.disabled = false;
  button.textContent = '닉네임으로 접속';
  window.setTimeout(() => {
    field.focus();
    field.select();
    // Keep the button above the on-screen keyboard.
    byId('nickStartBtn').scrollIntoView({ block: 'nearest' });
  }, 80);
}

function closeNicknameGate(): void {
  byId('overlay-nickname').classList.remove('open');
  // The AI 운영 관리 panel pauses keyboard play while it is open.
  input.enabled = state.screen === 'game' && !state.finished && !chatOpen && !state.ai.open;
}

/** Fills the field with a clean Korean nickname (no AI names, no duplicates). */
function autoFillNickname(): void {
  const field = byId<HTMLInputElement>('nickInput');
  field.value = generateNickname(Math.random, [
    ...hub.list().flatMap((room) => room.players.map((p) => p.name)),
    ...state.users.map((user) => user.name)
  ]);
  byId('nickError').hidden = true;
  field.focus();
  audio.itemGain();
}

async function submitNickname(): Promise<void> {
  if (nickBusy) return;
  const field = byId<HTMLInputElement>('nickInput');
  const error = byId('nickError');
  const button = byId<HTMLButtonElement>('nickStartBtn');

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
  nickBusy = true;
  button.disabled = true;
  button.textContent = '저장 중…';

  profileStore.update((p) => {
    p.nickname = value;
    p.avatarId = pendingAvatar;
    // A brand-new profile always starts at 수습사원 (createRankState).
  });
  byId<HTMLInputElement>('playerName').value = value;

  // The gate never blocks on storage: if the sealed write fails (private
  // mode, quota) the session still continues in memory.
  try {
    await profileStore.saveNow();
  } catch {
    /* in-memory session */
  }

  nickBusy = false;
  button.disabled = false;
  button.textContent = '닉네임으로 접속';
  renderProfile();
  closeNicknameGate();
  syncPresence();
  audio.win();
  hud.toast(`'${value}' 닉네임으로 접속했습니다`, 'good');
  addLobbyChat('', `'${value}' 닉네임으로 접속했습니다.`, 'system');
  byId('gameStartBtn').focus({ preventScroll: true });
}

function bindNicknameGate(): void {
  const field = byId<HTMLInputElement>('nickInput');
  const form = byId<HTMLFormElement>('nickForm');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (nickComposing) {
      nickSubmitPending = true;
      return;
    }
    void submitNickname();
  });
  byId('nickAutoBtn').addEventListener('click', () => autoFillNickname());
  field.addEventListener('compositionstart', () => {
    nickComposing = true;
  });
  field.addEventListener('compositionend', () => {
    nickComposing = false;
    if (nickSubmitPending) {
      nickSubmitPending = false;
      void submitNickname();
    }
  });
  field.addEventListener('keydown', (event) => {
    // Korean IME: Enter confirms the composition first, so never submit on a
    // half-composed syllable.
    if (event.key === 'Enter') {
      if (nickComposing || event.isComposing) {
        nickSubmitPending = true;
        return;
      }
      event.preventDefault();
      void submitNickname();
    }
  });
  field.addEventListener('input', () => {
    byId('nickError').hidden = true;
  });
  const change = document.getElementById('changeNickBtn');
  change?.addEventListener('click', () => {
    closeSettings();
    openNicknameGate(profileStore.value.nickname);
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
  profileStore.subscribe(() => {
    renderProfile();
    syncPresence();
  });

  byId<HTMLInputElement>('playerName').value = profileStore.value.nickname;

  bindSettings();
  bindNicknameGate();
  bindAvatarPickers();
  bindKoOverlay();
  bindSocial();
  bindAiOps();
  syncTouchUi();
  applySettings();
  renderProfile();
  startPresence();

  // Local engine first: the lobby is usable immediately even on GitHub Pages.
  enterLocal();
  // The AI world keeps opening/playing rooms: refresh the lobby rows twice a
  // second in local mode so the 방 목록 and 접속자 list stay live.
  window.setInterval(() => {
    if (!state.local || net.connected) return;
    if (state.screen === 'lobby') {
      state.rooms = hub.list();
      renderRoomList();
      renderUsers();
    } else if (state.ai.open) {
      renderAiOps();
    }
  }, 2000);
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
      touchInset,
      self: (() => {
        const view = state.players.find((p) => p.id === state.selfId);
        return view
          ? { id: view.id, slot: view.slot, score: view.score, lines: view.lines, active: view.active, board: view.board, alive: view.alive }
          : null;
      })()
    };
  },
  configurable: true
});

/* Scoring / AI hooks for headless verification (pure functions, no state). */
Object.defineProperty(window, '__ntScore', {
  value: (lines: number, streak = 0) => evaluateClear(lines, streak),
  configurable: true
});
Object.defineProperty(window, '__ntAiTier', {
  value: (rankIndex: number) => aiTierForRank(rankIndex),
  configurable: true
});

/* Debug hook for headless verification (no gameplay effect). */
Object.defineProperty(window, '__ntDebug', {
  value: () => ({
    screen: state.screen,
    selfId: state.selfId,
    mode: state.mode,
    armed: state.armed,
    remote: state.remote,
    roomId: state.room?.id ?? null,
    hostId: state.room?.hostId ?? null,
    users: lobbyUsers().map((u) => ({
      id: u.id,
      name: u.name,
      status: u.status,
      bot: !!u.bot,
      wins: u.wins,
      losses: u.losses
    })),
    rows: lobbyUsers().length,
    enemies: enemyViews().map((p, index) => ({ number: index + 1, id: p.id, name: p.name, slot: p.slot })),
    slots: selfView()?.slots ?? [],
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      slot: p.slot,
      score: p.score,
      lines: p.lines,
      combo: p.combo,
      alive: p.alive,
      rank: p.rank,
      active: p.active,
      bot: !!p.bot,
      tier: p.botTier ?? null,
      blocks: p.board.join('').split('').filter((ch) => ch !== '.').length
    })),
    peerRooms: state.peerRooms.map((r) => ({ id: r.id, name: r.name, status: r.status, playerCount: r.playerCount })),
    aiRooms: hub.list().length,
    ai: (() => {
      const snapshot = state.ai.server ?? (net.connected ? null : hub.aiState());
      return snapshot
        ? {
            source: net.connected ? 'server' : 'local',
            autoCreate: snapshot.autoCreate,
            targetRooms: snapshot.targetRooms,
            targetWaiting: snapshot.targetWaiting,
            activeRooms: snapshot.activeRooms,
            waitingAi: snapshot.waitingAi,
            rooms: snapshot.rooms.map((r) => ({ id: r.id, name: r.name, status: r.status, players: r.playerCount })),
            characters: snapshot.characters.map((c) => ({ name: c.name, tier: c.tier, persona: c.persona, status: c.status, wins: c.wins, losses: c.losses }))
          }
        : null;
    })(),
    aiPanelOpen: state.ai.open,
    presence: presence.supported
  }),
  configurable: true
});

/**
 * Headless verification hook: seeds the item queue of a live local item match
 * so the targeting flows (self item fires at once, attack item arms and fires
 * on the chosen board) can be checked without playing dozens of lines.
 * It only touches the local practice-of-one match, never an online game.
 */
/**
 * Headless verification hook: knocks the bots out of a live local match so the
 * post-match result table can be inspected without playing a whole game.
 * Local matches only; online rooms are untouched.
 */
Object.defineProperty(window, '__ntForceFinish', {
  value: () => {
    const match = state.solo;
    if (!match || match.status !== 'playing') return false;
    for (const player of match.room.players) {
      if (player.id === match.selfId) continue;
      if (player.engine) player.engine.alive = false;
    }
    return true;
  },
  configurable: true
});

Object.defineProperty(window, '__ntGrantItems', {
  value: (codes: string[]) => {
    if (!state.solo || state.solo.status !== 'playing' || state.mode !== 'item') return false;
    const engine = state.solo.room.players.find((p) => p.id === state.solo?.selfId)?.engine;
    if (!engine) return false;
    engine.items = codes.filter((code) => typeof code === 'string') as ItemCode[];
    return true;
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
