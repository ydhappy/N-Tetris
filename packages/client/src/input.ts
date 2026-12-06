import { DEFAULT_INPUT, InputRepeater, type InputAction, type InputSettings } from '@ntetris/core';

export interface InputHooks {
  onIntent: (action: InputAction) => void;
  /** Use the leftmost item on player slot 1..6 (or self). */
  onItem: (slot: number) => void;
  onDiscard: () => void;
  onToggleChat: () => void;
  onPause?: () => void;
}

/**
 * Keyboard + touch input. DAS/ARR repeating is generated locally (the server
 * only ever sees discrete moves), which keeps latency identical for solo and
 * online play.
 */
export class InputController {
  private _enabled = true;
  settings: InputSettings = { ...DEFAULT_INPUT };

  private repeater = new InputRepeater(this.settings);
  private softHeld = false;
  private softTimer = 0;
  private readonly keyDown = (event: KeyboardEvent) => this.handleKeyDown(event);
  private readonly keyUp = (event: KeyboardEvent) => this.handleKeyUp(event);
  private readonly onBlur = () => this.reset();
  private readonly onVisibility = () => {
    // Switching tabs or apps drops keyup events; clear held keys so the piece
    // never keeps sliding when the player comes back.
    if (document.visibilityState === 'hidden') this.reset();
  };

  constructor(private hooks: InputHooks) {}

  get enabled(): boolean {
    return this._enabled;
  }

  /** Disabling input (chat focus, result screen, leaving) always releases keys. */
  set enabled(value: boolean) {
    if (this._enabled && !value) this.reset();
    this._enabled = value;
  }

  attach(): void {
    window.addEventListener('keydown', this.keyDown);
    window.addEventListener('keyup', this.keyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pagehide', this.onBlur);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  detach(): void {
    window.removeEventListener('keydown', this.keyDown);
    window.removeEventListener('keyup', this.keyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pagehide', this.onBlur);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.reset();
  }

  setSettings(settings: InputSettings): void {
    this.settings = settings;
    this.repeater.setSettings(settings);
  }

  reset(): void {
    this.repeater.reset();
    this.softHeld = false;
    this.softTimer = 0;
  }

  update(dt: number): void {
    if (!this.enabled) return;

    for (const dir of this.repeater.update(dt)) {
      this.hooks.onIntent({ type: 'move', dir });
    }

    if (this.softHeld) {
      const interval = 1000 / Math.max(1, this.settings.softDrop);
      this.softTimer += dt;
      let guard = 0;
      while (this.softTimer >= interval && guard++ < 12) {
        this.softTimer -= interval;
        this.hooks.onIntent({ type: 'softDrop' });
      }
    }
  }

  /* ---------------- keyboard ---------------- */

  private handleKeyDown(event: KeyboardEvent): void {
    const key = event.key;

    if (key === 'Escape') {
      event.preventDefault();
      // Releasing held DAS/ARR keys before moving focus prevents a stuck piece
      // sliding while the chat input is open.
      this.reset();
      this.hooks.onToggleChat();
      return;
    }
    if (!this.enabled) return;
    if (event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    switch (key) {
      case 'ArrowLeft':
        event.preventDefault();
        this.pressDir(-1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        this.pressDir(1);
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.softHeld = true;
        this.softTimer = 0;
        this.hooks.onIntent({ type: 'softDrop' });
        break;
      case 'ArrowUp':
      case 'x':
      case 'X':
        event.preventDefault();
        this.hooks.onIntent({ type: 'rotate', dir: 1 });
        break;
      case 'z':
      case 'Z':
        event.preventDefault();
        this.hooks.onIntent({ type: 'rotate', dir: -1 });
        break;
      case ' ':
        event.preventDefault();
        this.hooks.onIntent({ type: 'hardDrop' });
        break;
      case 'Shift':
      case 'c':
      case 'C':
        event.preventDefault();
        this.hooks.onIntent({ type: 'hold' });
        break;
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
      case '6':
        event.preventDefault();
        this.hooks.onItem(Number(key));
        break;
      case 'Insert':
      case 'Home':
      case 'PageUp':
        event.preventDefault();
        this.hooks.onItem(key === 'Insert' ? 1 : key === 'Home' ? 2 : 3);
        break;
      case 'Delete':
      case 'End':
      case 'PageDown':
        event.preventDefault();
        this.hooks.onItem(key === 'Delete' ? 4 : key === 'End' ? 5 : 6);
        break;
      case 'd':
      case 'D':
        event.preventDefault();
        this.hooks.onDiscard();
        break;
      default:
        break;
    }
  }

  private handleKeyUp(event: KeyboardEvent): void {
    if (!this.enabled) return;
    if (event.key === 'ArrowLeft') this.repeater.release(-1);
    if (event.key === 'ArrowRight') this.repeater.release(1);
    if (event.key === 'ArrowDown') {
      this.softHeld = false;
      this.softTimer = 0;
    }
  }

  pressDir(dir: -1 | 1): void {
    this.repeater.press(dir);
    this.hooks.onIntent({ type: 'move', dir });
  }

  releaseDir(dir: -1 | 1): void {
    this.repeater.release(dir);
  }

  /* ---------------- touch pad ---------------- */

  bindPad(root: HTMLElement): void {
    const buttons = root.querySelectorAll<HTMLButtonElement>('[data-act]');
    buttons.forEach((button) => {
      const act = button.dataset.act ?? '';
      const down = (event: PointerEvent) => {
        event.preventDefault();
        button.setPointerCapture?.(event.pointerId);
        this.padDown(act);
      };
      const up = (event: PointerEvent) => {
        event.preventDefault();
        this.padUp(act);
      };
      button.addEventListener('pointerdown', down);
      button.addEventListener('pointerup', up);
      button.addEventListener('pointercancel', up);
      button.addEventListener('lostpointercapture', up);
      button.addEventListener('contextmenu', (e) => e.preventDefault());
    });
  }

  private padDown(act: string): void {
    if (!this.enabled) return;
    switch (act) {
      case 'left':
        this.pressDir(-1);
        break;
      case 'right':
        this.pressDir(1);
        break;
      case 'down':
        this.softHeld = true;
        this.softTimer = 0;
        this.hooks.onIntent({ type: 'softDrop' });
        break;
      case 'cw':
        this.hooks.onIntent({ type: 'rotate', dir: 1 });
        break;
      case 'ccw':
        this.hooks.onIntent({ type: 'rotate', dir: -1 });
        break;
      case 'hard':
        this.hooks.onIntent({ type: 'hardDrop' });
        break;
      case 'hold':
        this.hooks.onIntent({ type: 'hold' });
        break;
      default:
        break;
    }
  }

  private padUp(act: string): void {
    if (act === 'left') this.repeater.release(-1);
    if (act === 'right') this.repeater.release(1);
    if (act === 'down') {
      this.softHeld = false;
      this.softTimer = 0;
    }
  }
}
