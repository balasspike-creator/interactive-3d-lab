/**
 * One Euro Filter (Casiez, Roussel & Vogel, CHI 2012)
 * Low-latency adaptive low-pass filter for noisy real-time signals in normalized [0..1] space.
 */

export interface OneEuroOptions {
  /** Minimum cutoff frequency in Hz (lower = smoother when stationary) */
  minCutoff: number;
  /** Speed coefficient (higher = faster response during quick movement) */
  beta: number;
  /** Cutoff frequency for the derivative estimate in Hz */
  dCutoff?: number;
  /** Clamp output values to [0..1] normalized space (default: true) */
  clamp01?: boolean;
}

function smoothingFactor(cutoffHz: number, dtSec: number): number {
  const safeCutoff = Math.max(1e-4, cutoffHz);
  const r = 2 * Math.PI * safeCutoff * dtSec;
  return r / (r + 1);
}

function clampUnit(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export class OneEuroFilter1D {
  public readonly minCutoff: number;
  public readonly beta: number;
  public readonly dCutoff: number;
  private readonly clamp01: boolean;

  private initialized = false;
  private lastTimeSec = 0;
  private prevRaw = 0;
  private prevFiltered = 0;
  private prevDeriv = 0;

  constructor(options: OneEuroOptions) {
    this.minCutoff = options.minCutoff;
    this.beta = options.beta;
    this.dCutoff = options.dCutoff ?? 1.0;
    this.clamp01 = options.clamp01 ?? true;
  }

  /**
   * Filters a sample at timestamp `timestampSec` (monotonically increasing seconds).
   */
  public filter(value: number, timestampSec: number): number {
    if (!Number.isFinite(value)) {
      return this.initialized ? this.prevFiltered : 0;
    }

    const x = this.clamp01 ? clampUnit(value) : value;

    if (!this.initialized || !Number.isFinite(timestampSec)) {
      this.initialized = true;
      this.lastTimeSec = Number.isFinite(timestampSec) ? timestampSec : 0;
      this.prevRaw = x;
      this.prevFiltered = x;
      this.prevDeriv = 0;
      return x;
    }

    let dt = timestampSec - this.lastTimeSec;
    if (dt <= 0) {
      return this.prevFiltered;
    }
    // If stream paused for a long time, re-anchor to avoid a giant stale derivative
    if (dt > 0.5) {
      this.lastTimeSec = timestampSec;
      this.prevRaw = x;
      this.prevFiltered = x;
      this.prevDeriv = 0;
      return x;
    }

    // Clamp extremely tiny intervals to protect derivative stability
    dt = Math.max(dt, 1 / 240);

    const rawDeriv = (x - this.prevRaw) / dt;
    const alphaD = smoothingFactor(this.dCutoff, dt);
    const filteredDeriv = alphaD * rawDeriv + (1 - alphaD) * this.prevDeriv;

    const adaptiveCutoff = this.minCutoff + this.beta * Math.abs(filteredDeriv);
    const alpha = smoothingFactor(adaptiveCutoff, dt);
    const filtered = alpha * x + (1 - alpha) * this.prevFiltered;
    const result = this.clamp01 ? clampUnit(filtered) : filtered;

    this.lastTimeSec = timestampSec;
    this.prevRaw = x;
    this.prevFiltered = result;
    this.prevDeriv = filteredDeriv;
    return result;
  }

  public get lastValue(): number {
    return this.prevFiltered;
  }

  public get isInitialized(): boolean {
    return this.initialized;
  }

  public reset(): void {
    this.initialized = false;
    this.lastTimeSec = 0;
    this.prevRaw = 0;
    this.prevFiltered = 0;
    this.prevDeriv = 0;
  }
}

export class OneEuroFilter2D {
  private readonly fx: OneEuroFilter1D;
  private readonly fy: OneEuroFilter1D;

  constructor(options: OneEuroOptions) {
    this.fx = new OneEuroFilter1D(options);
    this.fy = new OneEuroFilter1D(options);
  }

  public filter(x: number, y: number, timestampSec: number): { x: number; y: number } {
    return {
      x: this.fx.filter(x, timestampSec),
      y: this.fy.filter(y, timestampSec),
    };
  }

  public reset(): void {
    this.fx.reset();
    this.fy.reset();
  }
}

/** Responsive cursor / rotation filter preset in normalized [0..1] space */
export function createCursorFilter(): OneEuroFilter2D {
  return new OneEuroFilter2D({
    minCutoff: 1.45,
    beta: 3.2,
    dCutoff: 1.0,
    clamp01: true,
  });
}

/** Extra-smooth filter preset strictly tuned for explodeFactor (minCutoff = 0.7, beta = 1.2) */
export function createExplodeFilter(): OneEuroFilter1D {
  return new OneEuroFilter1D({
    minCutoff: 0.7,
    beta: 1.2,
    dCutoff: 1.0,
    clamp01: true,
  });
}
