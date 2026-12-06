import { ITEMS, MAX_ITEMS, type ItemCode } from '@ntetris/core';
import { itemIcon, rankBadgeSvg } from './icons';
import { avatarBadge } from './avatars';
import type { PlayerView } from './types';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

/**
 * All DOM driven parts of the game screen: score header, item queue, chat,
 * banners and toasts.
 *
 * The item bar holds the queue only — no nickname row and no target numbers.
 * Self-only items fire the moment the queue is pressed; attack items arm and
 * then fire at the opponent board the player touches (the arena draws the
 * desktop 1~5 badges).
 */
export class Hud {
  private score = el('hudScore');
  private lines = el('hudLines');
  private level = el('hudLevel');
  private combo = el('hudCombo');
  private selfSlot = el('selfSlot');
  private selfName = el('selfName');
  private selfRank = el('selfRank');
  private selfRankIcon = el('selfRankIcon');
  private selfAvatar = el('selfAvatar');
  private itemSlots = el('itemSlots');
  private itemBar = el('itemBar');
  private bannerEl = el('banner');
  private toastEl = el('toast');
  private statusBadge = el('statusBadge');
  private chatLog = el('gameChatLog');

  /** Fired when the item queue is pressed (uses the oldest item). */
  onUseItem: () => void = () => {};

  private bannerTimer = 0;
  private toastTimer = 0;
  private lastItems = '';

  bind(): void {
    this.itemSlots.addEventListener('click', () => {
      this.onUseItem();
    });
  }

  /** The queue is part of item mode only; normal/practice boards stay clean. */
  setMode(itemMode: boolean): void {
    this.itemBar.hidden = !itemMode;
  }

  renderSelf(view: PlayerView | null): void {
    if (!view) return;
    this.score.textContent = view.score.toLocaleString();
    this.lines.textContent = String(view.lines);
    this.level.textContent = String(view.level);
    this.combo.textContent = String(view.combo);
    this.selfSlot.textContent = String(view.slot);
    this.selfName.textContent = view.name;
    this.selfAvatar.innerHTML = avatarBadge(view.avatarId, 'hud-avatar');
    this.selfRank.textContent = view.rank ?? '수습사원';
    this.selfRankIcon.innerHTML = typeof view.rankIndex === 'number' ? rankBadgeSvg(view.rankIndex, 'hud-rank') : '';
    if (typeof view.rp === 'number') this.selfRank.title = `${view.rp} RP`;
  }

  renderItems(slots: ItemCode[], armed: ItemCode | null = null): void {
    // Re-rendering the row every frame would detach the node under a thumb
    // (and under an automated tap); only rebuild when something changed.
    const signature = `${slots.join(',')}|${armed ?? ''}`;
    if (signature === this.lastItems) return;
    this.lastItems = signature;
    let html = '';
    for (let i = 0; i < MAX_ITEMS; i++) {
      const code = slots[i];
      const cls = code
        ? `slot filled ${ITEMS[code].kind === 'positive' ? 'pos' : ITEMS[code].kind === 'negative' ? 'neg' : 'neu'}${
            i === 0 ? ' first' : ''
          }${armed && code === armed ? ' armed' : ''}`
        : 'slot';
      const inner = code ? `${itemIcon(code, 'bar-icon')}<span class="code">${code}</span>` : '';
      const title = code
        ? `${ITEMS[code].name} · ${ITEMS[code].target === 'self' ? '누르면 바로 사용' : '누른 뒤 상대 보드 선택'}`
        : '빈 슬롯';
      html += `<div class="${cls}" data-slot="${i + 1}" title="${title}">${inner}</div>`;
    }
    this.itemSlots.innerHTML = html;
  }

  banner(text: string, kind: 'good' | 'bad' | '' = ''): void {
    this.bannerEl.textContent = text;
    this.bannerEl.className = `banner show${kind ? ' ' + kind : ''}`;
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => {
      this.bannerEl.className = `banner${kind ? ' ' + kind : ''}`;
    }, 1100);
  }

  toast(text: string, kind: 'good' | 'bad' | '' = ''): void {
    this.toastEl.textContent = text;
    this.toastEl.className = `toast${kind ? ' ' + kind : ''}`;
    this.toastEl.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.hidden = true;
    }, 2400);
  }

  private statusTimer = 0;

  setStatus(text: string | null): void {
    window.clearTimeout(this.statusTimer);
    if (!text) {
      this.statusBadge.hidden = true;
      return;
    }
    this.statusBadge.textContent = text;
    this.statusBadge.hidden = false;
    // The mini board label keeps showing "연습", so the big badge can fade.
    this.statusTimer = window.setTimeout(() => {
      this.statusBadge.hidden = true;
    }, 4500);
  }

  addChat(name: string, text: string, system = false): void {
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
    this.chatLog.appendChild(line);
    while (this.chatLog.children.length > 80) this.chatLog.removeChild(this.chatLog.firstChild!);
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }
}
