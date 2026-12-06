import type { PieceType, Point, Rotation } from './types.js';

/**
 * Super Rotation System (SRS) definitions.
 *
 * Each piece has 4 rotation states. State 0 is the spawn state, 1 = R (one
 * clockwise turn), 2 = 180, 3 = L (one counter-clockwise turn). Cells are
 * expressed as offsets inside the piece's bounding box, with y growing down.
 */
export const SHAPES: Record<PieceType, readonly (readonly Point[])[]> = {
  I: [
    [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }],
    [{ x: 2, y: 0 }, { x: 2, y: 1 }, { x: 2, y: 2 }, { x: 2, y: 3 }],
    [{ x: 0, y: 2 }, { x: 1, y: 2 }, { x: 2, y: 2 }, { x: 3, y: 2 }],
    [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 2 }, { x: 1, y: 3 }]
  ],
  J: [
    [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 2 }],
    [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }],
    [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 2 }, { x: 1, y: 2 }]
  ],
  L: [
    [{ x: 2, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }],
    [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 0, y: 2 }],
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 2 }]
  ],
  O: [
    [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }]
  ],
  S: [
    [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }],
    [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }],
    [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 0, y: 2 }, { x: 1, y: 2 }],
    [{ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 2 }]
  ],
  T: [
    [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 1, y: 2 }],
    [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 1, y: 2 }],
    [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 2 }]
  ],
  Z: [
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }],
    [{ x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }, { x: 1, y: 2 }],
    [{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }],
    [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }, { x: 0, y: 2 }]
  ]
};

/** Wall kick offsets in screen coordinates (y down), official SRS tables. */
export type KickTable = Record<string, readonly Point[]>;

const p = (x: number, y: number): Point => ({ x, y });

/** JLSTZ kick table — 5 tests per transition, in order. */
export const KICKS_JLSTZ: KickTable = {
  '0>1': [p(0, 0), p(-1, 0), p(-1, -1), p(0, 2), p(-1, 2)],
  '1>0': [p(0, 0), p(1, 0), p(1, 1), p(0, -2), p(1, -2)],
  '1>2': [p(0, 0), p(1, 0), p(1, 1), p(0, -2), p(1, -2)],
  '2>1': [p(0, 0), p(-1, 0), p(-1, -1), p(0, 2), p(-1, 2)],
  '2>3': [p(0, 0), p(1, 0), p(1, -1), p(0, 2), p(1, 2)],
  '3>2': [p(0, 0), p(-1, 0), p(-1, 1), p(0, -2), p(-1, -2)],
  '3>0': [p(0, 0), p(-1, 0), p(-1, 1), p(0, -2), p(-1, -2)],
  '0>3': [p(0, 0), p(1, 0), p(1, -1), p(0, 2), p(1, 2)]
};

/** I piece kick table. */
export const KICKS_I: KickTable = {
  '0>1': [p(0, 0), p(-2, 0), p(1, 0), p(-2, 1), p(1, -2)],
  '1>0': [p(0, 0), p(2, 0), p(-1, 0), p(2, -1), p(-1, 2)],
  '1>2': [p(0, 0), p(-1, 0), p(2, 0), p(-1, -2), p(2, 1)],
  '2>1': [p(0, 0), p(1, 0), p(-2, 0), p(1, 2), p(-2, -1)],
  '2>3': [p(0, 0), p(2, 0), p(-1, 0), p(2, -1), p(-1, 2)],
  '3>2': [p(0, 0), p(-2, 0), p(1, 0), p(-2, 1), p(1, -2)],
  '3>0': [p(0, 0), p(1, 0), p(-2, 0), p(1, 2), p(-2, -1)],
  '0>3': [p(0, 0), p(-1, 0), p(2, 0), p(-1, -2), p(2, 1)]
};

export const PIECE_TYPES: readonly PieceType[] = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];

/** Colour used by every renderer (hex string). */
export const PIECE_COLORS: Record<PieceType | 'G', string> = {
  I: '#37d6f2',
  J: '#4a7dff',
  L: '#ff9a3c',
  O: '#ffd23f',
  S: '#46e07a',
  T: '#b46cff',
  Z: '#ff5177',
  G: '#5c6b8e'
};

export function kicksFor(type: PieceType, from: Rotation, to: Rotation): readonly Point[] {
  const table = type === 'I' ? KICKS_I : KICKS_JLSTZ;
  return table[`${from}>${to}`] ?? [p(0, 0)];
}

/** Bounding box of a rotation state (used for previews). */
export function pieceBounds(type: PieceType, rot: Rotation) {
  const cells = SHAPES[type][rot];
  let minX = 9;
  let maxX = -9;
  let minY = 9;
  let maxY = -9;
  for (const c of cells) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  return { minX, maxX, minY, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}
