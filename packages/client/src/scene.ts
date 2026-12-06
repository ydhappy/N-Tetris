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

/** Silhouette shapes for the arcade wall pattern behind the boards. */
const WALL_SHAPES: number[][][] = [
  [
    [1, 1, 1, 1]
  ],
  [
    [1, 1],
    [1, 1]
  ],
  [
    [1, 1, 1],
    [0, 1, 0]
  ],
  [
    [0, 1, 1],
    [1, 1, 0]
  ],
  [
    [1, 1, 0],
    [0, 1, 1]
  ],
  [
    [1, 0, 0],
    [1, 1, 1]
  ],
  [
    [0, 0, 1],
    [1, 1, 1]
  ]
];

/**
 * Phaser arena: one large board for the local player plus five mini boards
 * for the opponents, laid out for portrait phones and desktop alike.
 */
export class ArenaScene extends Phaser.Scene {
  private g!: Phaser.GameObjects.Graphics;
  private bg!: Phaser.GameObjects.Graphics;
  private bgKey = '';
  private labels: Phaser.GameObjects.Text[] = [];
  private badgeLabels: Phaser.GameObjects.Text[] = [];
  private zones = new Map<string, Phaser.GameObjects.Zone>();
  private emitters = new Map<number, Phaser.GameObjects.Particles.ParticleEmitter>();
  private slots: SlotLayout[] = [];
  private views: PlayerView[] = [];
  private selfId = '';
  private dirty = true;
  private flashes: Flash[] = [];
  /** Desktop 1~5 badges: shown in item mode only, never on touch layouts. */
  private targetBadges = false;
  private targetArmed = false;
  private targetEnemies: string[] = [];
  /** Pixels reserved at the bottom for the floating touch controls (mobile). */
  private controlInset = 0;
  private gesture: {
    pointerId: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
    time: number;
    moved: boolean;
    dropped: boolean;
  } | null = null;
  private canvasBound = false;

  onSelectTarget: (id: string) => void = () => {};
  /** Board touch gestures: tap = rotate, drag = move, drag down = soft drop, flick = hard drop. */
  onGesture: (action: 'left' | 'right' | 'softDrop' | 'hardDrop' | 'rotate') => void = () => {};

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

  /**
   * Desktop item targeting: number the enemy boards 1~N and glow them while
   * an attack item is armed. Touch layouts keep the numbering off entirely
   * and fire straight from a tapped board.
   */
  setItemTargeting(enabled: boolean, armed: boolean, enemyIds: string[]): void {
    const key = `${enabled}|${armed}|${enemyIds.join(',')}`;
    if (key === this.targetingKey) return;
    this.targetingKey = key;
    this.targetBadges = enabled;
    this.targetArmed = armed;
    this.targetEnemies = enemyIds.slice();
    this.dirty = true;
  }

  private targetingKey = '';

  constructor() {
    super('arena');
  }

  init(): void {
    this.dirty = true;
  }

  create(): void {
    this.bg = this.add.graphics();
    this.g = this.add.graphics();
    this.scale.on(Phaser.Scale.Events.RESIZE, this.onResize);

    const gfx = this.make.graphics({ x: 0, y: 0 }, false);
    gfx.fillStyle(0xffffff, 1);
    gfx.fillCircle(5, 5, 5);
    gfx.generateTexture('spark', 10, 10);
    gfx.destroy();

    this.bindCanvasGestures();
  }

  /**
   * Direct board gestures (mobile). They live on the canvas element so they
   * work alongside the floating buttons without stealing their taps.
   */
  private bindCanvasGestures(): void {
    const canvas = this.game.canvas;
    if (!canvas || this.canvasBound) return;
    this.canvasBound = true;
    canvas.style.touchAction = 'none';

    const toScene = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const sx = this.scale.width / Math.max(1, rect.width);
      const sy = this.scale.height / Math.max(1, rect.height);
      return { x: (event.clientX - rect.left) * sx, y: (event.clientY - rect.top) * sy };
    };

    const mainSlot = () => this.slots.find((slot) => slot.main) ?? null;

    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const slot = mainSlot();
        if (!slot) return;
        const point = toScene(event);
        const w = 10 * slot.cell;
        const h = 20 * slot.cell;
        if (point.x < slot.x || point.x > slot.x + w || point.y < slot.y || point.y > slot.y + h) return;
        this.gesture = {
          pointerId: event.pointerId,
          startX: point.x,
          startY: point.y,
          x: point.x,
          y: point.y,
          time: performance.now(),
          moved: false,
          dropped: false
        };
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          /* not critical */
        }
      },
      { passive: true }
    );

    canvas.addEventListener(
      'pointermove',
      (event) => {
        const g = this.gesture;
        const slot = mainSlot();
        if (!g || !slot || g.pointerId !== event.pointerId) return;
        const point = toScene(event);
        const step = Math.max(14, slot.cell * 0.8);
        const dx = point.x - g.x;
        if (Math.abs(dx) >= step) {
          const dir = dx > 0 ? 'right' : 'left';
          const times = Math.min(4, Math.floor(Math.abs(dx) / step));
          for (let i = 0; i < times; i++) this.onGesture(dir);
          g.x += (dx > 0 ? 1 : -1) * times * step;
          g.moved = true;
        }
        const dy = point.y - g.y;
        if (dy >= step) {
          const times = Math.min(3, Math.floor(dy / step));
          for (let i = 0; i < times; i++) this.onGesture('softDrop');
          g.y += times * step;
          g.moved = true;
          g.dropped = true;
        }
      },
      { passive: true }
    );

    const finish = (event: PointerEvent) => {
      const g = this.gesture;
      const slot = mainSlot();
      if (!g || g.pointerId !== event.pointerId) return;
      this.gesture = null;
      if (!slot) return;
      const point = toScene(event);
      const dt = performance.now() - g.time;
      const dy = point.y - g.startY;
      const dx = point.x - g.startX;
      // Fast downward flick = hard drop (even if a soft drop was emitted).
      if (dt < 240 && dy > slot.cell * 3 && Math.abs(dx) < slot.cell * 2) {
        this.onGesture('hardDrop');
        return;
      }
      if (!g.moved && dt < 320 && Math.abs(dx) < slot.cell && Math.abs(dy) < slot.cell) {
        this.onGesture('rotate');
      }
    };
    canvas.addEventListener('pointerup', finish, { passive: true });
    canvas.addEventListener('pointercancel', () => {
      this.gesture = null;
    });
  }

  /** Debug/verification hook: current canvas size and board layout. */
  debugLayout(): {
    width: number;
    height: number;
    controlInset: number;
    targeting: { badges: boolean; armed: boolean; enemies: string[] };
    badges: Array<{ number: number; slot: number; name: string; x: number; y: number }>;
    slots: Array<{ slot: number; name: string; x: number; y: number; cell: number; main: boolean }>;
  } {
    return {
      width: this.scale.width,
      height: this.scale.height,
      controlInset: this.controlInset,
      targeting: { badges: this.targetBadges, armed: this.targetArmed, enemies: this.targetEnemies.slice() },
      badges: this.targetBadges
        ? this.targetEnemies
            .map((id, index) => {
              const slot = this.slots.find((s) => s.view.id === id);
              return slot
                ? { number: index + 1, slot: slot.view.slot, name: slot.view.name, x: slot.x, y: slot.y }
                : null;
            })
            .filter((badge): badge is { number: number; slot: number; name: string; x: number; y: number } => !!badge)
        : [],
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
    for (const label of this.badgeLabels) label.destroy();
    this.badgeLabels = [];
    this.g?.destroy();
    this.bg?.destroy();
    this.bgKey = '';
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
    const others = this.views
      .filter((v) => v.id !== me?.id)
      .sort((a, b) => a.slot - b.slot);

    /*
     * Classic Netmarble arrangement, requested by the player:
     *   opponents 1·2·3 on the LEFT, MY board in the CENTER, 4·5 on the RIGHT.
     * With fewer opponents the left column takes the extra board, so a 2:2
     * room shows 1·2 left and 3 right.
     */
    const leftCount = Math.min(3, Math.ceil(others.length / 2));
    const left = others.slice(0, leftCount);
    const right = others.slice(leftCount);

    const slots: SlotLayout[] = [];
    const mobile = width < 760;
    const pad = mobile ? 4 : 10;
    const gap = mobile ? 4 : 8;
    const labelH = mobile ? 13 : 18;
    const boardLabelH = mobile ? 15 : 20;

    const availH = Math.max(80, height - pad * 2 - this.controlInset);
    const availW = Math.max(80, width - pad * 2);

    const leftRows = Math.max(1, left.length);
    const rightRows = Math.max(1, right.length);
    const rows = Math.max(leftRows, rightRows);

    // Pick the largest opponent thumbnail that still lets the tallest column
    // (three boards) and the main board fit inside the viewport.
    const maxMini = mobile ? 6 : 18;
    const minMini = mobile ? 3 : 5;
    const miniByRows = Math.floor((availH - rows * labelH - Math.max(0, rows - 1) * gap) / (rows * 20));
    let miniCell = Math.max(minMini, Math.min(maxMini, miniByRows));
    const fitCell = () =>
      Math.min(
        Math.floor((availW - 2 * (10 * miniCell) - 2 * gap) / 10),
        Math.floor((availH - boardLabelH) / 20)
      );
    let cell = fitCell();
    while (cell < (mobile ? 12 : 14) && miniCell > minMini) {
      miniCell--;
      cell = fitCell();
    }
    if (cell < 6) {
      // Extremely narrow viewport: keep the main board usable and let the
      // side thumbnails shrink to a readable minimum.
      cell = Math.max(6, Math.floor((availW - 20 * minMini - gap * 2) / 10));
      miniCell = minMini;
    }
    cell = Math.min(cell, mobile ? 34 : 46);

    const sideW = 10 * miniCell;
    const boardW = 10 * cell;
    const boardH = 20 * cell + boardLabelH;
    const colH = (count: number) => count * (20 * miniCell + labelH) + Math.max(0, count - 1) * gap;
    const sideH = Math.max(colH(left.length), colH(right.length), boardH);
    const groupW = sideW * 2 + gap * 2 + boardW;
    const startX = Math.max(pad, Math.floor((width - groupW) / 2));
    const top = Math.max(pad, Math.floor((height - this.controlInset - sideH) / 2));

    if (me) {
      slots.push({
        view: me,
        x: startX + sideW + gap,
        y: top + Math.floor((sideH - boardH) / 2) + boardLabelH,
        cell,
        main: true,
        labelX: startX + sideW + gap,
        labelY: top + Math.floor((sideH - boardH) / 2),
        avatarSize: mobile ? 13 : 16
      });
    }

    const placeColumn = (list: PlayerView[], x: number) => {
      const stackH = colH(list.length);
      const y0 = top + Math.max(0, Math.floor((sideH - stackH) / 2));
      list.forEach((view, index) => {
        const y = y0 + index * (20 * miniCell + labelH + gap) + labelH;
        slots.push({
          view,
          x,
          y,
          cell: miniCell,
          main: false,
          labelX: x,
          labelY: y - labelH,
          avatarSize: Math.max(8, Math.min(12, miniCell + 3))
        });
      });
    };

    placeColumn(left, startX);
    placeColumn(right, startX + sideW + gap + boardW + gap);

    void rows;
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

    this.drawBackdrop(width, height);
    this.slots = this.computeLayout(width, height);
    for (const slot of this.slots) {
      this.drawBoard(slot);
      this.drawAvatar(slot);
    }
    this.syncLabels();
    this.syncBadges();
    this.syncZones();
  }

  /** Desktop-only 1~N target numbers on the enemy mini boards. */
  private syncBadges(): void {
    let index = 0;
    for (const slot of this.slots) {
      const enemyIndex = this.targetEnemies.indexOf(slot.view.id);
      if (slot.main || enemyIndex < 0 || !this.targetBadges || !slot.view.alive) continue;
      const label = this.badgeAt(index++);
      const size = Math.max(11, Math.min(20, Math.round(slot.cell * 1.25)));
      label.setText(String(enemyIndex + 1));
      label.setFontSize(size);
      label.setPosition(slot.x - Math.round(size * 0.62), slot.y - Math.round(size * 0.52));
      label.setColor(this.targetArmed ? '#fff1b8' : '#dce9ff');
      label.setBackgroundColor(this.targetArmed ? 'rgba(200,40,70,0.95)' : 'rgba(12,26,54,0.94)');
      label.setPadding(4, 1, 4, 1);
      label.setVisible(true);
    }
    for (; index < this.badgeLabels.length; index++) this.badgeLabels[index].setVisible(false);
  }

  private badgeAt(index: number): Phaser.GameObjects.Text {
    let label = this.badgeLabels[index];
    if (!label) {
      label = this.add.text(0, 0, '', {
        fontSize: '14px',
        color: '#dce9ff',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontStyle: 'bold'
      });
      label.setOrigin(0, 0);
      label.setDepth(5);
      this.badgeLabels[index] = label;
    }
    return label;
  }

  /**
   * Arcade wall behind the boards: a cobalt field, a faint pixel grid and
   * softly glowing tetromino silhouettes. Drawn once per canvas size (cached)
   * so it never costs a frame while the pieces move.
   */
  private drawBackdrop(width: number, height: number): void {
    const key = `${width}x${height}`;
    if (key === this.bgKey) return;
    this.bgKey = key;
    const bg = this.bg;
    bg.clear();

    // Layered cobalt bands instead of a flat fill (no gradient API needed).
    const bands = 14;
    for (let i = 0; i < bands; i++) {
      const t = i / (bands - 1);
      const color = Phaser.Display.Color.Interpolate.ColorWithColor(
        Phaser.Display.Color.ValueToColor(0x0a1633),
        Phaser.Display.Color.ValueToColor(0x03060f),
        bands - 1,
        i
      );
      void t;
      bg.fillStyle(Phaser.Display.Color.GetColor(color.r, color.g, color.b), 1);
      bg.fillRect(0, Math.floor((height / bands) * i), width, Math.ceil(height / bands) + 1);
    }

    // Pixel grid (blueprint feel, low contrast so boards stay dominant).
    const step = 28;
    bg.lineStyle(1, 0x2a4a8f, 0.16);
    for (let x = 0; x < width; x += step) bg.lineBetween(x, 0, x, height);
    for (let y = 0; y < height; y += step) bg.lineBetween(0, y, width, y);

    // Deterministic tetromino mosaic.
    let seed = Math.max(1, Math.floor(width * 7 + height * 13));
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    const colors = [0x3f6cd0, 0x2f8fb8, 0x7a5bd0, 0xb8823f, 0x2f9c8a, 0xb04a6a, 0x4a6fb8];
    const unit = Math.max(9, Math.min(18, Math.round(Math.min(width, height) / 46)));
    const count = Math.round((width * height) / 52000) + 6;
    for (let i = 0; i < count; i++) {
      const shape = WALL_SHAPES[Math.floor(rnd() * WALL_SHAPES.length)];
      const color = colors[Math.floor(rnd() * colors.length)];
      const ox = Math.round(rnd() * width);
      const oy = Math.round(rnd() * height);
      const alpha = 0.05 + rnd() * 0.06;
      for (let row = 0; row < shape.length; row++) {
        for (let col = 0; col < shape[row].length; col++) {
          if (!shape[row][col]) continue;
          const px = ox + col * (unit + 2);
          const py = oy + row * (unit + 2);
          bg.fillStyle(color, alpha);
          bg.fillRect(px, py, unit, unit);
          bg.lineStyle(1, color, alpha + 0.05);
          bg.strokeRect(px + 0.5, py + 0.5, unit - 1, unit - 1);
        }
      }
    }

    // Warm glow behind the centre column, like an arcade cabinet marquee.
    bg.fillStyle(0x1b3f8f, 0.18);
    bg.fillRect(width * 0.28, 0, width * 0.44, height);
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

    // Attack item armed: every enemy board invites a tap.
    const enemyIndex = this.targetEnemies.indexOf(view.id);
    if (enemyIndex >= 0 && this.targetArmed && view.alive) {
      const pulse = 0.55 + 0.35 * Math.sin(this.time.now / 160);
      g.lineStyle(3, 0xffd447, pulse);
      g.strokeRect(x - 2, y - 2, w + 4, h + 4);
      g.fillStyle(0xffd447, 0.06);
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
