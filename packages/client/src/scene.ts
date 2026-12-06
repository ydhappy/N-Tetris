import Phaser from 'phaser';
import { PIECE_COLORS, SHAPES } from '@ntetris/core';
import type { PlayerView } from './types';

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
  labelY: number;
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

  onSelectTarget: (id: string) => void = () => {};

  private readonly onResize = () => {
    this.dirty = true;
  };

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

  private computeLayout(width: number, height: number): SlotLayout[] {
    const pad = 8;
    const gap = 6;
    const me = this.views.find((v) => v.id === this.selfId) ?? this.views[0] ?? null;
    const others = this.views.filter((v) => v.id !== me?.id);
    const slots: SlotLayout[] = [];
    const mobile = width < 720;

    if (mobile) {
      const count = Math.max(1, others.length);
      const widthCell = Math.floor((width - pad * 2 - gap * (count - 1)) / count / 10);
      // A single opponent must not blow up to a full-width board: cap the mini
      // cell by both width and height (the strip may use ~26% of the arena).
      const heightCell = Math.floor((height * 0.26) / 20);
      const miniCell = Math.max(3, Math.min(14, widthCell, heightCell));
      const labelH = 13;
      const miniY = pad + labelH;
      const stripW = count * 10 * miniCell + gap * (count - 1);
      const stripX = Math.max(pad, Math.floor((width - stripW) / 2));

      others.forEach((view, index) => {
        slots.push({
          view,
          x: stripX + index * (10 * miniCell + gap),
          y: miniY,
          cell: miniCell,
          main: false,
          labelY: pad
        });
      });

      const topH = miniY + 20 * miniCell + gap;
      const labelRoom = 18;
      const availH = height - topH - pad - labelRoom;
      const cell = Math.max(6, Math.floor(Math.min((width - pad * 2) / 10, availH / 20)));
      if (me) {
        const bx = Math.floor((width - 10 * cell) / 2);
        const by = topH + labelRoom + Math.max(0, Math.floor((availH - 20 * cell) / 2));
        slots.push({ view: me, x: bx, y: by, cell, main: true, labelY: by - 17 });
      }
    } else {
      const labelRoom = 20;
      let cell = Math.max(8, Math.floor(Math.min((width * 0.5) / 10, (height - pad * 2 - labelRoom) / 20)));
      const cols = others.length > 2 ? 2 : 1;
      const rows = Math.ceil(others.length / cols);
      const rowH = (height - pad * 2) / Math.max(1, rows);

      let miniCell = Math.floor((width - 10 * cell - pad * 5) / cols / 10);
      miniCell = Math.min(miniCell, Math.floor((rowH - 24) / 20));
      miniCell = Math.max(3, miniCell);

      let groupW = 10 * cell + pad * 2 + cols * 10 * miniCell + (cols - 1) * gap;
      if (groupW > width - pad) {
        const scale = (width - pad * 2) / groupW;
        cell = Math.max(6, Math.floor(cell * scale));
        miniCell = Math.max(3, Math.floor(miniCell * scale));
        groupW = 10 * cell + pad * 2 + cols * 10 * miniCell + (cols - 1) * gap;
      }

      const startX = Math.max(pad, Math.floor((width - groupW) / 2));
      const bx = startX;
      const by = pad + labelRoom + Math.max(0, Math.floor((height - pad * 2 - labelRoom - 20 * cell) / 2));
      if (me) slots.push({ view: me, x: bx, y: by, cell, main: true, labelY: by - 18 });

      const rightX = bx + 10 * cell + pad * 2;
      others.forEach((view, index) => {
        const col = index % cols;
        const row = Math.floor(index / cols);
        const x = rightX + col * (10 * miniCell + gap);
        const y = pad + row * rowH + 15;
        slots.push({ view, x, y, cell: miniCell, main: false, labelY: y - 14 });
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
    for (const slot of this.slots) this.drawBoard(slot);
    this.syncLabels();
    this.syncZones();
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
      const maxChars = Math.max(3, Math.floor((10 * slot.cell) / (slot.main ? 13 : 11)));
      const shortName = view.name.length > maxChars ? `${view.name.slice(0, Math.max(2, maxChars - 1))}…` : view.name;
      const bits = [`${view.slot}. ${shortName}`];
      if (!view.alive) bits.push('KO');
      if (view.practice) bits.push('연습');
      label.setText(bits.join(' '));
      label.setPosition(slot.x, slot.labelY);
      label.setFontSize(slot.main ? 13 : 10);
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
