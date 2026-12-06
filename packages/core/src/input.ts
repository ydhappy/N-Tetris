import type { InputSettings } from './types.js';

/**
 * Turns "key is held" state into discrete move intents using DAS / ARR.
 *
 * The client calls `press` once when a key goes down (and applies the first
 * move itself), then feeds frame deltas into `update` and forwards every
 * returned step to the engine (or to the server).
 */
export class InputRepeater {
  private dir: -1 | 0 | 1 = 0;
  private timer = 0;
  private charged = false;

  constructor(private settings: InputSettings) {}

  setSettings(settings: InputSettings): void {
    this.settings = settings;
  }

  press(dir: -1 | 1): void {
    this.dir = dir;
    this.timer = 0;
    this.charged = false;
  }

  release(dir: -1 | 1): void {
    if (this.dir === dir) {
      this.dir = 0;
      this.timer = 0;
      this.charged = false;
    }
  }

  reset(): void {
    this.dir = 0;
    this.timer = 0;
    this.charged = false;
  }

  get direction(): -1 | 0 | 1 {
    return this.dir;
  }

  /** Returns the horizontal steps that should be applied this frame. */
  update(dt: number): Array<-1 | 1> {
    if (this.dir === 0) return [];
    const steps: Array<-1 | 1> = [];

    if (!this.charged) {
      this.timer += dt;
      if (this.timer >= this.settings.das) {
        this.charged = true;
        this.timer = 0;
        steps.push(this.dir);
      }
      return steps;
    }

    const arr = Math.max(8, this.settings.arr);
    this.timer += dt;
    let guard = 0;
    while (this.timer >= arr && guard++ < 12) {
      this.timer -= arr;
      steps.push(this.dir);
    }
    return steps;
  }
}

/** Soft drop repeat: how many cells to fall this frame at the given speed. */
export function softDropSteps(dt: number, cellsPerSecond: number): number {
  const interval = 1000 / Math.max(1, cellsPerSecond);
  return Math.max(0, Math.floor(dt / interval));
}
