import { ITEMS, MAX_ITEMS, type ItemCode } from '@ntetris/core';
import { itemIcon, rankBadgeSvg } from './icons';
import { avatarBadge } from './avatars';
import type { PlayerView } from './types';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

function escapePill(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/**
 * All DOM driven parts of the game screen: score header, item queue, target
 * pills, chat, banners and toasts.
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
  private targetPills = el('targetPills');
  private bannerEl = el('banner');
  private toastEl = el('toast');
  private statusBadge = el('statusBadge');
  private chatLog = el('gameChatLog');

  /** Fired when an item slot is clicked: use the leftmost item on the target. */
  onUseItem: () => void = () => {};
  /** Fired by target pills / mini boards: use on that player slot. */
  onTarget: (slot: number) => void = () => {};

  private bannerTimer = 0;
  private toastTimer = 0;
  private lastItems = '';

  bind(): void {
    this.itemSlots.addEventListener('click', () => {
      this.onUseItem();
    });
    this.targetPills.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-slot]');
      if (!target) return;
      const slot = Number(target.dataset.slot);
      if (Number.isFinite(slot)) this.onTarget(slot);
    });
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

  renderItems(slots: ItemCode[]): void {
    const signature = slots.join(',');
    if (signature === this.lastItems) {
      // still refresh the "leftmost" highlight cheaply
    }
    this.lastItems = signature;
    let html = '';
    for (let i = 0; i < MAX_ITEMS; i++) {
      const code = slots[i];
      const cls = code ? `slot filled ${ITEMS[code].kind === 'positive' ? 'pos' : ITEMS[code].kind === 'negative' ? 'neg' : 'neu'}${i === 0 ? ' first' : ''}` : 'slot';
      const inner = code ? `${itemIcon(code, 'bar-icon')}<span class="code">${code}</span>` : '';
      html += `<div class="${cls}" data-slot="${i + 1}" title="${code ? ITEMS[code].name : '빈 슬롯'}">${inner}<span class="key">${i + 1}</span></div>`;
    }
    this.itemSlots.innerHTML = html;
  }

  renderPills(players: PlayerView[], selfId: string, targetId: string | null): void {
    let html = '';
    for (const player of players) {
      const classes = ['pill'];
      if (player.id === selfId) classes.push('me');
      else classes.push('enemy', `team${player.team === 0 ? 0 : 1}`);
      if (!player.alive) classes.push('dead');
      if (player.practice) classes.push('dead');
      if (targetId === player.id) classes.push('targeted');
      const name = player.name.length > 6 ? `${player.name.slice(0, 6)}…` : player.name;
      html += `<button class="${classes.join(' ')}" data-slot="${player.slot}">${avatarBadge(player.avatarId, 'pill-avatar')}<span class="num">${player.slot}</span>${escapePill(name)}</button>`;
    }
    this.targetPills.innerHTML = html;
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
    }, 2200);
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
