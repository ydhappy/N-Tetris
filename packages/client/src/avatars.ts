import { AVATAR_IDS, DEFAULT_AVATAR_ID, isAvatarId, type AvatarId } from '@ntetris/core';

/**
 * Eight pixel mini-characters drawn as 10x10 colour grids.
 *
 * The same grid feeds two renderers so a player looks identical everywhere:
 *  - `avatarSvg` draws inline SVG for the DOM (lobby, room, picker, settings),
 *  - `AVATAR_PIXELS` / `avatarColor` let the Phaser arena paint the same pixels
 *    straight onto its canvas (crisp, no textures to load).
 *
 * Palette keys: a = main, b = shade, c = highlight, e = eye, w = white,
 * m = mouth/cheek, `.` = transparent.
 */

interface AvatarArt {
  label: string;
  colors: Record<string, string>;
  pixels: string[];
}

const ART: Record<AvatarId, AvatarArt> = {
  slime: {
    label: '슬라임',
    colors: { a: '#48d3ff', b: '#1f8bb8', c: '#b8f2ff', e: '#08111f', m: '#0a2b3d' },
    pixels: [
      '..........',
      '...aaaa...',
      '..aaaaaa..',
      '.aaaaacaa.',
      'aaaaaaaaaa',
      'aaeaaaaeaa',
      'aaeaaaaeaa',
      'aaaaaaaaaa',
      '.aammmmaa.',
      '..aammaa..'
    ]
  },
  cat: {
    label: '고양이',
    colors: { a: '#ffb03a', b: '#d07a12', c: '#ffe0a8', e: '#20180a', w: '#fff6e6', m: '#ff7d9c' },
    pixels: [
      '..a....a..',
      '..aa..aa..',
      '..accaaa..',
      '.acaaaaaa.',
      'aaeaaaaeaa',
      'aaaaaaaaaa',
      'aaaaaamaaa',
      '.aawwwaaa.',
      '..aaaaaa..',
      '...aaaa...'
    ]
  },
  robot: {
    label: '로봇',
    colors: { a: '#8fb4e8', b: '#5d7fb8', c: '#dce9ff', e: '#ff5470', m: '#20304f' },
    pixels: [
      '....cc....',
      '....bb....',
      '..aaaaaa..',
      '.acccccaa.',
      '.aceeeea..',
      '.aaaaaaaa.',
      '.aaammmaa.',
      '.aaaaaaaa.',
      '..a.aa.a..',
      '..b....b..'
    ]
  },
  ghost: {
    label: '유령',
    colors: { a: '#f2f6ff', b: '#b9c6e6', c: '#ffffff', e: '#3a2a63', m: '#ff8fb2' },
    pixels: [
      '...aaaa...',
      '..aaaaaa..',
      '.aaaaaaaa.',
      '.aaccccaa.',
      '.aaeaaaea.',
      '.aaeaaaea.',
      '.aaaaaaaa.',
      '.aammmmaa.',
      '.aaaaaaaa.',
      '.a.a.a.a.a'
    ]
  },
  frog: {
    label: '개구리',
    colors: { a: '#59d76b', b: '#2c9a41', c: '#c9ffb8', e: '#0b2410', w: '#ffffff', m: '#1d5c2a' },
    pixels: [
      '.aa....aa.',
      'aeea..aeea',
      'aeea..aeea',
      '.aaaaaaaa.',
      'accccccca.',
      'aaaaaaaaaa',
      'aaammmmaaa',
      '.aaaaaaaa.',
      '..a....a..',
      '..........'
    ]
  },
  fox: {
    label: '여우',
    colors: { a: '#ff7a45', b: '#c94a1c', c: '#ffd0b0', e: '#2a0d05', w: '#fff2e2', m: '#3a1206' },
    pixels: [
      'aa......aa',
      'aaa....aaa',
      'acaaaaaaca',
      'aaeaaaaeaa',
      'aaaaaaaaaa',
      'aaaaaawaaa',
      '.aaawmmaa.',
      '.aaammaa..',
      '..aaaaa...',
      '..........'
    ]
  },
  star: {
    label: '별',
    colors: { a: '#ffd447', b: '#e0a112', c: '#fff3b0', e: '#3a2a04', m: '#7a5205' },
    pixels: [
      '....aa....',
      '...aaaa...',
      'aaaaaaaaaa',
      '.aaeaaaea.',
      '..aaaaaa..',
      '..aaaaaa..',
      '.aaaaaaaa.',
      '.aa.aa.aa.',
      '..a....a..',
      '..........'
    ]
  },
  dino: {
    label: '공룡',
    colors: { a: '#7bd94a', b: '#3f8f22', c: '#c8ff9e', e: '#12240a', m: '#264f14' },
    pixels: [
      '....aaaa..',
      '...aaaaea.',
      '...aaaaaa.',
      '...aaaaaaa',
      'aaaaaaaa..',
      'acaaaaaa..',
      '.aaaaaa...',
      '..aaaa....',
      '..a..a....',
      '..b..b....'
    ]
  }
};

export const AVATAR_OPTIONS: ReadonlyArray<{ id: AvatarId; label: string }> = AVATAR_IDS.map((id) => ({
  id,
  label: ART[id].label
}));

export function avatarLabel(id: AvatarId): string {
  return ART[id].label;
}

export function avatarPixels(id: AvatarId): string[] {
  return ART[id].pixels;
}

export function avatarColor(id: AvatarId, key: string): string | null {
  return ART[id].colors[key] ?? null;
}

/** Inline SVG of one mini-character, safe for `innerHTML`. */
export function avatarSvg(id: AvatarId, className = ''): string {
  const safe: AvatarId = isAvatarId(id) ? id : DEFAULT_AVATAR_ID;
  const art = ART[safe];
  let rects = '';

  art.pixels.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const key = row[x];
      if (key === '.') {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < row.length && row[x + run] === key) run++;
      const color = art.colors[key];
      if (color) {
        rects += `<rect x="${x}" y="${y}" width="${run}" height="1" fill="${color}"/>`;
      }
      x += run;
    }
  });

  return `<svg class="avatar-svg ${className}" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

/** `<span>` wrapper used wherever a nickname is shown in the DOM. */
export function avatarBadge(id: AvatarId, className = ''): string {
  return `<span class="avatar-badge ${className}" data-avatar="${id}">${avatarSvg(id, 'avatar-pixel')}</span>`;
}

/* ------------------------------------------------------------------ *
 * picker markup
 * ------------------------------------------------------------------ */

export interface AvatarPickerOptions {
  selected: AvatarId;
  /** Data attribute name used by the click handler (default `avatar`). */
  dataAttr?: string;
  className?: string;
}

export function avatarPickerHtml(options: AvatarPickerOptions): string {
  const { selected } = options;
  const attr = options.dataAttr ?? 'avatar';
  return AVATAR_IDS.map((id) => {
    const on = id === selected;
    return `<button type="button" class="avatar-card ${on ? 'is-selected' : ''} ${options.className ?? ''}" data-${attr}="${id}" role="radio" aria-checked="${on}" aria-label="${ART[id].label}" title="${ART[id].label}">
      ${avatarSvg(id, 'avatar-face')}
      <span class="avatar-name">${ART[id].label}</span>
    </button>`;
  }).join('');
}
