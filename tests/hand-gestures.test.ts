import { describe, expect, it } from 'vitest';
import {
  assignPersistentHands,
  CAMERA_ZOOM_LIMITS,
  computeHandOpenness,
  computeHandScale,
  computePalmCenter,
  computePinchProgress,
  computePinchRatio,
  computeTwoHandZoomDistance,
  evaluateHorizontalSwipe,
  GESTURE_THRESHOLDS,
  HandGestureAnalyzer,
  isoDist,
  mapOpennessToExplode,
  remapCameraActiveArea,
  type Landmark,
} from '../src/hand-gestures.ts';

function makeSyntheticHand(options: {
  cx?: number;
  cy?: number;
  scale?: number;
  open?: number;
  pinchDistFactor?: number;
  indexTipOffset?: { dx: number; dy: number };
  aspect?: number;
}): Landmark[] {
  const cx = options.cx ?? 0.5;
  const cy = options.cy ?? 0.5;
  const scale = options.scale ?? 0.2;
  const open = options.open ?? 1.0;
  const aspect = options.aspect ?? 4 / 3;
  const invA = 1 / aspect;

  const lms: Landmark[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));

  lms[0] = { x: cx, y: cy + scale * 0.5, z: 0 };
  lms[9] = { x: cx, y: cy - scale * 0.5, z: 0 };
  lms[5] = { x: cx - scale * 0.35 * invA, y: cy - scale * 0.42, z: 0 };
  lms[13] = { x: cx + scale * 0.32 * invA, y: cy - scale * 0.40, z: 0 };
  lms[17] = { x: cx + scale * 0.58 * invA, y: cy - scale * 0.26, z: 0 };

  const ext = 0.90 + open * 1.05;
  const tipXOffsets = [-0.55, -0.02, 0.42, 0.85];
  const tipIds = [8, 12, 16, 20];
  tipIds.forEach((id, i) => {
    const spread = 0.45 + open * 0.55;
    lms[id] = {
      x: cx + tipXOffsets[i] * scale * spread * invA,
      y: lms[0].y - scale * ext * (i === 3 ? 0.88 : 1.0),
      z: 0,
    };
  });

  if (options.indexTipOffset) {
    lms[8] = {
      x: lms[8].x + options.indexTipOffset.dx,
      y: lms[8].y + options.indexTipOffset.dy,
      z: 0,
    };
  }

  if (options.pinchDistFactor !== undefined) {
    lms[4] = {
      x: lms[8].x - options.pinchDistFactor * scale * invA,
      y: lms[8].y,
      z: 0,
    };
  } else {
    const thumbSpread = 0.5 + open * 0.95;
    lms[4] = {
      x: lms[17].x - scale * thumbSpread * invA,
      y: cy - scale * (0.1 + open * 0.25),
      z: 0,
    };
  }

  return lms;
}

describe('isotropic metrics', () => {
  it('scales horizontal deltas by aspect ratio', () => {
    const a = { x: 0.2, y: 0.5, z: 0 };
    const b = { x: 0.5, y: 0.5, z: 0 };
    expect(isoDist(a, b, 16 / 9)).toBeCloseTo(0.3 * (16 / 9), 5);
  });

  it('normalizes pinch ratio independently of hand size', () => {
    const small = makeSyntheticHand({ scale: 0.14, pinchDistFactor: 0.25 });
    const large = makeSyntheticHand({ scale: 0.34, pinchDistFactor: 0.25 });
    expect(computeHandScale(small, 4 / 3)).toBeCloseTo(0.14, 4);
    expect(computePinchRatio(small, 4 / 3)).toBeCloseTo(computePinchRatio(large, 4 / 3), 4);
  });
});

describe('openness to explodeFactor mapping', () => {
  it('maps closed fist near 0 and wide open hand near 1', () => {
    const closed = makeSyntheticHand({ open: 0 });
    const open = makeSyntheticHand({ open: 1 });
    expect(computeHandOpenness(closed, 4 / 3)).toBeLessThan(0.12);
    expect(computeHandOpenness(open, 4 / 3)).toBeGreaterThan(0.88);
  });

  it('locks firmly at 0% and 100% with hysteresis deadzones', () => {
    const state = { lockedAt: 'none' as const };
    expect(mapOpennessToExplode(0.08, state)).toBe(0);
    expect(state.lockedAt).toBe('zero');
    expect(mapOpennessToExplode(0.16, state)).toBe(0);
    expect(mapOpennessToExplode(0.50, state)).toBeGreaterThan(0.4);
    expect(mapOpennessToExplode(0.92, state)).toBe(1);
    expect(state.lockedAt).toBe('one');
    expect(mapOpennessToExplode(0.84, state)).toBe(1);
    expect(mapOpennessToExplode(0.76, state)).toBeLessThan(0.9);
  });
});

describe('pinch hysteresis, pre-pinch anchor lock, and zero passive zoom', () => {
  it('locks selectionPoint when pinchRatio < 0.50 and never emits accidental single-hand zoom', () => {
    const analyzer = new HandGestureAnalyzer();

    const h1 = makeSyntheticHand({ scale: 0.16, pinchDistFactor: 0.72 });
    const f1 = analyzer.update(h1, 0, 4 / 3);
    expect(f1.anchorLocked).toBe(false);
    expect(f1.zoomDelta).toBe(0);
    expect(f1.state).toBe('pointing');

    const h2 = makeSyntheticHand({ scale: 0.32, pinchDistFactor: 0.44, indexTipOffset: { dx: 0.01, dy: 0 } });
    const f2 = analyzer.update(h2, 35, 4 / 3);
    expect(f2.anchorLocked).toBe(true);
    expect(f2.zoomDelta).toBe(0); // large handScale jump MUST NOT trigger zoom!
    const lockedX = f2.selectionPoint.x;
    const lockedY = f2.selectionPoint.y;

    const h3 = makeSyntheticHand({ scale: 0.38, pinchDistFactor: 0.24, indexTipOffset: { dx: 0.07, dy: 0.05 } });
    const f3 = analyzer.update(h3, 70, 4 / 3);
    expect(f3.isPinching).toBe(true);
    expect(f3.pinchJustStarted).toBe(true);
    expect(f3.zoomDelta).toBe(0); // single-hand pinch MUST NOT zoom!
    expect(f3.state).toBe('rotating-model');
    expect(f3.selectionPoint.x).toBeCloseTo(lockedX, 5);
    expect(f3.selectionPoint.y).toBeCloseTo(lockedY, 5);

    const h4 = makeSyntheticHand({ scale: 0.22, pinchDistFactor: 0.36 });
    const f4 = analyzer.update(h4, 105, 4 / 3);
    expect(f4.isPinching).toBe(true);
    expect(f4.zoomDelta).toBe(0);

    // 1-frame spike above 0.42 must NOT accidentally drop a pinched part
    const h5Spike = makeSyntheticHand({ scale: 0.14, pinchDistFactor: 0.58 });
    const f5Spike = analyzer.update(h5Spike, 140, 4 / 3);
    expect(f5Spike.isPinching).toBe(true);
    expect(f5Spike.pinchJustEnded).toBe(false);

    // Second consecutive frame above 0.42 confirms intentional release
    const h5 = makeSyntheticHand({ scale: 0.14, pinchDistFactor: 0.58 });
    const f5 = analyzer.update(h5, 175, 4 / 3);
    expect(f5.isPinching).toBe(false);
    expect(f5.pinchJustEnded).toBe(true);
    expect(f5.anchorLocked).toBe(false);
    expect(f5.zoomDelta).toBe(0);
    expect(computePinchProgress(0.75)).toBe(0);
    expect(computePinchProgress(0.51)).toBeCloseTo(0.5, 2);
    expect(computePinchProgress(0.28)).toBe(1);
    expect(computePinchProgress(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('symmetric reversible 2-hand pinch zoom', () => {
  it('zooms in when spreading apart, zooms out when closing, restores exactly, and respects hard limits', () => {
    const startDist = 8.6;
    const startSpan = 0.40;

    // Spreading apart 1.5x -> zoom IN (smaller distance)
    const zoomedIn = computeTwoHandZoomDistance(startDist, startSpan, 0.60);
    expect(zoomedIn).toBeLessThan(startDist);
    expect(zoomedIn).toBeCloseTo(8.6 / 1.5, 4);

    // Bringing closer to 0.75x -> zoom OUT (larger distance)
    const zoomedOut = computeTwoHandZoomDistance(startDist, startSpan, 0.30);
    expect(zoomedOut).toBeGreaterThan(startDist);
    expect(zoomedOut).toBeCloseTo(8.6 / 0.75, 4);

    // Returning to exact baseline span -> exact start distance (zero drift!)
    expect(computeTwoHandZoomDistance(startDist, startSpan, startSpan)).toBeCloseTo(startDist, 6);

    // Hard safety clamps [4.4..13.5]
    expect(computeTwoHandZoomDistance(startDist, startSpan, 4.0)).toBe(CAMERA_ZOOM_LIMITS.minDistance);
    expect(computeTwoHandZoomDistance(startDist, startSpan, 0.08)).toBe(CAMERA_ZOOM_LIMITS.maxDistance);
    expect(CAMERA_ZOOM_LIMITS.minDistance).toBe(4.4);
    expect(CAMERA_ZOOM_LIMITS.maxDistance).toBe(13.5);
  });

  it('activates two-hand-zoom state cleanly when both hands pinch simultaneously and blocks swipe', () => {
    const analyzer = new HandGestureAnalyzer();
    const aspect = 4 / 3;

    const left = makeSyntheticHand({ cx: 0.32, pinchDistFactor: 0.22 });
    const right = makeSyntheticHand({ cx: 0.68, pinchDistFactor: 0.22 });
    const frameStart = analyzer.updateMulti([left, right], 0, aspect);
    expect(frameStart.state).toBe('two-hand-zoom');
    expect(frameStart.twoHandZoom.active).toBe(true);
    expect(frameStart.twoHandZoom.justStarted).toBe(true);
    expect(frameStart.swipe).toBeNull();

    const leftWide = makeSyntheticHand({ cx: 0.16, pinchDistFactor: 0.22 });
    const rightWide = makeSyntheticHand({ cx: 0.84, pinchDistFactor: 0.22 });
    const frameSpread = analyzer.updateMulti([leftWide, rightWide], 100, aspect);
    expect(frameSpread.state).toBe('two-hand-zoom');
    expect(frameSpread.twoHandZoom.ratio).toBeGreaterThan(1.5);
    expect(frameSpread.swipe).toBeNull();

    // 1-frame spike on one hand stays safely locked inside two-hand zoom;
    // 2nd consecutive open frame confirms intentional exit without false click.
    const rightReleased = makeSyntheticHand({ cx: 0.84, pinchDistFactor: 0.72 });
    const frameHold = analyzer.updateMulti([leftWide, rightReleased], 160, aspect);
    expect(frameHold.twoHandZoom.active).toBe(true);
    const frameEnd = analyzer.updateMulti([leftWide, rightReleased], 195, aspect);
    expect(frameEnd.twoHandZoom.active).toBe(false);
    expect(frameEnd.twoHandZoom.justEnded).toBe(true);
    expect(frameEnd.pinchJustStarted).toBe(false);
  });
});

describe('horizontal swipe, holding-part lock, and 1200ms cooldown', () => {
  it('rejects diagonal swipes that fail |dx| * aspect > |dy| * 1.75', () => {
    expect(evaluateHorizontalSwipe(0.22, 0.14, 160, 1.0)).toBeNull();
    expect(evaluateHorizontalSwipe(0.26, 0.10, 160, 1.0)).toBe('prev');
    expect(evaluateHorizontalSwipe(-0.26, 0.05, 160, 1.0)).toBe('next');
  });

  it('blocks swipe when holding a part and enforces 1200ms cooldown', () => {
    const analyzer = new HandGestureAnalyzer();
    const aspect = 4 / 3;
    expect(GESTURE_THRESHOLDS.swipeCooldownMs).toBe(1200);

    // Holding a part strictly blocks swipe and sets dragging-part state
    analyzer.update(makeSyntheticHand({ cx: 0.75, open: 1.0 }), 0, aspect, { isHoldingPart: true });
    const held = analyzer.update(makeSyntheticHand({ cx: 0.42, open: 1.0 }), 140, aspect, { isHoldingPart: true });
    expect(held.state).toBe('dragging-part');
    expect(held.swipe).toBeNull();

    // Free open hand triggers swipe
    analyzer.update(makeSyntheticHand({ cx: 0.75, open: 1.0 }), 300, aspect);
    const swipe1 = analyzer.update(makeSyntheticHand({ cx: 0.42, open: 1.0 }), 440, aspect);
    expect(swipe1.swipe).toBe('next');
    expect(swipe1.state).toBe('swipe');

    // Inside 1200ms cooldown (440 + 900 = 1340 < 1640) -> blocked
    analyzer.update(makeSyntheticHand({ cx: 0.75, open: 1.0 }), 1200, aspect);
    const blocked = analyzer.update(makeSyntheticHand({ cx: 0.42, open: 1.0 }), 1340, aspect);
    expect(blocked.swipe).toBeNull();

    // After 1200ms cooldown (1800 - 440 = 1360 >= 1200) -> allowed
    analyzer.update(makeSyntheticHand({ cx: 0.30, open: 1.0 }), 1660, aspect);
    const swipe2 = analyzer.update(makeSyntheticHand({ cx: 0.70, open: 1.0 }), 1800, aspect);
    expect(swipe2.swipe).toBe('prev');
  });
});

describe('persistent hand identity and active-area reach mapping', () => {
  it('prevents hand swapping when MediaPipe reverses array order mid-interaction', () => {
    const handLeft = makeSyntheticHand({ cx: 0.25, cy: 0.5, scale: 0.22 });
    const handRight = makeSyntheticHand({ cx: 0.75, cy: 0.5, scale: 0.18 });
    const aspect = 4 / 3;

    // Initial assignment selects larger (left) hand as primary
    const first = assignPersistentHands([handRight, handLeft], null, null, aspect);
    const pCenter = computePalmCenter(first.primary);
    const sCenter = computePalmCenter(first.secondary!);
    expect(pCenter.x).toBeLessThan(0.4);
    expect(sCenter.x).toBeGreaterThan(0.6);

    // Move hands slightly and flip detection array order [handRightMoved, handLeftMoved]
    const handLeftMoved = makeSyntheticHand({ cx: 0.28, cy: 0.51, scale: 0.17 });
    const handRightMoved = makeSyntheticHand({ cx: 0.72, cy: 0.49, scale: 0.24 });
    const second = assignPersistentHands([handRightMoved, handLeftMoved], pCenter, sCenter, aspect);
    expect(computePalmCenter(second.primary).x).toBeCloseTo(0.28, 1);
    expect(computePalmCenter(second.secondary!).x).toBeCloseTo(0.72, 1);
  });

  it('remaps inner webcam active area to full [0..1] screen edges safely', () => {
    expect(remapCameraActiveArea({ x: 0.1, y: 0.9 }, 0.1)).toEqual({ x: 0, y: 1 });
    expect(remapCameraActiveArea({ x: 0.5, y: 0.5 }, 0.12)).toEqual({ x: 0.5, y: 0.5 });
    expect(remapCameraActiveArea({ x: 0.02, y: 0.98 }, 0.12)).toEqual({ x: 0, y: 1 });
    expect(remapCameraActiveArea({ x: 0.25, y: 0.75 }, 0)).toEqual({ x: 0.25, y: 0.75 });
  });

  it('flags fast horizontal motion so explodeFactor does not spike during swipes', () => {
    const analyzer = new HandGestureAnalyzer();
    const aspect = 4 / 3;
    analyzer.update(makeSyntheticHand({ cx: 0.25, open: 1.0 }), 0, aspect);
    const fast = analyzer.update(makeSyntheticHand({ cx: 0.52, open: 1.0 }), 140, aspect);
    expect(fast.isFastHorizontalMove).toBe(true);
  });

  it('switches cleanly from pointing to rotate to 2-hand zoom and back without stale states', () => {
    const analyzer = new HandGestureAnalyzer();
    const aspect = 4 / 3;

    const p1 = analyzer.updateMulti([makeSyntheticHand({ cx: 0.4, pinchDistFactor: 0.7 })], 0, aspect);
    expect(p1.state).toBe('pointing');

    const p2 = analyzer.updateMulti([makeSyntheticHand({ cx: 0.4, pinchDistFactor: 0.2 })], 40, aspect);
    expect(p2.state).toBe('rotating-model');
    expect(p2.pinchJustStarted).toBe(true);

    const p3 = analyzer.updateMulti([
      makeSyntheticHand({ cx: 0.35, pinchDistFactor: 0.2 }),
      makeSyntheticHand({ cx: 0.65, pinchDistFactor: 0.2 }),
    ], 80, aspect);
    expect(p3.state).toBe('two-hand-zoom');

    const openBoth = [
      makeSyntheticHand({ cx: 0.35, pinchDistFactor: 0.72 }),
      makeSyntheticHand({ cx: 0.65, pinchDistFactor: 0.72 }),
    ];
    analyzer.updateMulti(openBoth, 120, aspect);
    const p4 = analyzer.updateMulti(openBoth, 155, aspect);
    expect(p4.state).toBe('pointing');
    expect(p4.twoHandZoom.justEnded).toBe(true);
    expect(p4.pinchJustStarted).toBe(false);
  });
});
