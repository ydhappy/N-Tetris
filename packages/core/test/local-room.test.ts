import { describe, expect, it } from 'vitest';
import { COLS, LocalRoomEngine, ROWS, createBoard, type GameEngine } from '../src/index.js';
import type { LocalPlayer } from '../src/local-room.js';

function soloRoom(seed = 7, players = 6): LocalRoomEngine {
  const configs = [{ name: '나' }];
  for (let i = 1; i < players; i++) configs.push({ name: `AI${i}`, bot: true });
  return new LocalRoomEngine({ mode: 'item', teamMode: 'solo', players: configs, seed });
}

describe('local room slots', () => {
  it('fills 1..6 numbered slots with bots', () => {
    const room = soloRoom();
    expect(room.players.map((p) => p.slot)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(room.players[0].bot).toBe(false);
    expect(room.players.slice(1).every((p) => p.bot)).toBe(true);
    expect(room.roomState('로컬 방').players).toHaveLength(6);
    expect(room.roomState('로컬 방').maxPlayers).toBe(6);
  });

  it('assigns balanced teams for 2:2 and 3:3', () => {
    const four = new LocalRoomEngine({
      mode: 'normal',
      teamMode: 'team2',
      players: [{ name: '나' }, { name: 'A', bot: true }, { name: 'B', bot: true }, { name: 'C', bot: true }]
    });
    expect(four.maxPlayers).toBe(4);
    expect(four.players.map((p) => p.team)).toEqual([0, 1, 0, 1]);

    const six = new LocalRoomEngine({
      mode: 'item',
      teamMode: 'team3',
      players: [
        { name: '나' },
        { name: 'A', bot: true },
        { name: 'B', bot: true },
        { name: 'C', bot: true },
        { name: 'D', bot: true },
        { name: 'E', bot: true }
      ]
    });
    expect(six.players.filter((p) => p.team === 0)).toHaveLength(3);
    expect(six.players.filter((p) => p.team === 1)).toHaveLength(3);
  });

  it('starts every board on the shared engine and exposes snapshots', () => {
    const room = soloRoom();
    room.start();
    const views = room.views();
    expect(views).toHaveLength(6);
    expect(views.map((v) => v.slot)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const view of views) {
      expect(view.alive).toBe(true);
      expect(view.engine.board).toHaveLength(ROWS);
      expect(view.engine.queue.length).toBeGreaterThan(0);
    }
  });
});

describe('local attack routing', () => {
  it('never sends attacks to a teammate', () => {
    const room = new LocalRoomEngine({
      mode: 'normal',
      teamMode: 'team2',
      players: [{ name: '나' }, { name: 'A', bot: true }, { name: 'B', bot: true }, { name: 'C', bot: true }],
      seed: 3
    });
    room.start();
    const internals = room as unknown as { routeAttack(from: LocalPlayer, amount: number): void };
    for (let i = 0; i < 20; i++) internals.routeAttack(room.players[0], 2);

    const targets = room
      .drainEffects()
      .filter((event) => event.t === 'attack')
      .map((event) => (event.t === 'attack' ? event.toId : ''));

    expect(targets.length).toBe(20);
    expect(targets.every((id) => id === room.players[1].id || id === room.players[3].id)).toBe(true);
    expect(room.players[2].engine!.pendingGarbage).toBe(0);
  });
});

describe('practice mode isolation', () => {
  it('keeps the practice board away from live players and items', () => {
    const room = soloRoom(11, 6);
    room.start();
    const self = room.players[0];
    self.engine!.alive = false;
    expect(room.beginPractice()).toBe(true);

    const selfView = room.views().find((v) => v.id === room.selfId)!;
    expect(selfView.practice).toBe(true);
    expect(selfView.alive).toBe(true);

    // Items can never be used from the practice board.
    self.engine!.items = ['+', 'B'];
    expect(room.useItem(2).ok).toBe(false);
    expect(self.engine!.items).toHaveLength(2);

    // A tetris on the practice board must not route garbage anywhere.
    const practice = (room as unknown as { practiceEngine: GameEngine }).practiceEngine;
    const board = createBoard();
    for (let y = ROWS - 4; y < ROWS; y++) {
      for (let x = 0; x < COLS - 1; x++) board[y][x] = { c: 'J', item: null };
    }
    practice.board = board;
    practice.active = { type: 'I', rot: 1, x: 7, y: ROWS - 7 };
    practice.hardDrop();
    room.update(16);

    const effects = room.drainEffects();
    expect(effects.some((event) => event.t === 'attack')).toBe(false);
    for (const player of room.players.slice(1)) {
      expect(player.engine!.pendingGarbage).toBe(0);
    }
  });

  it('finishes a solo match when one player is left', () => {
    const room = soloRoom(5, 2);
    room.start();
    room.players[1].engine!.alive = false;
    room.update(16);
    expect(room.status).toBe('finished');
    const result = room.takeResult();
    expect(result).not.toBeNull();
    expect(result!.ranking).toHaveLength(2);
    expect(result!.winnerSlots.length).toBeGreaterThan(0);
  });

  it('restarts cleanly with fresh boards', () => {
    const room = soloRoom(9, 2);
    room.start();
    room.players[0].engine!.score = 999;
    room.restart(42);
    expect(room.status).toBe('playing');
    expect(room.players[0].engine!.score).toBe(0);
    expect(room.players[0].engine!.alive).toBe(true);
  });

  it('keeps a one-player practice board endless', () => {
    const room = new LocalRoomEngine({
      mode: 'normal',
      teamMode: 'solo',
      players: [{ name: '나' }],
      seed: 3
    });
    room.start();
    room.players[0].engine!.alive = false;
    room.update(16);
    expect(room.status).toBe('playing');
    expect(room.inPractice).toBe(true);
    const view = room.views()[0];
    expect(view.practice).toBe(true);
    expect(view.alive).toBe(true);
  });
});
