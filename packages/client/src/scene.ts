import Phaser from 'phaser';
import { DEFAULT_AVATAR_ID, PIECE_COLORS, SHAPES, isAvatarId } from '@ntetris/core';
import type { PlayerView } from './types';
import { avatarColor, avatarPixels } from './avatars';

const COLORS: Record<string, number> = {};
for (const [key, value] of Object.entries(PIECE_COLORS)) {
  COLORS[key] = parseInt(value.slice(1), 16);
}

interface SlotLayout {
  view: PlayerView;
  x: number;
  y: number;
  cell: number;
  main: boolean;
  labelX: number;
  labelY: number;
  avatarSize: number;
}

interface Flash {
  id: string;
  color: number;
  until: number;
}

/**
 * Phaser arena: one large board for the local player plus five mini boards
 * for the opponents, laid out for portrait phones and desktop alike.
 */
export class ArenaScene extends Phaser.Scene {
  private g!: Phaser.GameObjects.Graphics;
  private labels: Phaser.GameObjects.Text[] = [];
  private zones = new Map<string, Phaser.GameObjects.Zone>();
  private emitters = new Map<number, Phaser.GameObjects.Particles.ParticleEmitter>();
  private slots: SlotLayout[] = [];
  private views: PlayerView[] = [];
  private selfId = '';
  private dirty = true;
  private flashes: Flash[] = [];
  /** Pixels reserved at the bottom for the floating touch controls (mobile). */
  private controlInset = 0;

  onSelectTarget: (id: string) => void = () => {};

  private readonly onResize = () => {
    this.dirty = true;
  };

  /** The client reports the height of the floating joystick overlay here. */
  setControlInset(px: number): void {
    const next = Math.max(0, Math.round(px));
    if (next === this.controlInset) return;
    this.controlInset = next;
    this.dirty = true;
  }

  constructor() {
    super('arena');
  }

  init(): void {
    this.dirty = true;
  }

  create(): void {
    this.g = this.add.graphics();
    this.scale.on(Phaser.Scale.Events.RESIZE, this.onResize);

    const gfx = this.make.graphics({ x: 0, y: 0 }, false);
    gfx.fillStyle(0xffffff, 1);
    gfx.fillCircle(5, 5, 5);
    gfx.generateTexture('spark', 10, 10);
    gfx.destroy();
  }

  /** Debug/verification hook: current canvas size and board layout. */
  debugLayout(): {
    width: number;
    height: number;
    controlInset: number;
    slots: Array<{ slot: number; name: string; x: number; y: number; cell: number; main: boolean }>;
  } {
    return {
      width: this.scale.width,
      height: this.scale.height,
      controlInset: this.controlInset,
      slots: this.slots.map((s) => ({
        slot: s.view.slot,
        name: s.view.name,
        x: s.x,
        y: s.y,
        cell: s.cell,
        main: s.main
      }))
    };
  }

  /**
   * Releases every object the scene created so a restart or a return to the
   * lobby leaves no duplicate timers, emitters, zones or listeners behind.
   */
  dispose(): void {
    this.scale.off(Phaser.Scale.Events.RESIZE, this.onResize);
    for (const zone of this.zones.values()) zone.destroy();
    this.zones.clear();
    for (const emitter of this.emitters.values()) emitter.destroy();
    this.emitters.clear();
    for (const label of this.labels) label.destroy();
    this.labels = [];
    this.g?.destroy();
    this.views = [];
    this.slots = [];
    this.flashes = [];
    this.dirty = false;
  }

  setViews(views: PlayerView[], selfId: string): void {
    this.views = views;
    this.selfId = selfId;
    this.dirty = true;
  }

  burst(x: number, y: number, color: number, count: number): void {
    this.emitterFor(color).emitParticleAt(x, y, count);
  }

  shake(): void {
    this.cameras.main.shake(140, 0.005);
  }

  flash(id: string, color: number): void {
    this.flashes.push({ id, color, until: this.time.now + 320 });
    this.dirty = true;
  }

  /** Screen position of a board's centre (used for particle placement). */
  boardCenter(id: string): { x: number; y: number } | null {
    const slot = this.slots.find((s) => s.view.id === id);
    if (!slot) return null;
    return { x: slot.x + (10 * slot.cell) / 2, y: slot.y + (20 * slot.cell) / 2 };
  }

  private emitterFor(color: number): Phaser.GameObjects.Particles.ParticleEmitter {
    let emitter = this.emitters.get(color);
    if (!emitter) {
      emitter = this.add.particles(0, 0, 'spark', {
        lifespan: 520,
        speed: { min: 50, max: 180 },
        scale: { start: 0.8, end: 0 },
        gravityY: 320,
        tint: color,
        emitting: false
      });
      this.emitters.set(color, emitter);
    }
    return emitter;
  }

  override update(): void {
    if (this.flashes.length > 0) {
      const now = this.time.now;
      const before = this.flashes.length;
      this.flashes = this.flashes.filter((f) => now < f.until);
      if (this.flashes.length !== before) this.dirty = true;
      else if (this.flashes.length > 0) this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.redraw();
  }

  /* ---------------------------------------------------------------- *
   * layout
   * ---------------------------------------------------------------- */

  /**
   * Fits the arena without any page scrolling.
   *
   * Portrait phones: five opponent boards in one horizontal strip on top, the
   * player's own board as large as the remaining height allows, and a reserved
   * band at the bottom where the semi-transparent joystick floats.
   *
   * Desktop: a big main board on the left and the opponents as a 2-column
   * grid on the right, both scaled up to fill the viewport.
   */
  private computeLayout(width: number, height: number): SlotLayout[] {
    const me = this.views.find((v) => v.id === this.selfId) ?? this.views[0] ?? null;
    const others = this.views.filter((v) => v.id !== me?.id);
    const slots: SlotLayout[] = [];
    const mobile = width < 760;

    if (mobile) {
      const pad = 5;
      const gap = 5;
      const labelH = 15;
      const boardLabelH = 16;
      const n = others.length;
      const cols = n >= 3 ? 2 : 1;
      const rows = Math.max(1, Math.ceil(n / cols));
      const availH = height - pad * 2 - this.controlInset - boardLabelH;

      // Largest main board that still fits a readable opponent rail on the
      // right. The rail keeps every mini board full-height (the stack that
      // matters) and gives the phone's empty side space a job.
      let cell = Math.max(8, Math.min(30, Math.floor(availH / 20)));
      let miniCell = 3;
      for (; cell >= 8; cell--) {
        const railW = width - pad * 2 - 10 * cell - gap;
        if (railW < cols * 10 * 6) continue;
        const byW = Math.floor(railW / cols / 10);
        const byH = Math.floor((availH - rows * labelH - (rows - 1) * gap) / rows / 20);
        const candidate = Math.min(byW, byH, 12);
        if (candidate >= 6) {
          miniCell = candidate;
          break;
        }
      }
      if (cell < 8) cell = 8;

      const railW = cols * 10 * miniCell + (cols - 1) * gap;
      const groupW = 10 * cell + gap + railW;
      const boardH = 20 * cell + boardLabelH;
      const railH = rows * (20 * miniCell + labelH) + (rows - 1) * gap;
      const groupH = Math.max(boardH, railH);
      const startX = Math.max(pad, Math.floor((width - groupW) / 2));
      const startY = Math.max(pad, Math.floor((height - this.controlInset - groupH) / 2));

      if (me) {
        slots.push({
          view: me,
          x: startX,
          y: startY + boardLabelH,
          cell,
          main: true,
          labelX: startX,
          labelY: startY,
          avatarSize: 14
        });
      }

      const railX = startX + 10 * cell + gap;
      const railTop = startY + Math.max(0, Math.floor((groupH - railH) / 2));
      others.forEach((view, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const x = railX + col * (10 * miniCell + gap);
        const y = railTop + row * (20 * miniCell + labelH + gap) + labelH;
        slots.push({
          view,
          x,
          y,
          cell: miniCell,
          main: false,
          labelX: x,
          labelY: y - labelH,
          avatarSize: Math.max(9, Math.min(13, miniCell))
        });
      });
    } else {
      const pad = 10;
      const gap = 8;
      const labelH = 20;

      // Main board: as tall as the viewport allows, using ~55% of the width.
      let cell = Math.min(Math.floor((width * 0.55) / 10), Math.floor((height - pad * 2 - labelH) / 20));
      cell = Math.max(10, Math.min(46, cell));

      const cols = others.length > 4 ? 3 : others.length > 2 ? 2 : 1;
      const rows = Math.max(1, Math.ceil(others.length / cols));
      const rightWidth = width - pad * 3 - 10 * cell;
      const miniByWidth = Math.floor((rightWidth - (cols - 1) * gap) / cols / 10);
      const miniByHeight = Math.floor((height - pad * 2 - rows * labelH - (rows - 1) * gap) / rows / 20);
      const miniCell = Math.max(4, Math.min(16, miniByWidth, miniByHeight));

      const miniW = cols * 10 * miniCell + (cols - 1) * gap;
      const groupW = 10 * cell + gap * 2 + miniW;
      const boardH = 20 * cell + labelH;
      const miniH = rows * (20 * miniCell + labelH) + (rows - 1) * gap;
      const groupH = Math.max(boardH, miniH);

      const startX = Math.max(pad, Math.floor((width - groupW) / 2));
      const startY = Math.max(pad, Math.floor((height - groupH) / 2));

      if (me) {
        slots.push({
          view: me,
          x: startX,
          y: startY + labelH,
          cell,
          main: true,
          labelX: startX,
          labelY: startY,
          avatarSize: 16
        });
      }

      const rightX = startX + 10 * cell + gap * 2;
      const miniTop = startY + Math.max(0, Math.floor((groupH - miniH) / 2));
      others.forEach((view, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const x = rightX + col * (10 * miniCell + gap);
        const y = miniTop + row * (20 * miniCell + labelH + gap) + labelH;
        slots.push({
          view,
          x,
          y,
          cell: miniCell,
          main: false,
          labelX: x,
          labelY: y - labelH,
          avatarSize: 14
        });
      });
    }

    return slots;
  }

  /* ---------------------------------------------------------------- *
   * drawing
   * ---------------------------------------------------------------- */

  private redraw(): void {
    const width = this.scale.width;
    const height = this.scale.height;
    this.g.clear();
    if (width < 20 || height < 20) return;

    this.slots = this.computeLayout(width, height);
    for (const slot of this.slots) {
      this.drawBoard(slot);
      this.drawAvatar(slot);
    }
    this.syncLabels();
    this.syncZones();
  }

  /** Paints the player's pixel mini-character beside the board label. */
  private drawAvatar(slot: SlotLayout): void {
    const id = isAvatarId(slot.view.avatarId) ? slot.view.avatarId : DEFAULT_AVATAR_ID;
    const pixels = avatarPixels(id);
    const size = slot.avatarSize;
    const unit = size / 10;
    const g = this.g;
    const ox = slot.labelX;
    const oy = slot.labelY + Math.max(0, (14 - size) / 2);

    // Dark rounded plate so the avatar reads on the starfield background.
    g.fillStyle(0x060c1b, 0.72);
    g.fillRect(ox - 1, oy - 1, size + 2, size + 2);

    pixels.forEach((row, y) => {
      let x = 0;
      while (x < row.length) {
        const key = row[x];
        if (key === '.') {
          x++;
          continue;
        }
        let run = 1;
        while (x + run < row.length && row[x + run] === key) run++;
        const color = avatarColor(id, key);
        if (color) {
          g.fillStyle(parseInt(color.slice(1), 16), 1);
          g.fillRect(ox + x * unit, oy + y * unit, run * unit + 0.4, unit + 0.4);
        }
        x += run;
      }
    });
  }

  private drawBoard(slot: SlotLayout): void {
    const g = this.g;
    const { view, x, y, cell } = slot;
    const w = 10 * cell;
    const h = 20 * cell;

    g.fillStyle(0x060c1b, 1);
    g.fillRect(x, y, w, h);

    if (cell >= 9) {
      g.lineStyle(1, 0x1b3a6b, 0.55);
      for (let i = 1; i < 10; i++) {
        g.lineBetween(x + i * cell, y, x + i * cell, y + h);
      }
      for (let j = 1; j < 20; j++) {
        g.lineBetween(x, y + j * cell, x + w, y + j * cell);
      }
    }

    for (let ry = 2; ry < 22; ry++) {
      const row = view.board[ry] ?? '';
      for (let cx = 0; cx < 10; cx++) {
        const ch = row[cx];
        if (!ch || ch === '.') continue;
        this.cell(x + cx * cell, y + (ry - 2) * cell, cell, ch, 1);
      }
    }

    // active piece + ghost
    if (view.active) {
      const shape = SHAPES[view.active.type]?.[view.active.rot] ?? [];
      for (const c of shape) {
        const cy = view.active.y + c.y;
        if (cy < 2) continue;
        this.cell(
          x + (view.active.x + c.x) * cell,
          y + (cy - 2) * cell,
          cell,
          view.active.type,
          1
        );
      }
      for (const c of shape) {
        const cy = view.ghost + c.y;
        if (cy < 2 || cy >= 22) continue;
        this.cell(
          x + (view.active.x + c.x) * cell,
          y + (cy - 2) * cell,
          cell,
          view.active.type,
          0.22
        );
      }
    }

    // item markers
    for (const [index, code] of view.boardItems) {
      const ry = Math.floor(index / 10);
      const rx = index % 10;
      if (ry < 2) continue;
      const px = x + rx * cell + cell / 2;
      const py = y + (ry - 2) * cell + cell / 2;
      g.fillStyle(0x081020, 0.85);
      g.fillCircle(px, py, Math.max(1.5, cell * 0.28));
      g.lineStyle(Math.max(1, cell * 0.06), 0xffffff, 0.9);
      g.strokeCircle(px, py, Math.max(1.5, cell * 0.28));
      void code;
    }

    // incoming garbage gauge
    if (view.pending > 0) {
      const ratio = Math.min(1, view.pending / 10);
      g.fillStyle(0xff5470, 0.85);
      g.fillRect(x - Math.max(3, cell * 0.16), y + h * (1 - ratio), Math.max(2, cell * 0.1), h * ratio);
    }

    // frame (team colour for opponents, accent for the local board)
    const frameColor = !view.alive
      ? 0x6b2740
      : slot.main
        ? 0x3f6cd0
        : view.team === 0
          ? 0x3aa0ff
          : view.team === 1
            ? 0xff5470
            : 0x2b4f9e;
    g.lineStyle(slot.main ? 2 : 1.5, frameColor, 1);
    g.strokeRect(x, y, w, h);
    // Glossy bezel highlight/shadow around the dark playfield.
    g.lineStyle(1, 0xffffff, slot.main ? 0.28 : 0.16);
    g.lineBetween(x + 1, y + 1, x + w - 1, y + 1);
    g.lineStyle(1, 0x000000, 0.45);
    g.lineBetween(x + 1, y + h - 1, x + w - 1, y + h - 1);

    if (view.practice) {
      g.fillStyle(0x0a1a34, 0.55);
      g.fillRect(x, y, w, h);
    }
    if (!view.alive) {
      g.fillStyle(0x2a0410, 0.55);
      g.fillRect(x, y, w, h);
    }

    const flash = this.flashes.find((f) => f.id === view.id);
    if (flash) {
      g.fillStyle(flash.color, 0.22);
      g.fillRect(x, y, w, h);
    }
  }

  private cell(px: number, py: number, size: number, type: string, alpha: number): void {
    const g = this.g;
    const color = COLORS[type] ?? 0x8899aa;
    const inset = Math.max(1, size * 0.06);
    g.fillStyle(color, alpha);
    g.fillRect(px + inset, py + inset, size - inset * 2, size - inset * 2);
    if (size >= 10) {
      // Glossy 3D bevel: light top edge, dark bottom edge (classic Netmarble).
      const edge = Math.max(1, size * 0.16);
      g.fillStyle(0xffffff, 0.3 * alpha);
      g.fillRect(px + inset + 1, py + inset + 1, Math.max(1, size - inset * 2 - 2), Math.max(1, edge * 0.7));
      g.fillStyle(0x000000, 0.32 * alpha);
      g.fillRect(
        px + inset + 1,
        py + size - inset - edge,
        Math.max(1, size - inset * 2 - 2),
        Math.max(1, edge * 0.8)
      );
      g.fillStyle(0xffffff, 0.12 * alpha);
      g.fillRect(px + inset + 1, py + inset + 1, Math.max(1, edge * 0.5), Math.max(1, size - inset * 2 - 2));
      g.lineStyle(1, 0x000000, 0.28 * alpha);
      g.strokeRect(px + inset, py + inset, size - inset * 2, size - inset * 2);
    }
  }

  private syncLabels(): void {
    let index = 0;
    for (const slot of this.slots) {
      const label = this.labelAt(index++);
      const view = slot.view;
      const textRoom = Math.max(28, 10 * slot.cell - slot.avatarSize - 4);
      const maxChars = Math.max(3, Math.floor(textRoom / (slot.main ? 14 : 11)));
      const shortName = view.name.length > maxChars ? `${view.name.slice(0, Math.max(2, maxChars - 1))}…` : view.name;
      const bits = [`${view.slot}. ${shortName}`];
      if (!view.alive) bits.push('KO');
      if (view.practice) bits.push('연습');
      label.setText(bits.join(' '));
      label.setPosition(slot.labelX + slot.avatarSize + 3, slot.labelY);
      label.setFontSize(slot.main ? 14 : Math.max(10, Math.min(12, slot.cell)));
      let color = '#9bb4e3';
      if (!view.alive) color = '#ff8ea0';
      else if (view.practice) color = '#ffd447';
      else if (view.id === this.selfId) color = '#ffd447';
      else if (view.team === 0) color = '#8fd4ff';
      else if (view.team === 1) color = '#ffa6b6';
      label.setColor(color);
      label.setVisible(true);
      if (slot.main) {
        label.setText(`${view.name}  ·  ${view.score.toLocaleString()}점`);
      }
    }
    for (; index < this.labels.length; index++) this.labels[index].setVisible(false);
  }

  private labelAt(index: number): Phaser.GameObjects.Text {
    let label = this.labels[index];
    if (!label) {
      label = this.add.text(0, 0, '', {
        fontSize: '10px',
        color: '#9bb4e3',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontStyle: 'bold'
      });
      this.labels[index] = label;
    }
    return label;
  }

  private syncZones(): void {
    const seen = new Set<string>();
    for (const slot of this.slots) {
      if (slot.main) continue;
      seen.add(slot.view.id);
      const zone = this.ensureZone(slot.view.id);
      zone.setPosition(slot.x, slot.y);
      zone.setSize(10 * slot.cell, 20 * slot.cell);
      zone.setActive(slot.view.alive);
    }
    for (const [id, zone] of this.zones) {
      if (!seen.has(id)) {
        zone.destroy();
        this.zones.delete(id);
      }
    }
  }

  private ensureZone(id: string): Phaser.GameObjects.Zone {
    let zone = this.zones.get(id);
    if (!zone) {
      zone = this.add.zone(0, 0, 10, 10).setOrigin(0, 0).setInteractive();
      zone.on('pointerdown', () => this.onSelectTarget(id));
      this.zones.set(id, zone);
    }
    return zone;
  }
}
