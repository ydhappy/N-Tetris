import { describe, expect, it } from 'vitest';
import { AiWorld, AI_ROOM_PRESETS, seededAiRecord, AI_NICKNAMES } from '../src/index.js';

describe('AI lobby world', () => {
  it('opens one autonomous room per preset, each already playing', () => {
    const world = new AiWorld(AI_ROOM_PRESETS.length, 20261206);
    expect(world.rooms).toHaveLength(AI_ROOM_PRESETS.length);
    const states = world.roomStates();
    expect(states).toHaveLength(AI_ROOM_PRESETS.length);
    for (const state of states) {
      expect(state.players.length).toBeGreaterThan(1);
      expect(state.players.every((player) => player.isBot)).toBe(true);
      expect(state.playerCount).toBe(state.players.length);
    }
    for (const entry of world.rooms) {
      expect(entry.room.status).toBe('playing');
      expect(entry.room.players.every((player) => !!player.engine)).toBe(true);
    }
  });

  it('plays matches by itself and records wins and losses for the bots', () => {
    const world = new AiWorld(AI_ROOM_PRESETS.length, 20261206);
    const before = new Map<string, { wins: number; losses: number }>();
    for (const entry of world.rooms) {
      for (const player of entry.room.players) before.set(player.name, { ...world.recordFor(player.name) });
    }

    // Play lobby time at 60 Hz until a match has finished and been recorded.
    let changed = 0;
    for (let frame = 0; frame < 60 * 240 && changed === 0; frame++) {
      world.update(16);
      changed = 0;
      for (const [name, record] of before) {
        const now = world.recordFor(name);
        if (now.wins !== record.wins || now.losses !== record.losses) changed++;
      }
    }

    changed = 0;
    for (const [name, record] of before) {
      const now = world.recordFor(name);
      expect(now.wins).toBeGreaterThanOrEqual(record.wins);
      expect(now.losses).toBeGreaterThanOrEqual(record.losses);
      if (now.wins !== record.wins || now.losses !== record.losses) changed++;
    }
    expect(changed).toBeGreaterThan(0);

    // Every AI in the lobby is reachable as a 접속자 row with its record.
    const users = world.users();
    expect(users.length).toBeGreaterThan(0);
    for (const user of users) {
      expect(user.bot).toBe(true);
      expect(AI_NICKNAMES).toContain(user.name);
      expect(typeof user.wins).toBe('number');
      expect(typeof user.losses).toBe('number');
      expect(typeof user.tier).toBe('number');
      expect(user.tier).toBeGreaterThanOrEqual(1);
      expect(user.tier).toBeLessThanOrEqual(7);
      expect(['lobby', 'room', 'playing']).toContain(user.status);
    }

    // The resting AI pool is exactly the 대기 AI target.
    const waiting = users.filter((user) => user.status === 'lobby');
    expect(waiting).toHaveLength(world.settings.targetWaiting);
    expect(waiting.every((user) => user.roomId === null)).toBe(true);
  });

  it('hands a room to the player and keeps the lobby populated', () => {
    const world = new AiWorld();
    const first = world.rooms[0];
    const count = world.rooms.length;
    const taken = world.take(first.id);
    expect(taken?.id).toBe(first.id);
    expect(world.rooms).toHaveLength(count);
    expect(world.find(first.id)).toBeNull();
    expect(world.roomStates().some((room) => room.id === first.id)).toBe(false);
  });

  it('seeds a stable career per AI name', () => {
    const a = seededAiRecord('네오');
    const b = seededAiRecord('네오');
    const c = seededAiRecord('루나');
    expect(a).toEqual(b);
    expect(a.wins).toBeGreaterThan(0);
    expect(a.losses).toBeGreaterThan(0);
    expect(a).not.toEqual(c);
  });

  it('leaves a room alone once a human is seated in it', () => {
    const world = new AiWorld(1);
    const entry = world.rooms[0];
    const seated = entry.room.claimForHuman('나', undefined, 3);
    expect(seated).not.toBeNull();
    expect(entry.room.hasHuman).toBe(true);
    expect(entry.room.status).toBe('waiting');

    const scoreBefore = entry.room.players.map((player) => player.engine?.score ?? 0);
    for (let i = 0; i < 120; i++) world.update(16);
    // The AI world must not drive a room the player owns.
    expect(entry.room.status).toBe('waiting');
    expect(entry.room.players.map((player) => player.engine?.score ?? 0)).toEqual(scoreBefore);
  });
});
