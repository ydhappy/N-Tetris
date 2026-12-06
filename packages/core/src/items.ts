import { emptyRow, insertGarbage } from './board.js';
import type { Rng } from './rng.js';
import type { Cell, ItemCode } from './types.js';
import { COLS, ROWS } from './types.js';

export interface ItemDef {
  code: ItemCode;
  name: string;
  /** positive = helps the holder, negative = harms the receiver, neutral = special */
  kind: 'positive' | 'negative' | 'neutral';
  /**
   * Who the item is used on. A `self` item fires the moment its slot is
   * tapped; an `opponent` item arms and then fires at the enemy board the
   * player taps.
   */
  target: 'self' | 'opponent';
  desc: string;
}

export const ITEMS: Record<ItemCode, ItemDef> = {
  '+': {
    code: '+',
    name: '줄 추가',
    kind: 'negative',
    target: 'opponent',
    desc: '상대 필드에 방해 줄 2줄을 쌓습니다.'
  },
  C: {
    code: 'C',
    name: '줄 삭제',
    kind: 'positive',
    target: 'self',
    desc: '내 필드의 가장 아래 줄을 지웁니다. 아이템을 누르면 바로 사용됩니다.'
  },
  B: {
    code: 'B',
    name: '폭탄',
    kind: 'negative',
    target: 'opponent',
    desc: '상대 필드 하단에서 가장 많이 찬 4×4 칸을 폭파합니다.'
  },
  R: {
    code: 'R',
    name: '랜덤 제거',
    kind: 'positive',
    target: 'self',
    desc: '내 필드의 블록 8칸을 무작위로 지웁니다. 아이템을 누르면 바로 사용됩니다.'
  },
  G: {
    code: 'G',
    name: '중력 정리',
    kind: 'positive',
    target: 'self',
    desc: '내 필드의 블록을 아래로 압축합니다. 아이템을 누르면 바로 사용됩니다.'
  },
  Q: {
    code: 'Q',
    name: '지진',
    kind: 'negative',
    target: 'opponent',
    desc: '상대 필드의 모든 줄을 좌우로 1칸 흔듭니다.'
  },
  S: {
    code: 'S',
    name: '필드 스왑',
    kind: 'neutral',
    target: 'opponent',
    desc: '나와 상대의 필드를 맞바꿉니다.'
  },
  X: {
    code: 'X',
    name: '정화',
    kind: 'positive',
    target: 'self',
    desc: '나에게 대기 중인 방해 줄을 모두 지웁니다. 아이템을 누르면 바로 사용됩니다.'
  }
};

/** True when tapping the slot alone is enough (the effect lands on me). */
export function isSelfItem(code: ItemCode): boolean {
  return ITEMS[code]?.target === 'self';
}

/** True when the player must pick an opponent board after tapping. */
export function isOpponentItem(code: ItemCode): boolean {
  return ITEMS[code]?.target === 'opponent';
}

export const ITEM_CODES: ItemCode[] = ['+', 'C', 'B', 'R', 'G', 'Q', 'S', 'X'];

export interface ItemEffectResult {
  message: string;
  changed: boolean;
  /** The board could not take the effect without pushing blocks out. */
  overflow?: boolean;
}

export function lowestFilledRow(board: Cell[][]): number {
  for (let y = ROWS - 1; y >= 0; y--) {
    for (let x = 0; x < COLS; x++) {
      if (board[y][x]) return y;
    }
  }
  return -1;
}

function removeRow(board: Cell[][], y: number): void {
  board.splice(y, 1);
  board.unshift(emptyRow());
}

/** Clears the densest 4x4 window in the bottom 8 rows. */
export function bomb(board: Cell[][]): number {
  let bestX = -1;
  let bestY = -1;
  let bestCount = -1;

  for (let y = Math.max(0, ROWS - 8); y <= ROWS - 4; y++) {
    for (let x = 0; x <= COLS - 4; x++) {
      let count = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 4; dx++) {
          if (board[y + dy][x + dx]) count++;
        }
      }
      if (count > bestCount) {
        bestCount = count;
        bestX = x;
        bestY = y;
      }
    }
  }

  if (bestY < 0) return 0;
  for (let dy = 0; dy < 4; dy++) {
    for (let dx = 0; dx < 4; dx++) board[bestY + dy][bestX + dx] = null;
  }
  return bestCount;
}

export function randomClear(board: Cell[][], count: number, rng: Rng): number {
  const cells: Array<[number, number]> = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) if (board[y][x]) cells.push([y, x]);
  }
  for (let i = cells.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const tmp = cells[i];
    cells[i] = cells[j];
    cells[j] = tmp;
  }
  let removed = 0;
  for (const [y, x] of cells) {
    if (removed >= count) break;
    board[y][x] = null;
    removed++;
  }
  return removed;
}

export function compact(board: Cell[][]): void {
  for (let x = 0; x < COLS; x++) {
    const stack: Cell[] = [];
    for (let y = 0; y < ROWS; y++) {
      const cell = board[y][x];
      if (cell) stack.push(cell);
    }
    for (let y = ROWS - 1; y >= 0; y--) {
      board[y][x] = stack.length > 0 ? (stack.pop() as Cell) : null;
    }
  }
}

/** Shifts every row horizontally by one cell (wrapping) — the "quake" item. */
export function quake(board: Cell[][], rng: Rng): void {
  for (let y = 0; y < ROWS; y++) {
    const row = board[y];
    if (rng.next() < 0.5) {
      const last = row.pop() as Cell;
      row.unshift(last);
    } else {
      const first = row.shift() as Cell;
      row.push(first);
    }
  }
}

/**
 * Applies a board effect. 'S' (field swap) and 'X' (queue cleanse) are handled
 * by the engine/host because they involve state outside of a single board.
 */
export function applyBoardItem(code: ItemCode, board: Cell[][], rng: Rng): ItemEffectResult {
  switch (code) {
    case '+': {
      const res = insertGarbage(board, 2, rng);
      return {
        message: res.overflow ? '필드가 넘쳤습니다!' : '방해 줄 2줄',
        changed: !res.overflow,
        overflow: res.overflow
      };
    }
    case 'C': {
      const row = lowestFilledRow(board);
      if (row < 0) return { message: '지울 줄이 없습니다', changed: false };
      removeRow(board, row);
      return { message: '가장 아래 줄 제거', changed: true };
    }
    case 'B': {
      const n = bomb(board);
      return { message: `폭탄 ${n}칸 폭파`, changed: n > 0 };
    }
    case 'R': {
      const n = randomClear(board, 8, rng);
      return { message: `랜덤 ${n}칸 제거`, changed: n > 0 };
    }
    case 'G': {
      compact(board);
      return { message: '블록 아래로 압축', changed: true };
    }
    case 'Q': {
      quake(board, rng);
      return { message: '필드 지진', changed: true };
    }
    default:
      return { message: '', changed: false };
  }
}
