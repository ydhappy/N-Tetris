import { describe, expect, it } from 'vitest';
import { AI_NICKNAMES, COLS, LocalRoomEngine, ROWS, createBoard, type GameEngine } from '../src/index.js';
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

  it('keeps a one-player practice board endless (after 연습하기)', () => {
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
    // The KO overlay waits for the player: practice starts on demand.
    expect(room.inPractice).toBe(false);
    expect(room.beginPractice()).toBe(true);
    const view = room.views()[0];
    expect(view.practice).toBe(true);
    expect(view.alive).toBe(true);
  });
});

describe('host AI management', () => {
  it('lets the host add and remove AI bots (rank sets the difficulty)', () => {
    const room = new LocalRoomEngine({
      mode: 'solo',
      teamMode: 'solo',
      players: [{ name: '나' }],
      seed: 1
    });
    expect(room.players).toHaveLength(1);

    expect(room.addBot(3, room.hostId).ok).toBe(true);
    const bot = room.players.find((p) => p.slot === 3)!;
    expect(bot.bot).toBe(true);
    expect(bot.rankIndex).toBeGreaterThanOrEqual(0);
    expect(bot.rankIndex).toBeLessThanOrEqual(12);

    // A taken slot cannot be filled twice.
    expect(room.addBot(3, room.hostId).ok).toBe(false);

    expect(room.removeBot(3, room.hostId).ok).toBe(true);
    expect(room.players).toHaveLength(1);
    // The human slot can never be removed.
    expect(room.removeBot(1, room.hostId).ok).toBe(false);
  });

  it('rejects AI management from anyone but the host', () => {
    const room = new LocalRoomEngine({
      mode: 'solo',
      teamMode: 'solo',
      players: [{ name: '나' }, { name: 'AI', bot: true }],
      seed: 1
    });
    const outsider = 'local-2';
    const before = room.players.find((p) => p.slot === 2)!.rankIndex;
    expect(room.addBot(3, outsider).ok).toBe(false);
    expect(room.removeBot(2, outsider).ok).toBe(false);
    expect(room.players.find((p) => p.slot === 2)!.rankIndex).toBe(before);
  });

  it('fills empty slots, spreads company ranks and starts every bot', () => {
    const room = new LocalRoomEngine({
      mode: 'normal',
      teamMode: 'solo',
      players: [{ name: '나' }],
      seed: 1
    });
    expect(room.fillEmptyWithBots()).toBe(5);
    expect(room.players).toHaveLength(6);
    expect(room.players.slice(1).every((p) => p.bot)).toBe(true);
    expect(new Set(room.players.slice(1).map((p) => p.rankIndex)).size).toBeGreaterThan(1);

    room.start();
    expect(room.players.slice(1).every((p) => p.ai !== null && p.engine !== null)).toBe(true);

    // Once the match is running the roster is locked.
    expect(room.addBot(7, room.hostId).ok).toBe(false);
    expect(room.removeBot(2, room.hostId).ok).toBe(false);
  });
});

describe('room life cycle after a match', () => {
  it('keeps the room and roster after the result, ready for a rematch', () => {
    const room = soloRoom(21, 3);
    room.start();
    room.players[1].engine!.alive = false;
    room.players[2].engine!.alive = false;
    room.update(16);
    expect(room.status).toBe('finished');
    expect(room.takeResult()).not.toBeNull();

    // The room is not destroyed: everyone stays seated in it.
    room.returnToWaiting();
    expect(room.status).toBe('waiting');
    expect(room.players.map((p) => p.name)).toEqual([
      room.players[0].name,
      room.players[1].name,
      room.players[2].name
    ]);
    expect(room.players.every((p) => p.engine === null)).toBe(true);
    expect(room.canStart().ok).toBe(true);

    // A second match starts from the same room with fresh boards.
    room.start();
    expect(room.status).toBe('playing');
    expect(room.players[0].engine!.score).toBe(0);
    expect(room.players[0].engine!.alive).toBe(true);
  });

  it('shows the KO state before practice so the 연습하기 button can appear', () => {
    const room = soloRoom(22, 3);
    room.start();
    room.players[0].engine!.alive = false;
    room.update(16);
    expect(room.inPractice).toBe(false);
    expect(room.selfAlive).toBe(false);
    expect(room.beginPractice()).toBe(true);
    expect(room.inPractice).toBe(true);
  });
});

describe('item target selection', () => {
  it('fires self-only items immediately with useItemSelf', () => {
    const room = soloRoom(15, 3);
    room.start();
    const self = room.players[0];
    self.engine!.items = ['C', 'R'];
    const res = room.useItemSelf();
    expect(res.ok).toBe(true);
    expect(self.engine!.items).toEqual(['R']);
  });

  it('refuses to fire an attack item without a target board', () => {
    const room = soloRoom(16, 3);
    room.start();
    const self = room.players[0];
    self.engine!.items = ['B'];
    const res = room.useItemSelf();
    expect(res.ok).toBe(false);
    expect(self.engine!.items).toEqual(['B']);
  });

  it('needs an opponent board for an attack item', () => {
    const room = soloRoom(17, 3);
    room.start();
    const self = room.players[0];
    const enemy = room.players[1];
    self.engine!.items = ['B'];
    // A teammate/non-target slot is refused; an enemy slot accepts it.
    expect(room.useItem(enemy.slot).ok).toBe(true);
    expect(self.engine!.items).toHaveLength(0);
    expect(enemy.engine!.items).toHaveLength(0);
  });

  it('does not let a self-only item be thrown at an opponent slot', () => {
    const room = soloRoom(18, 3);
    room.start();
    const self = room.players[0];
    const enemy = room.players[1];
    self.engine!.items = ['C'];
    const res = room.useItem(enemy.slot);
    expect(res.ok).toBe(false);
    expect(self.engine!.items).toEqual(['C']);
  });

  it('tracks the highest combo in the match result', () => {
    const room = soloRoom(19, 2);
    room.start();
    room.players[0].engine!.maxCombo = 7;
    room.players[1].engine!.alive = false;
    room.update(16);
    const result = room.takeResult();
    expect(result).not.toBeNull();
    const row = result!.ranking.find((r) => r.id === room.players[0].id);
    expect(row?.maxCombo).toBe(7);
  });
});

describe('AI identities and human nickname rules', () => {
  it('fills every bot with a distinct reserved AI nickname and avatar', () => {
    const room = soloRoom(31, 6);
    const bots = room.players.filter((p) => p.bot);
    expect(bots).toHaveLength(5);
    expect(new Set(bots.map((b) => b.name)).size).toBe(5);
    for (const bot of bots) {
      expect(bot.avatarId).toBeTruthy();
      expect(AI_NICKNAMES).toContain(bot.name);
    }
  });

  it('adds each new AI with the next unused pool name', () => {
    const room = new LocalRoomEngine({
      mode: 'item',
      teamMode: 'solo',
      players: [{ name: '나' }],
      seed: 4
    });
    room.addBot(2, room.hostId);
    room.addBot(3, room.hostId);
    const names = room.players.filter((p) => p.bot).map((p) => p.name);
    expect(new Set(names).size).toBe(2);
    expect(names.every((name) => AI_NICKNAMES.includes(name))).toBe(true);
  });

  it('rejects a human renaming themselves to an AI nickname', () => {
    const room = soloRoom(32, 3);
    const botName = room.players.find((p) => p.bot)!.name;
    expect(room.setSelfName(botName).ok).toBe(false);
    expect(room.players[0].name).not.toBe(botName);
    expect(room.setSelfName('예링').ok).toBe(true);
    expect(room.players[0].name).toBe('예링');
  });

  it('stores the chosen mini-character on the room state', () => {
    const room = new LocalRoomEngine({
      mode: 'item',
      teamMode: 'solo',
      players: [{ name: '나', avatarId: 'fox' }],
      seed: 5
    });
    expect(room.roomState('방').players[0].avatarId).toBe('fox');
    room.start();
    expect(room.views()[0].avatarId).toBe('fox');
  });
});

describe('channels and even-team validation', () => {
  it('exposes the lobby channel on the room state', () => {
    const room = new LocalRoomEngine({
      mode: 'item',
      teamMode: 'solo',
      players: [{ name: '나' }],
      channel: 'ranked'
    });
    expect(room.channel).toBe('ranked');
    expect(room.roomState('방').channel).toBe('ranked');
  });

  it('refuses an uneven 2:2 roster until the slots are filled', () => {
    const four = new LocalRoomEngine({
      mode: 'normal',
      teamMode: 'team2',
      players: [{ name: '나' }, { name: 'A', bot: true }]
    });
    expect(four.canStart().ok).toBe(false);
    expect(four.fillEmptyWithBots()).toBe(2);
    expect(four.canStart().ok).toBe(true);
    expect(four.players.filter((p) => p.team === 0)).toHaveLength(2);
    expect(four.players.filter((p) => p.team === 1)).toHaveLength(2);
  });

  it('refuses an uneven 3:3 roster until the slots are filled', () => {
    const six = new LocalRoomEngine({
      mode: 'item',
      teamMode: 'team3',
      players: [{ name: '나' }, { name: 'A', bot: true }]
    });
    expect(six.canStart().ok).toBe(false);
    expect(six.fillEmptyWithBots()).toBe(4);
    expect(six.canStart().ok).toBe(true);
    expect(six.players.filter((p) => p.team === 0)).toHaveLength(3);
    expect(six.players.filter((p) => p.team === 1)).toHaveLength(3);
  });
});
