import { describe, expect, it } from 'vitest';
import { AI_NICKNAMES, AI_ROOM_PRESETS, AiWorld } from '../src/index.js';

describe('AI 운영 관리 (local AI world)', () => {
  it('reports its switches, targets and residents', () => {
    const world = new AiWorld(AI_ROOM_PRESETS.length, 20261207);
    const state = world.state();
    expect(state.autoCreate).toBe(true);
    expect(state.targetRooms).toBe(AI_ROOM_PRESETS.length);
    expect(state.activeRooms).toBe(AI_ROOM_PRESETS.length);
    expect(state.waitingAi).toBe(state.targetWaiting);
    expect(state.rosterSize).toBe(AI_NICKNAMES.length);
    expect(state.rooms).toHaveLength(AI_ROOM_PRESETS.length);
    for (const room of state.rooms) {
      expect(room.playerCount).toBeGreaterThan(1);
      expect(room.playerCount).toBeLessThanOrEqual(room.maxPlayers);
    }
    expect(state.characters.length).toBeGreaterThan(0);
    for (const character of state.characters) {
      expect(AI_NICKNAMES).toContain(character.name);
      expect(character.tier).toBeGreaterThanOrEqual(1);
      expect(character.tier).toBeLessThanOrEqual(7);
      expect(['attacker', 'combo', 'stable', 'speed']).toContain(character.persona);
      expect(character.wins).toBeGreaterThanOrEqual(0);
      expect(character.losses).toBeGreaterThanOrEqual(0);
      expect(character.status === 'lobby' ? character.roomId === null : character.roomId !== null).toBe(true);
    }
  });

  it('opens and closes AI rooms to follow the target', () => {
    const world = new AiWorld(3, 11);
    expect(world.setSettings({ targetRooms: 1 }).activeRooms).toBe(1);
    expect(world.rooms).toHaveLength(1);
    expect(world.setSettings({ targetRooms: 4 }).activeRooms).toBe(4);
    expect(world.rooms).toHaveLength(4);
    // Clamped to the documented limits.
    expect(world.setSettings({ targetRooms: 99 }).activeRooms).toBe(6);
    expect(world.setSettings({ targetRooms: -4 }).activeRooms).toBe(1);
  });

  it('adjusts the lobby AI pool', () => {
    const world = new AiWorld(2, 22);
    expect(world.setSettings({ targetWaiting: 0 }).waitingAi).toBe(0);
    const seven = world.setSettings({ targetWaiting: 7 });
    expect(seven.waitingAi).toBe(7);
    expect(seven.characters.filter((c) => c.status === 'lobby')).toHaveLength(7);
    // A waiting AI is not seated in any room.
    const seated = new Set(world.rooms.flatMap((entry) => entry.room.players.map((p) => p.name)));
    for (const character of seven.characters.filter((c) => c.status === 'lobby')) {
      expect(seated.has(character.name)).toBe(false);
    }
    expect(world.setSettings({ targetWaiting: 99 }).waitingAi).toBe(20);
  });

  it('stops opening replacement rooms when auto-create is off', () => {
    const world = new AiWorld(2, 33);
    const state = world.setSettings({ autoCreate: false });
    expect(state.autoCreate).toBe(false);
    const first = world.rooms[0];
    expect(world.take(first.id)?.id).toBe(first.id);
    expect(world.rooms).toHaveLength(1);
    // Manual creation still works: the room waits for its 매치 시작 press.
    const manual = world.createRoom();
    expect(world.rooms).toHaveLength(2);
    expect(world.find(manual.id)?.room.status).toBe('waiting');
    expect(world.startMatch(manual.id)).toBe(true);
    expect(world.find(manual.id)?.room.status).toBe('playing');
    expect(world.startMatch(manual.id)).toBe(false); // already playing
  });

  it('creates, starts and dissolves AI rooms from the panel', () => {
    const world = new AiWorld(1, 44);
    const created = world.createRoom(AI_ROOM_PRESETS[1]);
    expect(world.rooms).toHaveLength(2);
    expect(created.mode).toBe(AI_ROOM_PRESETS[1].mode);
    // A waiting room starts on the next click (매치 시작).
    expect(created.room.status).toBe('waiting');
    expect(world.state().rooms.find((room) => room.id === created.id)?.status).toBe('waiting');
    expect(world.startMatch(created.id)).toBe(true);
    expect(created.room.status).toBe('playing');
    expect(world.dissolve(created.id)).toBe(true);
    expect(world.find(created.id)).toBeNull();
    expect(world.dissolve('nope')).toBe(false);
  });

  it('changes one character\'s difficulty and persona everywhere', () => {
    const world = new AiWorld(1, 55);
    const seated = world.rooms[0].room.players.find((player) => player.bot);
    expect(seated).toBeDefined();
    const name = seated!.name;
    const before = world.characterFor(name);
    expect(before).not.toBeNull();

    const state = world.setCharacter(name, { tier: 7, persona: 'attacker' });
    const after = state.characters.find((character) => character.name === name);
    expect(after?.tier).toBe(7);
    expect(after?.persona).toBe('attacker');
    // The live board swapped in a new controller with the new style.
    const live = world.rooms[0].room.players.find((player) => player.name === name);
    expect(live?.aiTier).toBe(7);
    expect(live?.persona).toBe('attacker');
    expect(live?.ai?.persona).toBe('attacker');

    // Only the number/type of the change matters: bad input is ignored.
    const clamped = world.setCharacter(name, { tier: 44, persona: 'nope' as never });
    const kept = clamped.characters.find((character) => character.name === name);
    expect(kept?.tier).toBe(7);
    expect(kept?.persona).toBe('attacker');
    expect(world.setCharacter('없는이름', { tier: 3 }).characters.some((c) => c.name === '없는이름')).toBe(false);
  });

  it('keeps playing matches by itself and grows the character records', () => {
    const world = new AiWorld(2, 66);
    const before = new Map(world.state().characters.map((c) => [c.name, c.wins + c.losses]));
    let played = false;
    for (let frame = 0; frame < 60 * 240 && !played; frame++) {
      world.update(16);
      played = world.state().characters.some((c) => (c.wins + c.losses) !== before.get(c.name));
    }
    expect(played).toBe(true);
  });
});
