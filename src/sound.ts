/**
 * Synthesized Web Audio feedback engine for the 3D Interactive Lab.
 * Zero external audio assets required; unlocks cleanly on first user gesture.
 */

export class LabAudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private lastHoverAt = 0;
  private lastExplodeTickAt = 0;
  private lastExplodeBucket = -1;
  private snapNoiseBuffer: AudioBuffer | null = null;
  private swipeNoiseBuffer: AudioBuffer | null = null;

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      try {
        this.ctx = new AudioCtor();
      } catch {
        return;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        /* ignore autoplay rejection until next gesture */
      });
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private ready(): AudioContext | null {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  /** Soft crystalline hover tick */
  public playHover(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastHoverAt < 95) return;
    const ctx = this.ready();
    if (!ctx) return;
    this.lastHoverAt = nowMs;

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(680, t);
    osc.frequency.exponentialRampToValueAtTime(920, t + 0.045);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.025, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  /** Subtle resonant chime when isolating/inspecting a part */
  public playSelect(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const freqs = [523.25, 783.99];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, t + idx * 0.025);
      gain.gain.setValueAtTime(0.0001, t + idx * 0.025);
      gain.gain.linearRampToValueAtTime(idx === 0 ? 0.045 : 0.025, t + idx * 0.025 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.025 + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t + idx * 0.025);
      osc.stop(t + idx * 0.025 + 0.2);
    });
  }

  /** Gentle muted release tone */
  public playDeselect(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(260, t + 0.09);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.028, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.11);
  }

  /** Subtle mechanical detent sound when crossing explodeFactor steps */
  public playExplodeTick(explodeFactor: number): void {
    const bucket = Math.round(explodeFactor * 12);
    if (bucket === this.lastExplodeBucket) return;
    const nowMs = performance.now();
    if (nowMs - this.lastExplodeTickAt < 65) return;

    this.lastExplodeBucket = bucket;
    this.lastExplodeTickAt = nowMs;

    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = 190 + explodeFactor * 240;
    osc.frequency.setValueAtTime(baseFreq, t);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.55, t + 0.032);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.022, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.038);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.042);
  }

  /** Subtle crisp tactile tick the exact instant a pinch engages */
  public playPinchEngage(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(340, t + 0.028);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.024, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.036);
  }

  private getNoiseBuffer(ctx: AudioContext, kind: 'snap' | 'swipe'): AudioBuffer {
    if (kind === 'snap' && this.snapNoiseBuffer) return this.snapNoiseBuffer;
    if (kind === 'swipe' && this.swipeNoiseBuffer) return this.swipeNoiseBuffer;

    const duration = kind === 'snap' ? 0.028 : 0.16;
    const len = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    const power = kind === 'snap' ? 2.6 : 1.0;
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, power);
    }

    if (kind === 'snap') this.snapNoiseBuffer = buffer;
    else this.swipeNoiseBuffer = buffer;
    return buffer;
  }

  /** Crisp tactile LEGO-style mechanical "clack" + harmonic lock chime */
  public playSnap(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    // 1. Short ABS plastic "clack" transient (cached bandpass noise burst)
    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx, 'snap');
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1750, t);
    bp.Q.value = 2.2;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.14, t);
    nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
    noise.connect(bp);
    bp.connect(nGain);
    nGain.connect(ctx.destination);
    noise.start(t);

    // 2. Resonant snap thud
    const click = ctx.createOscillator();
    const clickGain = ctx.createGain();
    click.type = 'triangle';
    click.frequency.setValueAtTime(460, t);
    click.frequency.exponentialRampToValueAtTime(110, t + 0.048);
    clickGain.gain.setValueAtTime(0.0001, t);
    clickGain.gain.linearRampToValueAtTime(0.12, t + 0.003);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
    click.connect(clickGain);
    clickGain.connect(ctx.destination);
    click.start(t);
    click.stop(t + 0.06);

    // 3. Subtle bright confirmation chime
    [659.25, 987.77].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      const start = t + 0.025 + i * 0.04;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.048, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    });
  }

  /** Soft guidance cue when user activates Hint or next step */
  public playHint(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, t);
    osc.frequency.exponentialRampToValueAtTime(880, t + 0.14);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.036, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.24);
  }

  /** Gentle muted low cue when dropping an out-of-order piece in Step-by-Step mode */
  public playStepError(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    [240, 190].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = t + i * 0.085;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.04, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.12);
    });
  }

  /** Warm major-9th arpeggio celebrating 100% assembly completion */
  public playComplete(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;
    const chord = [523.25, 659.25, 783.99, 987.77, 1174.66];

    chord.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i < 2 ? 'triangle' : 'sine';
      const start = t + i * 0.075;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.05, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.72);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.76);
    });
  }

  /** Airy whoosh sweep when switching models via swipe or buttons */
  public playSwipe(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx, 'swipe');

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, t);
    filter.frequency.exponentialRampToValueAtTime(1600, t + 0.14);
    filter.Q.value = 1.6;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.06, t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(t);
    noise.stop(t + 0.17);
  }

  /** Crisp UI click for buttons and air-cursor activation */
  public playUiClick(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(840, t);
    osc.frequency.exponentialRampToValueAtTime(520, t + 0.045);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.032, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  public dispose(): void {
    this.snapNoiseBuffer = null;
    this.swipeNoiseBuffer = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
