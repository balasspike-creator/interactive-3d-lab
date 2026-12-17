/**
 * Pure hand gesture recognition module (no DOM, no Three.js dependencies).
 * - Zero passive handScale zoom (pointing/pinching/rotating/assembling NEVER changes camera zoom).
 * - Explicit, symmetric, 100% reversible 2-hand pinch zoom (hard clamped [4.4..13.5]).
 * - Strict conflict-free interaction state machine.
 * - Horizontal open-hand swipe with 1200ms cooldown (blocked while holding a part).
 */

import type { HandInteractionState, SwipeDirection } from './types.ts';

export interface Landmark {
  x: number;
  y: number;
  z: number;
}

export const CAMERA_ZOOM_LIMITS = {
  minDistance: 4.4,
  maxDistance: 13.5,
  defaultDistance: 8.6,
} as const;

export const GESTURE_THRESHOLDS = {
  /** Pinch engages when pinchRatio < 0.30 */
  pinchEngage: 0.30,
  /** Pinch releases when pinchRatio > 0.42 */
  pinchRelease: 0.42,
  /** Selection anchor locks when pinchRatio < 0.50 (pre-pinch anchor lock) */
  anchorLock: 0.50,
  /** Raw average finger extension mapped linearly from closed to open */
  opennessClosedRatio: 1.00,
  opennessOpenRatio: 1.88,
  /** Explode factor end-stop hysteresis */
  explodeZeroEnter: 0.12,
  explodeZeroExit: 0.18,
  explodeOneEnter: 0.88,
  explodeOneExit: 0.82,
  /** Swipe detection rules */
  swipeOpennessMin: 0.65,
  swipeAspectRatioRule: 1.75,
  swipeMinDisplacement: 0.15,
  swipeMinSpeed: 0.85,
  swipeCooldownMs: 1200,
  swipeWindowMs: 220,
  /** Minimum valid 2-hand separation to prevent division blowup */
  twoHandMinSpan: 0.06,
  /** Gentle deadzone around 1.0 for 2-hand pinch zoom stability */
  twoHandZoomDeadzone: 0.03,
} as const;

export interface Point2D {
  x: number;
  y: number;
}

export interface ExplodeHysteresisState {
  lockedAt: 'zero' | 'one' | 'none';
}

export interface SingleHandState {
  handScale: number;
  pinchRatio: number;
  isPinching: boolean;
  pinchJustStarted: boolean;
  pinchJustEnded: boolean;
  anchorLocked: boolean;
  cursorPoint: Point2D;
  selectionPoint: Point2D;
  openness: number;
  explodeFactor: number;
  pinchMidpoint: Point2D;
}

export interface TwoHandZoomState {
  active: boolean;
  justStarted: boolean;
  justEnded: boolean;
  /** Current isotropic distance between both pinch midpoints */
  distance: number;
  /** Baseline distance when both hands began pinching */
  baselineDistance: number;
  /** Symmetric ratio (current / baseline; > 1 means spreading apart = zoom IN) */
  ratio: number;
  /** Normalized progress indicator in [0..1] for visual distance HUD bar */
  barLevel: number;
  midpoint: Point2D;
}

export interface GestureFrame {
  state: HandInteractionState;
  handCount: number;
  /** Primary hand (when 1+ hands visible) */
  handScale: number;
  pinchRatio: number;
  isPinching: boolean;
  pinchJustStarted: boolean;
  pinchJustEnded: boolean;
  anchorLocked: boolean;
  /** Live index fingertip [0..1] (for dragging / rotating / cursor) */
  cursorPoint: Point2D;
  /** Anchor-locked selection point [0..1] (frozen once pinchRatio < 0.50) */
  selectionPoint: Point2D;
  /** Raw hand openness in [0..1] */
  openness: number;
  /** Openness mapped continuously to explodeFactor [0..1] with end-stop hysteresis */
  explodeFactor: number;
  /** Always 0 for single-hand interactions so zoom never drifts accidentally */
  zoomDelta: number;
  /** Explicit symmetric two-hand pinch zoom state */
  twoHandZoom: TwoHandZoomState;
  /** Horizontal open-hand swipe direction if triggered on this frame */
  swipe: SwipeDirection | null;
}

export function isoDist(a: Landmark | Point2D, b: Landmark | Point2D, aspect: number): number {
  const safeAspect = aspect > 0 && Number.isFinite(aspect) ? aspect : 4 / 3;
  return Math.hypot((a.x - b.x) * safeAspect, a.y - b.y);
}

export function computeHandScale(landmarks: readonly Landmark[], aspect: number): number {
  if (landmarks.length < 10) return 0;
  return isoDist(landmarks[0], landmarks[9], aspect);
}

export function computePinchRatio(landmarks: readonly Landmark[], aspect: number): number {
  const handScale = computeHandScale(landmarks, aspect);
  if (handScale < 1e-4 || landmarks.length < 9) return Number.POSITIVE_INFINITY;
  return isoDist(landmarks[4], landmarks[8], aspect) / handScale;
}

export function computePinchMidpoint(landmarks: readonly Landmark[]): Point2D {
  const thumb = landmarks[4] ?? { x: 0.5, y: 0.5 };
  const index = landmarks[8] ?? { x: 0.5, y: 0.5 };
  return {
    x: Math.max(0, Math.min(1, (thumb.x + index.x) * 0.5)),
    y: Math.max(0, Math.min(1, (thumb.y + index.y) * 0.5)),
  };
}

/**
 * Computes a reversible, symmetric, clamped camera distance for 2-hand pinch zoom.
 * Spreading hands apart (currentSpan > startSpan) decreases distance (zoom IN).
 * Bringing hands together (currentSpan < startSpan) increases distance (zoom OUT).
 * Returning currentSpan == startSpan restores the exact startDistance with zero drift!
 */
export function computeTwoHandZoomDistance(
  startDistance: number,
  startSpan: number,
  currentSpan: number,
  minDistance: number = CAMERA_ZOOM_LIMITS.minDistance,
  maxDistance: number = CAMERA_ZOOM_LIMITS.maxDistance,
): number {
  if (
    !Number.isFinite(startDistance) ||
    !Number.isFinite(startSpan) ||
    !Number.isFinite(currentSpan) ||
    startSpan < GESTURE_THRESHOLDS.twoHandMinSpan ||
    currentSpan < GESTURE_THRESHOLDS.twoHandMinSpan
  ) {
    return Math.max(minDistance, Math.min(maxDistance, startDistance));
  }

  const ratio = currentSpan / startSpan;
  if (Math.abs(ratio - 1) <= GESTURE_THRESHOLDS.twoHandZoomDeadzone) {
    return Math.max(minDistance, Math.min(maxDistance, startDistance));
  }

  // Exact inverse proportion: doubling hand span halves camera distance (symmetric & reversible)
  const target = startDistance / ratio;
  return Math.max(minDistance, Math.min(maxDistance, target));
}

/**
 * Estimates hand openness in [0..1] using scale- and rotation-invariant isotropic distances.
 */
export function computeHandOpenness(landmarks: readonly Landmark[], aspect: number): number {
  if (landmarks.length < 21) return 0;
  const handScale = computeHandScale(landmarks, aspect);
  if (handScale < 1e-4) return 0;

  const wrist = landmarks[0];
  const fingerTips = [8, 12, 16, 20] as const;
  let fingerSum = 0;
  for (const idx of fingerTips) {
    fingerSum += isoDist(wrist, landmarks[idx], aspect) / handScale;
  }
  const avgFingerRatio = fingerSum / fingerTips.length;
  const thumbRatio = isoDist(landmarks[4], landmarks[17], aspect) / handScale;

  const combinedRatio = avgFingerRatio * 0.80 + (thumbRatio * 1.28) * 0.20;
  const norm =
    (combinedRatio - GESTURE_THRESHOLDS.opennessClosedRatio) /
    (GESTURE_THRESHOLDS.opennessOpenRatio - GESTURE_THRESHOLDS.opennessClosedRatio);
  return Math.max(0, Math.min(1, norm));
}

/**
 * Maps openness [0..1] continuously to explodeFactor [0..1] with hysteresis deadzones
 * at both ends so the model locks firmly at 0% (assembled) and 100% (exploded).
 */
export function mapOpennessToExplode(
  openness: number,
  state?: ExplodeHysteresisState,
): number {
  const o = Math.max(0, Math.min(1, Number.isFinite(openness) ? openness : 0));

  if (state) {
    if (state.lockedAt === 'zero') {
      if (o <= GESTURE_THRESHOLDS.explodeZeroExit) return 0;
      state.lockedAt = 'none';
    } else if (state.lockedAt === 'one') {
      if (o >= GESTURE_THRESHOLDS.explodeOneExit) return 1;
      state.lockedAt = 'none';
    }

    if (o <= GESTURE_THRESHOLDS.explodeZeroEnter) {
      state.lockedAt = 'zero';
      return 0;
    }
    if (o >= GESTURE_THRESHOLDS.explodeOneEnter) {
      state.lockedAt = 'one';
      return 1;
    }
  } else {
    if (o <= GESTURE_THRESHOLDS.explodeZeroEnter) return 0;
    if (o >= GESTURE_THRESHOLDS.explodeOneEnter) return 1;
  }

  const span = GESTURE_THRESHOLDS.explodeOneEnter - GESTURE_THRESHOLDS.explodeZeroEnter;
  const t = (o - GESTURE_THRESHOLDS.explodeZeroEnter) / span;
  return Math.max(0, Math.min(1, t));
}

/**
 * Evaluates whether a displacement (dx, dy) over dtMs constitutes a strictly horizontal swipe.
 * Rule: |dx| * aspect > |dy| * 1.75
 */
export function evaluateHorizontalSwipe(
  dx: number,
  dy: number,
  dtMs: number,
  aspect: number,
): SwipeDirection | null {
  if (dtMs <= 0) return null;
  const safeAspect = aspect > 0 && Number.isFinite(aspect) ? aspect : 4 / 3;
  const isoDx = Math.abs(dx) * safeAspect;
  const absDy = Math.abs(dy);

  if (isoDx < GESTURE_THRESHOLDS.swipeMinDisplacement) return null;
  if (isoDx <= absDy * GESTURE_THRESHOLDS.swipeAspectRatioRule) return null;

  const speed = isoDx / (dtMs / 1000);
  if (speed < GESTURE_THRESHOLDS.swipeMinSpeed) return null;

  return dx < 0 ? 'next' : 'prev';
}

interface PalmSample {
  x: number;
  y: number;
  timeMs: number;
}

class SingleHandTracker {
  private pinching = false;
  private anchorLocked = false;
  private anchorPoint: Point2D = { x: 0.5, y: 0.5 };
  private explodeState: ExplodeHysteresisState = { lockedAt: 'zero' };

  public update(landmarks: readonly Landmark[], aspect: number): SingleHandState {
    const handScale = computeHandScale(landmarks, aspect);
    const pinchRatio = computePinchRatio(landmarks, aspect);
    const pinchMidpoint = computePinchMidpoint(landmarks);

    const indexTip = landmarks[8] ?? { x: 0.5, y: 0.5, z: 0 };
    const cursorPoint: Point2D = {
      x: Math.max(0, Math.min(1, indexTip.x)),
      y: Math.max(0, Math.min(1, indexTip.y)),
    };

    // Pre-Pinch Anchor Lock (< 0.50) freezes selectionPoint before pinch engages
    const wasAnchorLocked = this.anchorLocked;
    if (!this.pinching && pinchRatio < GESTURE_THRESHOLDS.anchorLock) {
      if (!wasAnchorLocked) {
        this.anchorPoint = { ...cursorPoint };
        this.anchorLocked = true;
      }
    } else if (!this.pinching && pinchRatio >= GESTURE_THRESHOLDS.anchorLock) {
      this.anchorLocked = false;
    }

    // Pinch hysteresis (< 0.30 engage, > 0.42 release)
    const wasPinching = this.pinching;
    if (!this.pinching && pinchRatio < GESTURE_THRESHOLDS.pinchEngage) {
      this.pinching = true;
      if (!wasAnchorLocked) {
        this.anchorPoint = { ...cursorPoint };
        this.anchorLocked = true;
      }
    } else if (this.pinching && pinchRatio > GESTURE_THRESHOLDS.pinchRelease) {
      this.pinching = false;
      if (pinchRatio >= GESTURE_THRESHOLDS.anchorLock) {
        this.anchorLocked = false;
      }
    }

    const selectionPoint: Point2D = this.anchorLocked
      ? { ...this.anchorPoint }
      : { ...cursorPoint };

    const openness = computeHandOpenness(landmarks, aspect);
    const explodeFactor = mapOpennessToExplode(openness, this.explodeState);

    return {
      handScale,
      pinchRatio,
      isPinching: this.pinching,
      pinchJustStarted: !wasPinching && this.pinching,
      pinchJustEnded: wasPinching && !this.pinching,
      anchorLocked: this.anchorLocked,
      cursorPoint,
      selectionPoint,
      openness,
      explodeFactor,
      pinchMidpoint,
    };
  }

  public reset(): void {
    this.pinching = false;
    this.anchorLocked = false;
    this.anchorPoint = { x: 0.5, y: 0.5 };
    this.explodeState = { lockedAt: 'zero' };
  }
}

export interface MultiHandOptions {
  /** True when the scene is currently dragging a 3D part (blocks swipe and model rotation) */
  isHoldingPart?: boolean;
  /** True when in Guided Assembly mode (suppresses accidental swipe if desired) */
  isAssemblyMode?: boolean;
}

export class HandGestureAnalyzer {
  private readonly primaryHand = new SingleHandTracker();
  private readonly secondaryHand = new SingleHandTracker();

  private palmHistory: PalmSample[] = [];
  private lastSwipeMs = -Infinity;

  private twoHandActive = false;
  private twoHandBaselineDist = 0;

  /**
   * Single-hand convenience update (kept clean for focused unit tests).
   */
  public update(
    landmarks: readonly Landmark[],
    timestampMs: number,
    aspect = 4 / 3,
    options?: MultiHandOptions,
  ): GestureFrame {
    return this.updateMulti([landmarks], timestampMs, aspect, options);
  }

  /**
   * Full multi-hand update supporting explicit 2-hand pinch zoom + single-hand state machine.
   */
  public updateMulti(
    hands: ReadonlyArray<readonly Landmark[]>,
    timestampMs: number,
    aspect = 4 / 3,
    options?: MultiHandOptions,
  ): GestureFrame {
    const validHands = hands.filter((h) => h.length >= 21);
    const emptyZoom: TwoHandZoomState = {
      active: false,
      justStarted: false,
      justEnded: this.twoHandActive,
      distance: 0,
      baselineDistance: 0,
      ratio: 1,
      barLevel: 0.5,
      midpoint: { x: 0.5, y: 0.5 },
    };

    if (validHands.length === 0) {
      this.primaryHand.reset();
      this.secondaryHand.reset();
      this.palmHistory.length = 0;
      this.twoHandActive = false;
      this.twoHandBaselineDist = 0;
      return {
        state: 'idle',
        handCount: 0,
        handScale: 0,
        pinchRatio: Number.POSITIVE_INFINITY,
        isPinching: false,
        pinchJustStarted: false,
        pinchJustEnded: false,
        anchorLocked: false,
        cursorPoint: { x: 0.5, y: 0.5 },
        selectionPoint: { x: 0.5, y: 0.5 },
        openness: 0,
        explodeFactor: 0,
        zoomDelta: 0,
        twoHandZoom: emptyZoom,
        swipe: null,
      };
    }

    // Order hands consistently left-to-right only when tracking two hands prevents swaps
    const h0 = validHands[0];
    const h1 = validHands[1];

    const s0 = this.primaryHand.update(h0, aspect);
    let s1: SingleHandState | null = null;
    if (h1) {
      s1 = this.secondaryHand.update(h1, aspect);
    } else {
      this.secondaryHand.reset();
    }

    // Check explicit 2-hand simultaneous pinch zoom
    const bothPinching = Boolean(s1 && s0.isPinching && s1.isPinching);
    const wasTwoHandActive = this.twoHandActive;
    let twoHandZoom: TwoHandZoomState = emptyZoom;

    if (bothPinching && s1) {
      const span = isoDist(s0.pinchMidpoint, s1.pinchMidpoint, aspect);
      const midpoint: Point2D = {
        x: (s0.pinchMidpoint.x + s1.pinchMidpoint.x) * 0.5,
        y: (s0.pinchMidpoint.y + s1.pinchMidpoint.y) * 0.5,
      };

      if (!wasTwoHandActive) {
        this.twoHandActive = true;
        this.twoHandBaselineDist = Math.max(GESTURE_THRESHOLDS.twoHandMinSpan, span);
      }

      const safeBase = Math.max(GESTURE_THRESHOLDS.twoHandMinSpan, this.twoHandBaselineDist);
      const ratio = span / safeBase;
      const barLevel = Math.max(0, Math.min(1, (span - 0.08) / 0.85));

      this.palmHistory.length = 0;

      twoHandZoom = {
        active: true,
        justStarted: !wasTwoHandActive,
        justEnded: false,
        distance: span,
        baselineDistance: safeBase,
        ratio,
        barLevel,
        midpoint,
      };

      return {
        state: 'two-hand-zoom',
        handCount: validHands.length,
        handScale: s0.handScale,
        pinchRatio: s0.pinchRatio,
        isPinching: true,
        pinchJustStarted: false,
        pinchJustEnded: false,
        anchorLocked: true,
        cursorPoint: s0.cursorPoint,
        selectionPoint: s0.selectionPoint,
        openness: s0.openness,
        explodeFactor: s0.explodeFactor,
        zoomDelta: 0,
        twoHandZoom,
        swipe: null,
      };
    }

    if (wasTwoHandActive) {
      this.twoHandActive = false;
      this.twoHandBaselineDist = 0;
      twoHandZoom = {
        ...emptyZoom,
        justEnded: true,
      };
      // Suppress false pinchJustStarted right as user lets go of one hand from 2-hand zoom
      this.palmHistory.length = 0;
      return {
        state: 'pointing',
        handCount: validHands.length,
        handScale: s0.handScale,
        pinchRatio: s0.pinchRatio,
        isPinching: s0.isPinching,
        pinchJustStarted: false,
        pinchJustEnded: false,
        anchorLocked: s0.anchorLocked,
        cursorPoint: s0.cursorPoint,
        selectionPoint: s0.selectionPoint,
        openness: s0.openness,
        explodeFactor: s0.explodeFactor,
        zoomDelta: 0,
        twoHandZoom,
        swipe: null,
      };
    }

    // Horizontal open-hand swipe detection (blocked while pinching or holding a part)
    let swipe: SwipeDirection | null = null;
    const isHoldingPart = Boolean(options?.isHoldingPart);
    const palmX = (h0[0].x + h0[5].x + h0[9].x + h0[13].x + h0[17].x) / 5;
    const palmY = (h0[0].y + h0[5].y + h0[9].y + h0[13].y + h0[17].y) / 5;

    if (s0.isPinching || isHoldingPart || s0.openness < GESTURE_THRESHOLDS.swipeOpennessMin) {
      this.palmHistory.length = 0;
    } else {
      this.palmHistory.push({ x: palmX, y: palmY, timeMs: timestampMs });
      const minTime = timestampMs - GESTURE_THRESHOLDS.swipeWindowMs;
      while (this.palmHistory.length > 0 && this.palmHistory[0].timeMs < minTime) {
        this.palmHistory.shift();
      }

      if (
        this.palmHistory.length >= 2 &&
        timestampMs - this.lastSwipeMs >= GESTURE_THRESHOLDS.swipeCooldownMs
      ) {
        const oldest = this.palmHistory[0];
        const dtMs = timestampMs - oldest.timeMs;
        const candidate = evaluateHorizontalSwipe(
          palmX - oldest.x,
          palmY - oldest.y,
          dtMs,
          aspect,
        );
        if (candidate !== null) {
          swipe = candidate;
          this.lastSwipeMs = timestampMs;
          this.palmHistory.length = 0;
        }
      }
    }

    let state: HandInteractionState = 'pointing';
    if (swipe !== null) {
      state = 'swipe';
    } else if (isHoldingPart) {
      state = 'dragging-part';
    } else if (s0.isPinching) {
      state = 'rotating-model';
    }

    return {
      state,
      handCount: validHands.length,
      handScale: s0.handScale,
      pinchRatio: s0.pinchRatio,
      isPinching: s0.isPinching,
      pinchJustStarted: s0.pinchJustStarted,
      pinchJustEnded: s0.pinchJustEnded,
      anchorLocked: s0.anchorLocked,
      cursorPoint: s0.cursorPoint,
      selectionPoint: s0.selectionPoint,
      openness: s0.openness,
      explodeFactor: s0.explodeFactor,
      // Single-hand zoom is strictly disabled to prevent accidental zoom-in lockups
      zoomDelta: 0,
      twoHandZoom,
      swipe,
    };
  }

  public reset(): void {
    this.primaryHand.reset();
    this.secondaryHand.reset();
    this.palmHistory.length = 0;
    this.twoHandActive = false;
    this.twoHandBaselineDist = 0;
    // Preserve lastSwipeMs across brief hand dropouts so cooldown cannot be bypassed
  }
}
