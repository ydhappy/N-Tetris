import type { ItemCode } from '@ntetris/core';

/**
 * Hand-drawn SVG artwork shared by the item bar, the manual and the rank card.
 * No external images or icon fonts: every glyph is a few paths that scale
 * crisply on any DPI (and on GitHub Pages with no extra requests).
 */

export const ITEM_ICONS: Record<ItemCode, string> = {
  '+': `<svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="M16 4v14M11 13l5 5 5-5"/>
    <rect x="5" y="23" width="6" height="5" rx="1"/>
    <rect x="13" y="23" width="6" height="5" rx="1"/>
    <rect x="21" y="23" width="6" height="5" rx="1"/>
  </svg>`,
  C: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="M16 28V14M11 19l5-5 5 5"/>
    <rect x="5" y="5" width="6" height="5" rx="1"/>
    <rect x="13" y="5" width="6" height="5" rx="1"/>
    <rect x="21" y="5" width="6" height="5" rx="1"/>
    <path d="M5 27h22" stroke-dasharray="3 3"/>
  </svg>`,
  B: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="14" cy="19" r="9"/>
    <path d="M19 11c2-3 5-4 8-3M25 5l2 2M27 9l2-1"/>
    <path d="M10 19h8M14 15v8"/>
  </svg>`,
  R: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <rect x="5" y="5" width="9" height="9" rx="1"/>
    <rect x="18" y="5" width="9" height="9" rx="1" stroke-dasharray="3 3"/>
    <rect x="5" y="18" width="9" height="9" rx="1" stroke-dasharray="3 3"/>
    <rect x="18" y="18" width="9" height="9" rx="1"/>
    <path d="M21 9.5h3M22.5 8v3M8.5 22.5h3M9 27l2-2"/>
  </svg>`,
  G: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <rect x="6" y="4" width="7" height="6" rx="1"/>
    <rect x="19" y="4" width="7" height="6" rx="1"/>
    <path d="M16 12v9M11 16l5 5 5-5"/>
    <rect x="6" y="24" width="20" height="5" rx="1"/>
  </svg>`,
  Q: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="M4 25l4-5 4 5 4-5 4 5 4-5 4 5"/>
    <rect x="7" y="8" width="6" height="6" rx="1" transform="rotate(-12 10 11)"/>
    <rect x="19" y="6" width="6" height="6" rx="1" transform="rotate(14 22 9)"/>
    <path d="M9 18l2-1M22 17l2 1"/>
  </svg>`,
  S: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <rect x="3" y="6" width="9" height="20" rx="2"/>
    <rect x="20" y="6" width="9" height="20" rx="2"/>
    <path d="M13 12h7M17 9l3 3-3 3"/>
    <path d="M19 21h-7M15 18l-3 3 3 3"/>
  </svg>`,
  X: `<svg viewBox="0 0 32 32" aria-hidden="true">
    <path d="M16 3l2.6 7.4L26 13l-7.4 2.6L16 23l-2.6-7.4L6 13l7.4-2.6z"/>
    <path d="M25 22l1.2 3.3L29.5 27l-3.3 1.2L25 31l-1.2-2.8L20.5 27l3.3-1.7z"/>
    <path d="M6 22h4M8 20v4"/>
  </svg>`
};

/** Item icon markup for any surface (item bar, codex, manual). */
export function itemIcon(code: ItemCode, className = ''): string {
  return `<span class="item-svg ${className}" data-code="${code}">${ITEM_ICONS[code]}</span>`;
}

/* ------------------------------------------------------------------ *
 * company rank badges (수습사원 → 회장)
 * ------------------------------------------------------------------ */

interface RankTier {
  metal: [string, string, string];
  chevrons: number;
  star: boolean;
  crown: boolean;
}

/** 13 ranks: gray trainee → bronze → silver → gold → platinum → ruby. */
const RANK_TIERS: RankTier[] = [
  { metal: ['#9aa6b8', '#6b7686', '#3d4552'], chevrons: 1, star: false, crown: false },
  { metal: ['#c89a6a', '#a4713d', '#6d4a22'], chevrons: 1, star: false, crown: false },
  { metal: ['#d8b483', '#b07f4b', '#7a5429'], chevrons: 1, star: false, crown: false },
  { metal: ['#d7e2f0', '#9fb2ca', '#64748b'], chevrons: 2, star: false, crown: false },
  { metal: ['#e6eefc', '#b4c6e0', '#7386a3'], chevrons: 2, star: false, crown: false },
  { metal: ['#f2f7ff', '#c3d4ea', '#7f93b2'], chevrons: 2, star: false, crown: false },
  { metal: ['#ffe9a3', '#e0b04a', '#8a6417'], chevrons: 3, star: false, crown: false },
  { metal: ['#ffe27a', '#d99b1c', '#7d5608'], chevrons: 3, star: false, crown: false },
  { metal: ['#ffd447', '#c98d0c', '#6f4a04'], chevrons: 3, star: true, crown: false },
  { metal: ['#9ff3ff', '#4cc3dd', '#1d6f86'], chevrons: 3, star: true, crown: false },
  { metal: ['#ffd6e7', '#e076a6', '#8c3560'], chevrons: 3, star: true, crown: false },
  { metal: ['#ffc2ac', '#f07a4d', '#8f3517'], chevrons: 3, star: false, crown: true },
  { metal: ['#ffe08a', '#f2542d', '#8f1d12'], chevrons: 3, star: false, crown: true }
];

/**
 * A glossy shield badge with 1–3 chevrons and a star at the top ranks, drawn
 * with a linear gradient so it reads as metal in the lobby and the manual.
 */
export function rankBadgeSvg(index: number, className = ''): string {
  const safe = Math.max(0, Math.min(RANK_TIERS.length - 1, Math.floor(index)));
  const tier = RANK_TIERS[safe];
  const id = `rank-metal-${safe}`;
  const [light, mid, dark] = tier.metal;

  let marks = '';
  for (let i = 0; i < tier.chevrons; i++) {
    const y = 31 - i * 6;
    marks += `<path d="M12 ${y} L20 ${y - 6} L28 ${y}" fill="none" stroke="${dark}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>`;
    marks += `<path d="M12 ${y - 1} L20 ${y - 7} L28 ${y - 1}" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>`;
  }
  if (tier.star) {
    marks += `<path d="M20 9.5l1.7 3.6 3.9.5-2.9 2.7.8 3.9-3.5-2-3.5 2 .8-3.9-2.9-2.7 3.9-.5z" fill="#fff8d6" stroke="${dark}" stroke-width="1"/>`;
  }
  if (tier.crown) {
    marks += `<path d="M12 14.5l2.4-5 2.6 3 2.6-3 2.4 5z" fill="#fff3b0" stroke="${dark}" stroke-width="1.2" stroke-linejoin="round"/>`;
    marks += `<path d="M12 14.5h16" stroke="${dark}" stroke-width="1.6" stroke-linecap="round"/>`;
  }

  return `<svg viewBox="0 0 40 44" class="rank-svg ${className}" aria-hidden="true">
    <defs>
      <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${light}"/>
        <stop offset="52%" stop-color="${mid}"/>
        <stop offset="100%" stop-color="${dark}"/>
      </linearGradient>
    </defs>
    <path d="M20 2 L36.5 8.2 V21.5 C36.5 31.2 29.4 38.2 20 42 C10.6 38.2 3.5 31.2 3.5 21.5 V8.2 Z"
      fill="url(#${id})" stroke="${dark}" stroke-width="1.6"/>
    <path d="M20 5.6 L33.4 10.6 V21.2 C33.4 29.3 27.5 35.1 20 38.4 C12.5 35.1 6.6 29.3 6.6 21.2 V10.6 Z"
      fill="none" stroke="#ffffff" stroke-width="1.2" opacity="0.45"/>
    ${marks}
  </svg>`;
}
