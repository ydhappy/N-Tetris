/**
 * Procedural audio for N-Tetris — no audio files, no network requests.
 *
 * Everything is synthesized with the Web Audio API: four channels drive the
 * arcade background loop and layered one-shots carry the sound effects.
 *
 *     lead      (square, delayed vibrato)  ─┐
 *     harmony   (triangle arpeggio)        ─┤
 *     bass      (sawtooth pulse)           ─┼─▶ bgmGain ─┐
 *     drums     (noise kick/snare/hat)     ─┘            ├─▶ destination
 *     sfx layers (osc + noise)             ──▶ sfxGain ──┘
 *
 * The two buses are separate so the Settings popup mutes/adjusts music and
 * effects independently and instantly. The context is created lazily and
 * resumed on the first gesture (browser autoplay policy).
 */

type Wave = OscillatorType;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** Equal-tempered MIDI note -> Hz. */
function hz(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

/* ------------------------------------------------------------------ *
 * 64-step arrangement (16th notes at ~120 BPM, 4 bars)
 * ------------------------------------------------------------------ */

const LEAD: number[] = [
  // bar 1 (Am)
  76, 0, 79, 81, 0, 79, 76, 0, 74, 0, 77, 79, 0, 77, 74, 0,
  // bar 2 (F)
  72, 0, 76, 79, 81, 79, 76, 0, 77, 76, 74, 0, 72, 0, 67, 0,
  // bar 3 (C)
  76, 0, 79, 81, 0, 84, 81, 79, 76, 0, 74, 72, 0, 74, 76, 0,
  // bar 4 (G)
  77, 79, 81, 84, 0, 81, 79, 0, 76, 74, 72, 0, 74, 0, 72, 0
];

/** Chord-tone arpeggio, one note every two steps. */
const HARMONY: number[] = [
  69, 0, 72, 0, 76, 0, 72, 0, 69, 0, 72, 0, 76, 0, 72, 0,
  65, 0, 69, 0, 72, 0, 69, 0, 65, 0, 69, 0, 72, 0, 69, 0,
  67, 0, 72, 0, 76, 0, 72, 0, 67, 0, 72, 0, 76, 0, 72, 0,
  67, 0, 71, 0, 74, 0, 71, 0, 67, 0, 71, 0, 74, 0, 71, 0
];

/** Driving eighth-note bass line with an octave bounce. */
const BASS: number[] = [
  45, 0, 45, 0, 57, 0, 45, 0, 45, 0, 45, 0, 52, 0, 45, 0,
  41, 0, 41, 0, 53, 0, 41, 0, 41, 0, 41, 0, 48, 0, 41, 0,
  48, 0, 48, 0, 60, 0, 48, 0, 48, 0, 48, 0, 55, 0, 48, 0,
  43, 0, 43, 0, 55, 0, 43, 0, 43, 0, 43, 0, 50, 0, 43, 0
];

const STEP_SECONDS = 0.125;
const LOOKAHEAD_SECONDS = 0.22;

interface DrumHit {
  kick: boolean;
  snare: boolean;
  hat: boolean;
  openHat: boolean;
}

function drumsFor(step: number): DrumHit {
  const inBar = step % 16;
  return {
    kick: inBar === 0 || inBar === 8 || inBar === 11,
    snare: inBar === 4 || inBar === 12,
    hat: inBar % 2 === 0,
    openHat: inBar === 14
  };
}

export class AudioKit {
  private ctx: AudioContext | null = null;
  private bgmGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private noise: AudioBuffer | null = null;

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
    // The arrangement already keeps per-note gains low; this is the master bed.
    return this.bgmEnabled && this.pageVisible ? this.bgmLevel * 0.42 : 0;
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
    while (this.nextStepTime < horizon && guard++ < 24) {
      this.playStep(this.step, this.nextStepTime);
      this.nextStepTime += STEP_SECONDS;
      this.step = (this.step + 1) % LEAD.length;
    }
  }

  /** One 16th-note column of the four-channel arrangement. */
  private playStep(step: number, time: number): void {
    const bus = this.bgmGain;
    if (!bus) return;

    const intro = step < 16 ? 0.72 : 1; // bar 1 eases in, then full band

    const lead = LEAD[step];
    if (lead > 0) {
      this.note(hz(lead), time, STEP_SECONDS * 1.1, 'square', 0.05 * intro, bus, 0, 0, {
        vibrato: 5.2,
        attack: 0.004
      });
      // A quiet octave double makes the lead cut through on phone speakers.
      this.note(hz(lead + 12), time, STEP_SECONDS * 0.7, 'triangle', 0.022 * intro, bus);
    }

    const harmony = HARMONY[step];
    if (harmony > 0) {
      this.note(hz(harmony), time, STEP_SECONDS * 0.95, 'triangle', 0.036 * intro, bus, 0, 0, {
        attack: 0.006
      });
    }

    const bass = BASS[step];
    if (bass > 0) {
      this.note(hz(bass), time, STEP_SECONDS * 1.5, 'sawtooth', 0.055 * intro, bus, 0, 0, {
        attack: 0.004,
        lowpass: 900
      });
    }

    const drums = drumsFor(step);
    if (drums.kick) this.kick(time, bus, 0.32 * intro);
    if (drums.snare) this.snare(time, bus, 0.16 * intro);
    if (drums.hat) this.hat(time, bus, 0.05 * intro, false);
    if (drums.openHat) this.hat(time, bus, 0.07 * intro, true);
  }

  /* ------------------------------------------------------------------ *
   * percussion (white-noise + pitch-swept sine layers)
   * ------------------------------------------------------------------ */

  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noise) return this.noise;
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      // A touch of smoothing keeps the hats from sounding like static.
      last = (last + white) * 0.5;
      data[i] = last * 1.35;
    }
    this.noise = buffer;
    return buffer;
  }

  private kick(time: number, destination: AudioNode, peak: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.13);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.16);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(time);
    osc.stop(time + 0.18);
  }

  private snare(time: number, destination: AudioNode, peak: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 1300;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    src.start(time);
    src.stop(time + 0.11);
    // Body tone under the noise for a fatter arcade snare.
    this.note(190, time, 0.07, 'triangle', peak * 0.6, destination, 0, -60);
  }

  private hat(time: number, destination: AudioNode, peak: number, open: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 7200;
    const gain = ctx.createGain();
    const length = open ? 0.11 : 0.028;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + length);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    src.start(time);
    src.stop(time + length + 0.02);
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
    slide = 0,
    options: { attack?: number; vibrato?: number; lowpass?: number } = {}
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
    if (options.vibrato) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = options.vibrato;
      depth.gain.value = Math.max(1, frequency * 0.008);
      lfo.connect(depth);
      depth.connect(osc.frequency);
      lfo.start(start + 0.03);
      lfo.stop(start + duration + 0.02);
    }
    const attack = options.attack ?? 0.008;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    let tail: AudioNode = gain;
    if (options.lowpass) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = options.lowpass;
      gain.connect(filter);
      tail = filter;
    }
    osc.connect(gain);
    tail.connect(destination);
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

  /** Noise burst layered into a sound effect. */
  private sfxNoise(
    duration: number,
    peak: number,
    highpass: number,
    delay = 0,
    sweepTo?: number
  ): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.sfxGain) return;
    const start = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(highpass, start);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(Math.max(200, sweepTo), start + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    src.start(start);
    src.stop(start + duration + 0.02);
  }

  /* ------------------------------------------------------------------ *
   * SFX vocabulary
   * ------------------------------------------------------------------ */

  move(): void {
    this.sfx(320, 0.028, 'square', 0.045);
  }

  rotate(): void {
    this.sfx(520, 0.05, 'square', 0.055, 180);
    this.sfxNoise(0.03, 0.02, 4000);
  }

  softDrop(): void {
    this.sfx(210, 0.022, 'sine', 0.03);
  }

  /** Hard drop / lock: thump + click. */
  lock(): void {
    this.sfx(180, 0.09, 'sawtooth', 0.07, -110);
    this.sfx(90, 0.12, 'sine', 0.06, -30, 0.01);
    this.sfxNoise(0.05, 0.03, 1800);
  }

  /** Line clear: 1-2 lines, 3 lines, or the 4-line Tetris fanfare. */
  clear(lines: number): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.sfxGain) return;
    const now = ctx.currentTime;

    if (lines >= 4) {
      // Four-note brass fanfare + rising sparkle + crash.
      [72, 76, 79, 84, 88, 91].forEach((note, i) => {
        this.note(hz(note), now, 0.26, 'square', 0.075, this.sfxGain!, i * 0.05, 0);
        this.note(hz(note - 12), now, 0.2, 'triangle', 0.04, this.sfxGain!, i * 0.05, 0);
      });
      [60, 64, 67, 72].forEach((note, i) => {
        this.note(hz(note), now + 0.05, 0.3, 'sawtooth', 0.035, this.sfxGain!, i * 0.04, 0, {
          lowpass: 1400
        });
      });
      this.sfxNoise(0.34, 0.1, 900, 0.02, 260);
      return;
    }

    if (lines === 3) {
      [72, 76, 79, 84].forEach((note, i) => {
        this.note(hz(note), now, 0.16, 'square', 0.07, this.sfxGain!, i * 0.045, 0);
        this.note(hz(note + 12), now, 0.1, 'triangle', 0.025, this.sfxGain!, i * 0.045, 0);
      });
      this.sfxNoise(0.16, 0.05, 2200);
      return;
    }

    if (lines === 2) {
      [72, 79, 84].forEach((note, i) => {
        this.note(hz(note), now, 0.13, 'triangle', 0.07, this.sfxGain!, i * 0.045, 0);
      });
      this.sfxNoise(0.1, 0.035, 3000);
      return;
    }

    [67, 72].forEach((note, i) => {
      this.note(hz(note), now, 0.1, 'triangle', 0.065, this.sfxGain!, i * 0.04, 0);
    });
    this.sfxNoise(0.07, 0.03, 3600);
  }

  itemGain(): void {
    [84, 88, 91].forEach((note, i) => {
      this.sfx(hz(note), 0.08, 'triangle', 0.05, 0, i * 0.045);
    });
    this.sfxNoise(0.05, 0.02, 5000);
  }

  item(): void {
    this.sfx(700, 0.07, 'square', 0.055, 520);
    this.sfx(1050, 0.06, 'triangle', 0.035, 300, 0.05);
  }

  attack(): void {
    this.sfx(990, 0.09, 'square', 0.06, -520);
    this.sfxNoise(0.08, 0.03, 2600, 0, 800);
  }

  /** Incoming garbage warning. */
  garbage(): void {
    this.sfx(140, 0.13, 'sawtooth', 0.07, -50);
    this.sfx(110, 0.17, 'sawtooth', 0.06, -35, 0.13);
    this.sfxNoise(0.16, 0.04, 700, 0.02, 240);
  }

  /** Knocked out: falling sweep + low crash. */
  ko(): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.sfxGain) return;
    const now = ctx.currentTime;
    [72, 67, 63, 55, 48].forEach((note, i) => {
      this.note(hz(note), now, 0.22, 'sawtooth', 0.07, this.sfxGain!, i * 0.09, -40, { lowpass: 1200 });
    });
    this.sfxNoise(0.42, 0.07, 600, 0.05, 200);
  }

  win(): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.sfxGain) return;
    const now = ctx.currentTime;
    [60, 64, 67, 72, 76, 79, 84].forEach((note, i) => {
      this.note(hz(note), now, 0.3, 'square', 0.07, this.sfxGain!, i * 0.085, 0);
      this.note(hz(note - 12), now, 0.24, 'triangle', 0.035, this.sfxGain!, i * 0.085, 0);
    });
    this.sfxNoise(0.5, 0.06, 1200, 0.06, 300);
  }

  lose(): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensure();
    if (!ctx || !this.sfxGain) return;
    const now = ctx.currentTime;
    [60, 57, 53, 48].forEach((note, i) => {
      this.note(hz(note), now, 0.26, 'sawtooth', 0.06, this.sfxGain!, i * 0.13, -20, { lowpass: 1100 });
    });
    this.sfxNoise(0.5, 0.05, 500, 0.12, 160);
  }

  chat(): void {
    this.sfx(920, 0.04, 'sine', 0.04);
  }
}

export const audio = new AudioKit();
