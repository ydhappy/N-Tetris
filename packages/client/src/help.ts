import {
  ITEMS,
  ITEM_CODES,
  MAX_ITEMS,
  RANKS,
  RANK_THRESHOLDS,
  attackTableRows
} from '@ntetris/core';
import { itemIcon, rankBadgeSvg } from './icons';

/**
 * In-game 도움말 (게임 방법 / 아이템 도감 / 조작키).
 *
 * Everything is generated from the shared core data (ITEMS, RANKS, attack
 * table) so the guide can never drift away from the rules the engine runs.
 * The item icons are hand-drawn inline SVG — no external images or icon fonts.
 */

const KIND_LABEL: Record<string, string> = {
  positive: '내 필드 강화',
  negative: '상대 공격',
  neutral: '특수'
};

const KIND_TARGET: Record<string, string> = {
  positive: '아이템을 누르면 바로 사용',
  negative: '상대 보드를 선택해 사용',
  neutral: '상대 보드를 선택해 사용'
};

const RULES = `
<section class="help-section">
  <h3>목표</h3>
  <p>블록을 쌓아 줄을 지우며 마지막까지 살아남으면 승리합니다. 개인전은 최후 1명, 팀전은 마지막까지 남은 팀이 이깁니다. 빈 자리는 AI가 채웁니다.</p>
  <p class="help-note">경기가 길어질수록 블록이 떨어지는 속도가 점점 빨라집니다(10줄마다 레벨 +1).</p>

  <h3>AI 운영 관리</h3>
  <p>대기실의 <b>☰ 메뉴 → 🤖 AI 운영 관리</b> 또는 방 안의 <b>🤖 AI 운영</b> 버튼에서 AI 캐릭터를 관리합니다. AI는 스스로 방을 열고 실제 테트리스 대전을 반복하며, 접속자 목록에 <b>대기중 · 방 안 · 게임중</b>으로 표시됩니다.</p>
  <ul class="help-list">
    <li><b>자동 AI 방 생성</b> ON/OFF, <b>목표 활성 방 수</b>(1~6), <b>대기 AI 수</b>(0~20)를 조절합니다.</li>
    <li>AI 방을 <b>즉시 생성</b>하고, <b>매치 시작</b>·<b>해산</b>할 수 있습니다. 서버에 접속 중이면 서버 AI 월드가, 정적 웹이면 브라우저 AI 월드가 움직입니다.</li>
    <li>캐릭터별 <b>난이도 1~7단계</b>와 <b>성향</b>(⚔️공격형 · 🔗콤보형 · 🛡️안정형 · ⚡스피드형), <b>승/패 · 직급</b>을 확인하고 바로 바꿉니다.</li>
  </ul>

  <h3>줄 클리어 점수</h3>
  <table class="help-table">
    <thead><tr><th>클리어</th><th>점수</th><th>공격</th></tr></thead>
    <tbody>
      ${attackTableRows()
        .map(
          (row, index) =>
            `<tr><td>${row.label}</td><td>${[0, 1, 3, 5, 10][index + 1].toLocaleString()}점</td><td>${
              row.attack > 0 ? `${row.attack}줄` : '없음'
            }</td></tr>`
        )
        .join('')}
    </tbody>
  </table>
  <p class="help-note"><b>점수는 1점부터 시작합니다 — 1줄 1점 · 2줄 3점 · 3줄 5점 · 4줄 10점.</b> 4줄(테트리스)을 <b>연속</b>으로 지우면 <b>+5점씩 커지는 보너스</b>(2연속 15점, 3연속 20점 …)가 붙습니다. 레벨은 낙하 속도만 올리고 점수는 줄 수로만 정해집니다. <b>소프트·하드 드롭은 점수가 없습니다.</b></p>

  <h3>공격 규칙</h3>
  <p><b>3줄을 지우면 방해 줄 1줄, 4줄(테트리스)을 지우면 3줄</b>을 상대에게 보냅니다. 받은 방해 줄은 내 공격으로 먼저 상쇄되고, 남은 양만 다음 블록이 고정될 때 내 필드에 올라옵니다. 상쇄되지 않은 대기 줄은 보드 옆 게이지로 보입니다.</p>

  <h3>아이템전</h3>
  <p>줄을 지우면 그 줄에 박혀 있던 아이템을 얻습니다. 아이템은 최대 ${MAX_ITEMS}칸까지 쌓이고, 항상 <b>가장 왼쪽(가장 오래된) 아이템</b>부터 사용합니다. 아이템은 버릴 수 없습니다.</p>
  <ul class="help-list">
    <li><b>나에게 쓰는 아이템</b>(줄 삭제·랜덤 제거·중력 정리·정화)은 아이템칸을 누르면 <b>바로 내 필드에 적용</b>됩니다.</li>
    <li><b>상대를 공격하는 아이템</b>(줄 추가·폭탄·지진·필드 스왑)은 아이템칸을 누르면 <b>선택(무장)</b>되고, 이어서 <b>상대의 미니 보드를 직접 누르면</b> 그 상대에게 발동합니다.</li>
    <li>PC에서는 상대 보드에 <b>1~5 번호</b>가 보입니다. <kbd>1</kbd>~<kbd>5</kbd> 키로 그 번호의 상대에게 바로 사용할 수 있고, <kbd>Enter</kbd>·<kbd>F</kbd>는 아이템칸을 누른 것과 같습니다.</li>
  </ul>

  <h3>직급 (RP)</h3>
  <p>경기 결과로 RP(승점)가 오르내리고 문턱을 넘으면 자동으로 승급·강등됩니다. 시작 직급은 <b>수습사원</b>입니다.</p>
  <div class="rank-ladder">
    ${RANKS.map(
      (name, index) =>
        `<span class="ladder-step${index === 0 ? ' first' : ''}">${rankBadgeSvg(index, 'ladder-badge')}<span class="ladder-text">${name}<small>${RANK_THRESHOLDS[index].toLocaleString()} RP</small></span></span>`
    ).join('')}
  </div>
  <p class="help-note">승리 +22 RP (줄 수 보너스 최대 +16, 1위 +8, 4인 이상 +4) · 패배 -12 ~ -16 RP.</p>

  <h3>탈락 후 연습게임</h3>
  <p>탈락하면 <b>연습하기</b> 버튼이 나옵니다. 누르면 매치가 끝날 때까지 내 보드에서 자유롭게 연습할 수 있고(관전을 계속 고를 수도 있습니다), 연습 중에는 아이템이 누구에게도 적용되지 않고 결과에도 반영되지 않습니다.</p>

  <h3>방 유지</h3>
  <p>경기가 끝나도 방은 그대로 남습니다. 결과 창을 닫으면 같은 방으로 돌아와 <b>게임시작</b>만 다시 누르면 됩니다. 방은 사람이 한 명도 없을 때만 사라집니다.</p>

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
        <div class="codex-icon ${item.kind}">${itemIcon(code)}</div>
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
      <tr><td><kbd>1</kbd>~<kbd>5</kbd></td><td>화면에 표시된 번호의 상대에게 아이템 사용 (숫자 키·넘패드 모두)</td></tr>
      <tr><td><kbd>Enter</kbd> <kbd>F</kbd></td><td>아이템칸 누르기 — 내 아이템은 즉시, 공격 아이템은 대상 선택 대기</td></tr>
      <tr><td><kbd>Esc</kbd></td><td>채팅 입력 ↔ 게임 조작 포커스 전환</td></tr>
    </tbody>
  </table>
  <p class="help-note">채팅 입력 중에는 숫자와 글자가 게임 동작이 아니라 글자로 입력됩니다. <kbd>Esc</kbd>를 다시 누르면 게임으로 돌아옵니다.</p>
  <p class="help-note">PC에서는 아이템전일 때만 상대 보드에 <b>1~5 번호 배지</b>가 나타납니다. 모바일에는 번호가 없고, 공격 아이템을 고른 뒤 상대 화면을 직접 터치합니다.</p>

  <h3>모바일 터치</h3>
  <div class="touch-demo">
    <div class="touch-demo-pad">
      <span class="demo-key up">▲<small>회전</small></span>
      <span class="demo-key left">◀<small>이동</small></span>
      <span class="demo-key down">▼<small>소프트</small></span>
      <span class="demo-key right">▶<small>이동</small></span>
    </div>
    <div class="touch-demo-stack">
      <span class="demo-key space">SPACE<small>하드 드롭</small></span>
    </div>
  </div>
  <p>왼쪽은 십자 패드입니다. <b>▲는 회전</b>, <b>◀ ▼ ▶</b>는 방향키와 똑같이 동작하고 <b>◀ ▶를 누르고 있으면 DAS/ARR</b>로 부드럽게 이어집니다. 오른쪽의 큰 원형 <b>SPACE</b>는 즉시 낙하(하드 드롭)입니다. 모바일에서는 반투명 조작키가 게임 화면 아래에 떠 있고, 번호 버튼 없이 <b>상대 보드를 직접 터치</b>해 아이템을 사용합니다. <b>PC(마우스)에서는 조작 버튼이 보이지 않습니다.</b></p>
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
