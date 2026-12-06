/**
 * Player identity rules shared by the browser client and the Node server:
 *
 *  - the eight pixel mini-characters (`avatarId`) every player and AI wears,
 *  - the curated pool of 50 Korean AI nicknames (reserved for bots only),
 *  - nickname validation (length, characters, reserved AI names),
 *  - clean Korean nickname generation for the first-visit login.
 *
 * Both surfaces must agree, otherwise a name the client accepts would be
 * refused by the server (or a human could pass as a bot).
 */

/* ------------------------------------------------------------------ *
 * mini-characters
 * ------------------------------------------------------------------ */

/** The eight pixel avatars, in picker order. */
export const AVATAR_IDS = ['slime', 'cat', 'robot', 'ghost', 'frog', 'fox', 'star', 'dino'] as const;

export type AvatarId = (typeof AVATAR_IDS)[number];

export const DEFAULT_AVATAR_ID: AvatarId = 'slime';

export function isAvatarId(value: unknown): value is AvatarId {
  return typeof value === 'string' && (AVATAR_IDS as readonly string[]).includes(value);
}

/* ------------------------------------------------------------------ *
 * AI nickname pool (50, humans may not use these)
 * ------------------------------------------------------------------ */

/** 50 distinct Korean AI nicknames — classic arcade friendly, 2~3 syllables. */
export const AI_NICKNAMES: readonly string[] = [
  '네오', '루나', '제트', '코코', '버디',
  '하루', '소라', '미르', '단비', '레오',
  '모카', '치치', '보라', '나비', '세라',
  '유키', '리오', '토리', '아라', '도토',
  '콩이', '별이', '달래', '솔이', '바람',
  '구름', '번개', '파도', '이슬', '노을',
  '초코', '라떼', '젤리', '푸딩', '마카',
  '와플', '감자', '옥수', '고구', '밤톨',
  '도깨', '해치', '용용', '펭이', '곰돌',
  '여우', '토깽', '다람', '부엉', '고래'
] as const;

/** Case/space tolerant comparison key for a nickname or AI name. */
export function normalizeNickname(name: string): string {
  return name.trim().toLowerCase().replace(/[\s\u200b\u200c\u200d\ufeff]/g, '');
}

/** True when a human may NOT take this nickname because an AI uses it. */
export function isAiNickname(name: string): boolean {
  const key = normalizeNickname(name);
  if (!key) return false;
  return AI_NICKNAMES.some((ai) => normalizeNickname(ai) === key);
}

export interface AiIdentity {
  name: string;
  avatarId: AvatarId;
}

/** Deterministic identity for the n-th AI name in the pool. */
export function aiIdentityAt(index: number): AiIdentity {
  const size = AI_NICKNAMES.length;
  const i = ((Math.floor(index) % size) + size) % size;
  return { name: AI_NICKNAMES[i], avatarId: AVATAR_IDS[i % AVATAR_IDS.length] };
}

/**
 * Picks the first AI identity whose nickname is not already used by the room.
 * `offset` rotates the start so repeated additions do not always begin at 네오.
 * When all 50 names are taken (never in a 6-seat room) a numbered variant is
 * produced so a bot can always be added.
 */
export function pickAiIdentity(usedNames: Iterable<string>, offset = 0): AiIdentity {
  const used = new Set<string>();
  for (const name of usedNames) used.add(normalizeNickname(name));

  for (let step = 0; step < AI_NICKNAMES.length; step++) {
    const identity = aiIdentityAt(offset + step);
    if (!used.has(normalizeNickname(identity.name))) return identity;
  }

  const base = aiIdentityAt(offset);
  let suffix = 2;
  let name = `${base.name}${suffix}`;
  while (used.has(normalizeNickname(name))) name = `${base.name}${++suffix}`;
  return { name, avatarId: base.avatarId };
}

/* ------------------------------------------------------------------ *
 * nickname rules
 * ------------------------------------------------------------------ */

const NICK_MIN = 1;
const NICK_MAX = 14;
/**
 * Letters, digits, Hangul (syllables and jamo), spaces and the punctuation
 * people actually type in a nickname. Control characters, emoji and markup
 * brackets stay out; names are HTML-escaped when rendered anyway.
 */
export const NICKNAME_PATTERN = /^[0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ_\-.~!?· ]+$/;

export const AI_NAME_ERROR = 'AI가 사용하는 닉네임입니다. 다른 닉네임을 선택해 주세요.';

export type NicknameCheck =
  | { ok: true; value: string }
  | { ok: false; message: string };

/**
 * Validates a human nickname. Empty input is only allowed when
 * `allowEmpty` is set (the first-visit gate auto-generates then).
 */
export function validateNickname(raw: string, options: { allowEmpty?: boolean } = {}): NicknameCheck {
  // Collapse repeated spaces and trim so "예링  짱" becomes "예링 짱".
  const value = (raw ?? '').replace(/[\u200b\u200c\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  if (!value) {
    return options.allowEmpty
      ? { ok: true, value: '' }
      : { ok: false, message: '닉네임을 입력해 주세요.' };
  }
  if ([...value].length < NICK_MIN) return { ok: false, message: '닉네임을 한 글자 이상 입력해 주세요.' };
  if ([...value].length > NICK_MAX) return { ok: false, message: '닉네임은 14자 이하여야 합니다.' };
  if (!NICKNAME_PATTERN.test(value)) {
    return { ok: false, message: '한글, 영문, 숫자, 공백, 밑줄(_), 하이픈(-)만 사용할 수 있습니다.' };
  }
  if (isAiNickname(value)) {
    return { ok: false, message: `${AI_NAME_ERROR} (예: ${value}7)` };
  }
  return { ok: true, value };
}

/**
 * Bot company rank (0 = 수습사원 .. 12 = 회장) for a newly added AI. Ranks are
 * handed out in a shuffled ladder so one room shows a spread of strengths.
 */
const BOT_RANK_ORDER = [2, 6, 1, 9, 4, 12, 7, 0, 10, 5, 3, 11, 8];

export function pickBotRank(usedRanks: Iterable<number> = [], offset = 0): number {
  const used = new Set<number>();
  for (const rank of usedRanks) used.add(rank);
  for (let step = 0; step < BOT_RANK_ORDER.length; step++) {
    const rank = BOT_RANK_ORDER[(offset + step) % BOT_RANK_ORDER.length];
    if (!used.has(rank)) return rank;
  }
  return BOT_RANK_ORDER[offset % BOT_RANK_ORDER.length];
}

/* ------------------------------------------------------------------ *
 * auto generated nicknames
 * ------------------------------------------------------------------ */

const NAME_HEAD = [
  '번개', '파도', '별빛', '구름', '바람', '노을', '이슬', '달빛', '솔잎', '불꽃',
  '무지개', '은하', '새벽', '한낮', '바다', '숲속', '눈송이', '단풍', '천둥', '하늘'
];

const NAME_TAIL = [
  '블록', '러너', '테티', '캡틴', '마스터', '킹', '스타', '퀸', '조이', '버스터',
  '드롭', '라인', '픽셀', '아케이드', '네온', '코인'
];

/**
 * Generates a clean Korean nickname such as `번개블록37`. `random` is
 * injectable so tests are deterministic; `used` keeps room rosters unique.
 */
export function generateNickname(random: () => number = Math.random, used: Iterable<string> = []): string {
  const taken = new Set<string>();
  for (const name of used) taken.add(normalizeNickname(name));

  for (let attempt = 0; attempt < 80; attempt++) {
    const head = NAME_HEAD[Math.floor(random() * NAME_HEAD.length) % NAME_HEAD.length];
    const tail = NAME_TAIL[Math.floor(random() * NAME_TAIL.length) % NAME_TAIL.length];
    const digits = String(1 + Math.floor(random() * 99)).padStart(2, '0');
    const candidate = `${head}${tail}${digits}`;
    if (candidate.length > NICK_MAX) continue;
    if (taken.has(normalizeNickname(candidate))) continue;
    if (isAiNickname(candidate)) continue;
    return candidate;
  }

  // Extremely unlikely fallback: a short readable name that always validates.
  let n = 1;
  let fallback = '테트리스';
  while (taken.has(normalizeNickname(`${fallback}${n}`))) n++;
  fallback = `${fallback}${n}`.slice(0, NICK_MAX);
  return fallback;
}
