import { describe, expect, it } from 'vitest';
import {
  CURSOR_FILTER_PRESETS,
  createCursorFilter,
  createExplodeFilter,
  OneEuroFilter1D,
  OneEuroFilter2D,
} from '../src/one-euro-filter.ts';

describe('OneEuroFilter1D', () => {
  it('exposes exact extra-smooth parameters for explodeFactor preset', () => {
    const f = createExplodeFilter();
    expect(f.minCutoff).toBe(0.7);
    expect(f.beta).toBe(1.2);
  });

  it('initializes directly to the first clamped sample in [0..1]', () => {
    const f = createExplodeFilter();
    expect(f.filter(0.42, 0)).toBeCloseTo(0.42, 5);
    expect(f.isInitialized).toBe(true);

    f.reset();
    expect(f.isInitialized).toBe(false);
    expect(f.filter(1.8, 1)).toBe(1);
    f.reset();
    expect(f.filter(-0.5, 2)).toBe(0);
  });

  it('heavily attenuates high-frequency jitter around a stationary value', () => {
    const f = createExplodeFilter();
    const outputs: number[] = [];
    let t = 0;
    for (let i = 0; i < 60; i++) {
      const noisy = 0.5 + (i % 2 === 0 ? 0.04 : -0.04);
      outputs.push(f.filter(noisy, t));
      t += 1 / 30;
    }
    const inputVariance = 0.04;
    const tail = outputs.slice(20);
    const maxDev = Math.max(...tail.map((v) => Math.abs(v - 0.5)));
    expect(maxDev).toBeLessThan(inputVariance * 0.45);
  });

  it('reacts quickly to deliberate fast movement while remaining smooth', () => {
    const slow = new OneEuroFilter1D({ minCutoff: 0.7, beta: 0.0 });
    const adaptive = createExplodeFilter();

    slow.filter(0.1, 0);
    adaptive.filter(0.1, 0);

    let s = 0;
    let a = 0;
    for (let i = 1; i <= 10; i++) {
      const t = i / 30;
      s = slow.filter(0.95, t);
      a = adaptive.filter(0.95, t);
    }
    expect(a).toBeGreaterThan(s);
    expect(a).toBeGreaterThan(0.82);
  });

  it('ignores non-finite inputs and resets derivative after long pauses', () => {
    const f = createExplodeFilter();
    expect(f.filter(0.35, 1.0)).toBeCloseTo(0.35, 5);
    expect(f.filter(Number.NaN, 1.03)).toBeCloseTo(0.35, 5);
    expect(f.filter(0.8, 3.0)).toBeCloseTo(0.8, 5);
  });
});

describe('OneEuroFilter2D', () => {
  it('smooths independent X and Y channels cleanly', () => {
    const f = createCursorFilter();
    expect(f.filter(0.2, 0.8, 0)).toEqual({ x: 0.2, y: 0.8 });
    const next = f.filter(0.22, 0.78, 1 / 30);
    expect(next.x).toBeGreaterThan(0.2);
    expect(next.x).toBeLessThan(0.22);
    expect(next.y).toBeLessThan(0.8);
    expect(next.y).toBeGreaterThan(0.78);
    f.reset();
    const afterReset = new OneEuroFilter2D({ minCutoff: 1.0, beta: 1.0 });
    expect(afterReset.filter(0.5, 0.5, 5)).toEqual({ x: 0.5, y: 0.5 });
  });

  it('supports live parameter retuning across smooth, balanced, and responsive presets', () => {
    const smooth = createCursorFilter('smooth');
    const fast = createCursorFilter('responsive');
    smooth.filter(0.2, 0.2, 0);
    fast.filter(0.2, 0.2, 0);
    const sOut = smooth.filter(0.6, 0.6, 1 / 30);
    const fOut = fast.filter(0.6, 0.6, 1 / 30);
    expect(fOut.x).toBeGreaterThan(sOut.x);

    smooth.setParameters(
      CURSOR_FILTER_PRESETS.responsive.minCutoff,
      CURSOR_FILTER_PRESETS.responsive.beta,
      CURSOR_FILTER_PRESETS.responsive.dCutoff,
    );
    smooth.reset();
    smooth.filter(0.2, 0.2, 1);
    const retuned = smooth.filter(0.6, 0.6, 1 + 1 / 30);
    expect(retuned.x).toBeCloseTo(fOut.x, 4);
  });
});
