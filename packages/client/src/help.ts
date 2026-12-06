import {
  ITEMS,
  ITEM_CODES,
  MAX_ITEMS,
  RANKS,
  RANK_THRESHOLDS,
  attackTableRows,
  type ItemCode
} from '@ntetris/core';

/**
 * In-game 도움말 (게임 방법 / 아이템 도감 / 조작키).
 *
 * Everything is generated from the shared core data (ITEMS, RANKS, attack
 * table) so the guide can never drift away from the rules the engine runs.
 * The item icons are hand-drawn inline SVG — no external images or icon fonts.
 */

const ICONS: Record<ItemCode, string> = {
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
    <path d="M21 9.5l3 0M22.5 8v3M8.5 22.5h3M9 27l2-2"/>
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

const KIND_LABEL: Record<string, string> = {
  positive: '내 필드 강화',
  negative: '상대 공격',
  neutral: '특수'
};

const KIND_TARGET: Record<string, string> = {
  positive: '나에게 사용',
  negative: '상대에게 사용',
  neutral: '나 / 상대'
};

const RULES = `
<section class="help-section">
  <h3>목표</h3>
  <p>블록을 쌓아 줄을 지우며 마지막까지 살아남으면 승리합니다. 개인전은 최후 1명, 팀전은 마지막까지 남은 팀이 이깁니다. 빈 자리는 AI가 채웁니다.</p>

  <h3>줄 클리어 점수</h3>
  <table class="help-table">
    <thead><tr><th>클리어</th><th>점수</th><th>공격</th></tr></thead>
    <tbody>
      ${attackTableRows()
        .map(
          (row, index) =>
            `<tr><td>${row.label}</td><td>${[0, 100, 300, 500, 800][index].toLocaleString()}점</td><td>${
              row.attack > 0 ? `${row.attack}줄` : '없음'
            }</td></tr>`
        )
        .join('')}
    </tbody>
  </table>
  <p class="help-note">점수는 현재 레벨을 곱합니다. 레벨은 10줄마다 1씩 오릅니다. 소프트 드롭은 칸당 1점, 하드 드롭은 칸당 2점입니다.</p>

  <h3>공격 규칙</h3>
  <p><b>3줄을 지우면 방해 줄 1줄, 4줄(테트리스)을 지우면 3줄</b>을 상대에게 보냅니다. 받은 방해 줄은 내 공격으로 먼저 상쇄되고, 남은 양만 다음 블록이 고정될 때 내 필드에 올라옵니다. 상쇄되지 않은 대기 줄은 보드 옆 게이지로 보입니다.</p>

  <h3>아이템전</h3>
  <p>줄을 지우면 그 줄에 박혀 있던 아이템을 얻습니다. 아이템은 최대 ${MAX_ITEMS}칸까지 쌓이고, 항상 <b>가장 왼쪽(가장 오래된) 아이템</b>부터 사용합니다. <kbd>1</kbd>~<kbd>6</kbd> 또는 화면의 번호 알약을 눌러 그 번호 플레이어에게 사용하세요. 아이템은 버릴 수 없습니다.</p>

  <h3>직급 (RP)</h3>
  <p>경기 결과로 RP(승점)가 오르내리고 문턱을 넘으면 자동으로 승급·강등됩니다. 시작 직급은 <b>수습사원</b>입니다.</p>
  <div class="rank-ladder">
    ${RANKS.map(
      (name, index) =>
        `<span class="ladder-step${index === 0 ? ' first' : ''}">${name}<small>${RANK_THRESHOLDS[index].toLocaleString()}</small></span>`
    ).join('')}
  </div>
  <p class="help-note">승리 +22 RP (줄 수 보너스 최대 +16, 1위 +8, 4인 이상 +4) · 패배 -12 ~ -16 RP.</p>

  <h3>탈락 후 연습게임</h3>
  <p>탈락해도 매치가 끝날 때까지 개인 연습 보드로 계속 플레이할 수 있습니다. 연습 중에는 아이템이 누구에게도 적용되지 않고 결과에도 반영되지 않습니다.</p>

  <h3>클래식 규칙</h3>
  <ul class="help-list">
    <li><b>홀드(보관) 없음</b> — 넷마블 테트리스에는 보관 기능이 없습니다.</li>
    <li><b>버리기 없음</b> — 아이템은 사용할 때까지 큐에 남습니다.</li>
    <li><b>T-스핀 · Back-to-Back 보너스 없음</b> — 점수와 공격은 오직 지운 줄 수로만 정해집니다.</li>
    <li>콤보는 화면 표시용이며 추가 점수·공격이 없습니다.</li>
  </ul>
</section>`;

const ITEMS_HTML = `
<section class="help-section">
  <h3>아이템 도감 · ${ITEM_CODES.length}종</h3>
  <p>줄 클리어로 획득하고 가장 왼쪽부터 사용합니다. 초록은 내 필드에 이로운 효과, 빨강은 상대를 공격하는 효과입니다.</p>
  <div class="item-codex">
    ${ITEM_CODES.map((code) => {
      const item = ITEMS[code];
      return `<article class="codex-card ${item.kind}">
        <div class="codex-icon ${item.kind}">${ICONS[code]}</div>
        <div class="codex-text">
          <div class="codex-head">
            <b>${item.name}</b>
            <span class="codex-code">${code}</span>
          </div>
          <span class="codex-kind ${item.kind}">${KIND_LABEL[item.kind]} · ${KIND_TARGET[item.kind]}</span>
          <p>${item.desc}</p>
        </div>
      </article>`;
    }).join('')}
  </div>
</section>`;

const KEYS_HTML = `
<section class="help-section">
  <h3>키보드</h3>
  <table class="help-table keys">
    <tbody>
      <tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>좌우 이동 (누르고 있으면 DAS/ARR 자동 반복)</td></tr>
      <tr><td><kbd>↑</kbd></td><td>회전</td></tr>
      <tr><td><kbd>↓</kbd></td><td>소프트 드롭 (누르고 있으면 반복)</td></tr>
      <tr><td><kbd>Space</kbd></td><td>하드 드롭</td></tr>
      <tr><td><kbd>1</kbd>~<kbd>6</kbd></td><td>가장 왼쪽 아이템을 해당 번호 플레이어에게 사용</td></tr>
      <tr><td><kbd>Insert</kbd> <kbd>Home</kbd> <kbd>PgUp</kbd></td><td>각각 1 · 2 · 3번 플레이어에게 사용</td></tr>
      <tr><td><kbd>Delete</kbd> <kbd>End</kbd> <kbd>PgDn</kbd></td><td>각각 4 · 5 · 6번 플레이어에게 사용</td></tr>
      <tr><td><kbd>Esc</kbd></td><td>채팅 입력 ↔ 게임 조작 포커스 전환</td></tr>
    </tbody>
  </table>
  <p class="help-note">채팅 입력 중에는 숫자와 글자가 게임 동작이 아니라 글자로 입력됩니다. <kbd>Esc</kbd>를 다시 누르면 게임으로 돌아옵니다.</p>

  <h3>모바일 터치</h3>
  <div class="touch-demo">
    <div class="touch-demo-pad">
      <span class="demo-key up">▲<small>회전</small></span>
      <span class="demo-key left">◀<small>이동</small></span>
      <span class="demo-key down">▼<small>소프트</small></span>
      <span class="demo-key right">▶<small>이동</small></span>
    </div>
    <span class="demo-key space">SPACE<small>하드 드롭</small></span>
  </div>
  <p>방향 패드는 키보드 방향키와 똑같이 동작합니다. <b>◀ ▶를 누르고 있으면 DAS/ARR</b>로 부드럽게 이어지고, <b>▼</b>는 소프트 드롭, <b>SPACE</b>는 즉시 낙하입니다. 아이템은 보드 위 1~6번 알약을 눌러 사용합니다.</p>
</section>`;

const TABS: Record<string, string> = { rules: RULES, items: ITEMS_HTML, keys: KEYS_HTML };

export interface HelpController {
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  toggle: () => void;
}

function el<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function mountHelp(): HelpController {
  const overlay = el<HTMLDivElement>('overlay-help');
  const body = el<HTMLDivElement>('helpBody');
  let open = false;

  const show = (tab: string): void => {
    if (!body) return;
    body.innerHTML = TABS[tab] ?? TABS.rules;
    body.scrollTop = 0;
    document.querySelectorAll<HTMLElement>('.help-tab').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.tab === tab);
    });
  };

  const controller: HelpController = {
    open: () => {
      if (!overlay) return;
      show('rules');
      overlay.classList.add('open');
      open = true;
    },
    close: () => {
      overlay?.classList.remove('open');
      open = false;
    },
    isOpen: () => open,
    toggle: () => (open ? controller.close() : controller.open())
  };

  el('helpBtn')?.addEventListener('click', () => controller.open());
  el('helpBtn2')?.addEventListener('click', () => controller.open());
  el('gameHelpBtn')?.addEventListener('click', () => controller.open());
  el('helpCloseBtn')?.addEventListener('click', () => controller.close());
  overlay?.addEventListener('pointerdown', (event) => {
    if (event.target === overlay) controller.close();
  });
  document.querySelectorAll<HTMLElement>('.help-tab').forEach((button) => {
    button.addEventListener('click', () => show(button.dataset.tab ?? 'rules'));
  });

  show('rules');
  return controller;
}
