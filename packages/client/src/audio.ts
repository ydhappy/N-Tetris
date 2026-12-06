/**
 * Procedural audio for N-Tetris — no audio files, no network requests.
 *
 * Everything is synthesized with the Web Audio API in the style of the
 * open-source `zzfx` micro-synth (one-shot oscillators with fast envelopes)
 * and a small step sequencer for the arcade background loop.
 *
 * Routing:
 *
 *     oscillator ─▶ sfxGain  ─┐
 *     sequencer  ─▶ bgmGain  ─┴─▶ AudioContext.destination
 *
 * Both gains are separate so the Settings popup can mute/adjust music and
 * sound effects independently and instantly. The context is created lazily
 * and resumed on the first pointer/key gesture (browser autoplay policy).
 */

type Wave = OscillatorType;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Equal-tempered MIDI note -> Hz. */
function hz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

/** 32-step arcade loop (MIDI notes, 0 = rest). */
const MELODY = [
  76, 0, 79, 81, 0, 79, 76, 0, 74, 0, 77, 79, 0, 77, 74, 0, 72, 0, 76, 79, 81, 79, 76, 0, 77, 76, 74,
  0, 72, 0, 67, 0
];

const BASS = [
  45, 0, 0, 0, 45, 0, 0, 0, 43, 0, 0, 0, 43, 0, 0, 0, 41, 0, 0, 0, 41, 0, 0, 0, 43, 0, 0, 0, 45, 0, 0,
  0
];

const STEP_SECONDS = 0.15;
const LOOKAHEAD_SECONDS = 0.18;

export class AudioKit {
  private ctx: AudioContext | null = null;
  private bgmGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;

  private bgmEnabled = true;
  private bgmLevel = 0.35;
  private sfxEnabled = true;
  private sfxLevel = 0.7;

  private sequencer: number | null = null;
  private nextStepTime = 0;
  private step = 0;
  private bgmStarted = false;
  private pageVisible = true;

  constructor() {
    if (typeof window !== 'undefined') {
      const unlock = () => this.unlock();
      window.addEventListener('pointerdown', unlock, { passive: true });
      window.addEventListener('keydown', unlock);
      document.addEventListener('visibilitychange', () => this.setPageVisible(document.visibilityState === 'visible'));
    }
  }

  /* ------------------------------------------------------------------ *
   * lifecycle / routing
   * ------------------------------------------------------------------ */

  private ensure(): AudioContext | null {
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        const ctx = new Ctor();
        this.bgmGain = ctx.createGain();
        this.sfxGain = ctx.createGain();
        this.bgmGain.gain.value = this.bgmTarget();
        this.sfxGain.gain.value = this.sfxTarget();
        this.bgmGain.connect(ctx.destination);
        this.sfxGain.connect(ctx.destination);
        this.ctx = ctx;
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended' && this.pageVisible) void this.ctx.resume();
    return this.ctx;
  }

  /** Call from the first user gesture; safe to call any number of times. */
  unlock(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    if (this.bgmStarted && this.bgmEnabled) this.startSequencer();
  }

  setPageVisible(visible: boolean): void {
    this.pageVisible = visible;
    if (!visible) {
      this.stopSequencer();
    } else if (this.bgmStarted && this.bgmEnabled) {
      this.startSequencer();
    }
  }

  /** Applies the saved profile settings (music / sfx switch + volume). */
  configure(options: { bgm: boolean; bgmVolume: number; sfx: boolean; sfxVolume: number }): void {
    this.bgmEnabled = options.bgm;
    this.bgmLevel = clamp01(options.bgmVolume);
    this.sfxEnabled = options.sfx;
    this.sfxLevel = clamp01(options.sfxVolume);
    this.applyGains();
    if (this.bgmEnabled && this.bgmStarted) this.startSequencer();
    else if (!this.bgmEnabled) this.stopSequencer();
  }

  setBgm(enabled: boolean, volume: number): void {
    this.bgmEnabled = enabled;
    this.bgmLevel = clamp01(volume);
    this.applyGains();
    if (enabled) {
      this.bgmStarted = true;
      this.unlock();
      this.startSequencer();
    } else {
      this.stopSequencer();
    }
  }

  setSfx(enabled: boolean, volume: number): void {
    this.sfxEnabled = enabled;
    this.sfxLevel = clamp01(volume);
    this.applyGains();
  }

  /** The match begins: the arcade loop is allowed to play. */
  onGameStart(): void {
    this.bgmStarted = true;
    if (!this.bgmEnabled) return;
    this.unlock();
    this.startSequencer();
  }

  private bgmTarget(): number {
    // The sequencer already keeps per-note gains low; this is the master bed.
    return this.bgmEnabled && this.pageVisible ? this.bgmLevel * 0.45 : 0;
  }

  private sfxTarget(): number {
    return this.sfxEnabled ? this.sfxLevel : 0;
  }

  private applyGains(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    this.bgmGain?.gain.setTargetAtTime(this.bgmTarget(), now, 0.05);
    this.sfxGain?.gain.setTargetAtTime(this.sfxTarget(), now, 0.02);
  }

  /* ------------------------------------------------------------------ *
   * BGM sequencer
   * ------------------------------------------------------------------ */

  private startSequencer(): void {
    const ctx = this.ensure();
    if (!ctx || this.sequencer !== null || !this.bgmEnabled || !this.pageVisible) return;
    if (ctx.state !== 'running') {
      // Still locked (no gesture yet). The next unlock() will start the loop.
      void ctx.resume();
      const now = ctx.state as AudioContextState;
      if (now !== 'running') return;
    }
    this.nextStepTime = ctx.currentTime + 0.08;
    this.step = 0;
    this.sequencer = window.setInterval(() => this.scheduleAhead(), 25);
  }

  private stopSequencer(): void {
    if (this.sequencer !== null) {
      window.clearInterval(this.sequencer);
      this.sequencer = null;
    }
    this.applyGains();
  }

  private scheduleAhead(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const horizon = ctx.currentTime + LOOKAHEAD_SECONDS;
    let guard = 0;
    while (this.nextStepTime < horizon && guard++ < 16) {
      this.playStep(this.step, this.nextStepTime);
      this.nextStepTime += STEP_SECONDS;
      this.step = (this.step + 1) % MELODY.length;
    }
  }

  private playStep(step: number, time: number): void {
    const lead = MELODY[step];
    const bass = BASS[step];
    if (lead > 0) this.note(hz(lead), time, STEP_SECONDS * 0.92, 'square', 0.05, this.bgmGain!, 0, -2);
    if (bass > 0) this.note(hz(bass), time, STEP_SECONDS * 1.6, 'triangle', 0.11, this.bgmGain!, 0, 0);
    // Soft off-beat hat every two steps keeps the arcade pulse without noise.
    if (step % 2 === 0) this.note(6200, time, 0.03, 'square', 0.012, this.bgmGain!, 0, -3000);
  }

  /* ------------------------------------------------------------------ *
   * one-shot synthesis
   * ------------------------------------------------------------------ */

  private note(
    frequency: number,
    when: number,
    duration: number,
    wave: Wave,
    peak: number,
    destination: AudioNode,
    delay = 0,
    slide = 0
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const start = when + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(Math.max(20, frequency), start);
    if (slide !== 0) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, frequency + slide), start + duration);
    }
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  /** zzfx-style one shot on the SFX bus. */
  private sfx(
    frequency: number,
    duration: number,
    wave: Wave = 'square',
    peak = 0.06,
    slide = 0,
    delay = 0
  ): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.sfxGain) return;
    this.note(frequency, ctx.currentTime, duration, wave, peak, this.sfxGain, delay, slide);
  }

  /* ------------------------------------------------------------------ *
   * SFX vocabulary
   * ------------------------------------------------------------------ */

  move(): void {
    this.sfx(300, 0.03, 'square', 0.05);
  }

  rotate(): void {
    this.sfx(520, 0.045, 'square', 0.06, 160);
  }

  softDrop(): void {
    this.sfx(220, 0.025, 'sine', 0.035);
  }

  /** Hard drop / lock. */
  lock(): void {
    this.sfx(170, 0.09, 'sawtooth', 0.07, -90);
  }

  /** Line clear: 1-2 lines, 3 lines, or the 4-line Tetris fanfare. */
  clear(lines: number): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    if (lines >= 4) {
      [72, 76, 79, 84, 88].forEach((note, i) => {
        this.note(hz(note), ctx.currentTime, 0.18, 'square', 0.07, this.sfxGain!, i * 0.055, 0);
      });
    } else if (lines === 3) {
      [72, 79, 84].forEach((note, i) => {
        this.note(hz(note), ctx.currentTime, 0.14, 'triangle', 0.07, this.sfxGain!, i * 0.05, 0);
      });
    } else {
      [67, 72].forEach((note, i) => {
        this.note(hz(note), ctx.currentTime, 0.1, 'triangle', 0.06, this.sfxGain!, i * 0.045, 0);
      });
    }
  }

  itemGain(): void {
    this.sfx(880, 0.07, 'triangle', 0.06, 440);
  }

  item(): void {
    this.sfx(700, 0.09, 'square', 0.06, 500);
  }

  attack(): void {
    this.sfx(990, 0.08, 'square', 0.06, -500);
  }

  /** Incoming garbage warning. */
  garbage(): void {
    this.sfx(140, 0.12, 'sawtooth', 0.07, -40);
    this.sfx(110, 0.16, 'sawtooth', 0.06, -30, 0.13);
  }

  win(): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    [60, 64, 67, 72, 76].forEach((note, i) => {
      this.note(hz(note), ctx.currentTime, 0.2, 'square', 0.07, this.sfxGain!, i * 0.1, 0);
    });
  }

  lose(): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    [60, 57, 53, 48].forEach((note, i) => {
      this.note(hz(note), ctx.currentTime, 0.22, 'sawtooth', 0.06, this.sfxGain!, i * 0.13, -20);
    });
  }

  chat(): void {
    this.sfx(920, 0.04, 'sine', 0.04);
  }
}

export const audio = new AudioKit();
