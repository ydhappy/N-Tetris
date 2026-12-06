/** Tiny WebAudio SFX kit — no audio assets, works offline. */
class AudioKit {
  private ctx: AudioContext | null = null;
  muted = false;
  volume = 0.7;

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
  }

  private ensure(): AudioContext | null {
    if (this.muted || this.volume <= 0.001) return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  /** Call from a user gesture so mobile browsers unlock audio. */
  unlock(): void {
    this.ensure();
  }

  private tone(freq: number, dur: number, type: OscillatorType = 'square', vol = 0.05, delay = 0): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const gainValue = vol * this.volume;
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, gainValue), start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  move(): void {
    this.tone(300, 0.03, 'square', 0.03);
  }
  rotate(): void {
    this.tone(520, 0.045, 'square', 0.035);
  }
  hold(): void {
    this.tone(600, 0.06, 'sine', 0.05);
  }
  lock(): void {
    this.tone(170, 0.05, 'square', 0.04);
  }
  clear(lines: number): void {
    if (lines >= 4) {
      [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.2, 'triangle', 0.06, i * 0.03));
    } else {
      this.tone(660 + lines * 110, 0.09, 'triangle', 0.06);
    }
  }
  tspin(): void {
    [784, 988, 1318].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.06, i * 0.03));
  }
  garbage(): void {
    this.tone(110, 0.16, 'sawtooth', 0.05);
  }
  item(): void {
    [880, 1174].forEach((f, i) => this.tone(f, 0.1, 'triangle', 0.05, i * 0.05));
  }
  attack(): void {
    this.tone(880, 0.07, 'square', 0.05);
  }
  ko(): void {
    this.tone(300, 0.18, 'sawtooth', 0.06);
    this.tone(200, 0.28, 'sawtooth', 0.06, 0.14);
  }
  win(): void {
    [523, 659, 784].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.06, i * 0.08));
  }
  chat(): void {
    this.tone(920, 0.05, 'sine', 0.04);
  }
}

export const audio = new AudioKit();
