/**
 * Pure hand gesture recognition module (no DOM, no Three.js dependencies).
 * - Persistent hand identity matching (prevents MediaPipe index swaps during 2-hand tracking)
 * - Active-area reach remapping so hand reaches every screen corner effortlessly
 * - Zero passive handScale zoom (pointing/pinching/rotating/assembling NEVER changes camera zoom)
 * - Explicit, symmetric, 100% reversible 2-hand pinch zoom (hard clamped [4.4..13.5])
 * - Live drag midpoint vs pre-pinch anchor lock for pinpoint selection & smooth dragging
 * - Horizontal open-hand swipe with 1200ms cooldown (blocked while holding a part)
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
  /** Fast horizontal velocity threshold (suppresses accidental explode during swipes) */
  fastMoveSpeedThreshold: 0.52,
  /** Consecutive frames above pinchRelease required to release (prevents 1-frame motion-blur drops) */
  pinchReleaseConfirmFrames: 2,
  /** Minimum valid 2-hand separation to prevent division blowup */
  twoHandMinSpan: 0.06,
  /** Gentle deadzone around 1.0 for 2-hand pinch zoom stability */
  twoHandZoomDeadzone: 0.03,
  /** Default camera active margin so hand reaches screen corners comfortably */
  defaultActiveMargin: 0.11,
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
  /** Normalized pinch closing progress [0 = open, 1 = pinched] for proprioceptive ring feedback */
  pinchProgress: number;
  isPinching: boolean;
  pinchJustStarted: boolean;
  pinchJustEnded: boolean;
  anchorLocked: boolean;
  /** Index fingertip mapped into screen [0..1] */
  cursorPoint: Point2D;
  /** Thumb/index midpoint mapped into screen [0..1] (steadier during active pinch drags) */
  pinchMidpoint: Point2D;
  /** Anchor-locked selection point [0..1] (frozen once pinchRatio < 0.50 before pinch) */
  selectionPoint: Point2D;
  openness: number;
  explodeFactor: number;
  palmCenter: Point2D;
}

export interface TwoHandZoomState {
  active: boolean;
  justStarted: boolean;
  justEnded: boolean;
  distance: number;
  baselineDistance: number;
  ratio: number;
  barLevel: number;
  midpoint: Point2D;
}

export interface GestureFrame {
  state: HandInteractionState;
  handCount: number;
  handScale: number;
  pinchRatio: number;
  /** Normalized pinch closing progress [0 = open, 1 = pinched] */
  pinchProgress: number;
  isPinching: boolean;
  pinchJustStarted: boolean;
  pinchJustEnded: boolean;
  anchorLocked: boolean;
  /** Active cursor point (uses pinchMidpoint while pinched, indexTip while pointing) */
  cursorPoint: Point2D;
  /** Anchor-locked selection point [0..1] for precise click/pick */
  selectionPoint: Point2D;
  /** True when palm is moving fast horizontally (used to avoid accidental explode spikes) */
  isFastHorizontalMove: boolean;
  openness: number;
  explodeFactor: number;
  /** Always 0 for single-hand interactions so zoom never drifts accidentally */
  zoomDelta: number;
  twoHandZoom: TwoHandZoomState;
  swipe: SwipeDirection | null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Remaps normalized camera coordinates [margin .. 1 - margin] to full screen [0 .. 1].
 * Lets the user reach buttons on screen edges/corners without their hand exiting the webcam.
 */
export function remapCameraActiveArea(point: Point2D, margin: number): Point2D {
  const safeMargin = Math.max(0, Math.min(0.28, Number.isFinite(margin) ? margin : 0));
  if (safeMargin === 0) {
    return { x: clamp01(point.x), y: clamp01(point.y) };
  }
  const span = 1 - safeMargin * 2;
  return {
    x: clamp01((point.x - safeMargin) / span),
    y: clamp01((point.y - safeMargin) / span),
  };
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

/**
 * Maps raw pinchRatio to [0..1] progress (0 when >= 0.72 open, 1 when <= 0.30 pinched).
 */
export function computePinchProgress(pinchRatio: number): number {
  if (!Number.isFinite(pinchRatio)) return 0;
  const open = 0.72;
  const closed = GESTURE_THRESHOLDS.pinchEngage;
  return Math.max(0, Math.min(1, (open - pinchRatio) / (open - closed)));
}

export function computePinchMidpoint(landmarks: readonly Landmark[]): Point2D {
  const thumb = landmarks[4] ?? { x: 0.5, y: 0.5 };
  const index = landmarks[8] ?? { x: 0.5, y: 0.5 };
  return {
    x: clamp01((thumb.x + index.x) * 0.5),
    y: clamp01((thumb.y + index.y) * 0.5),
  };
}

export function computePalmCenter(landmarks: readonly Landmark[]): Point2D {
  if (landmarks.length < 18) return { x: 0.5, y: 0.5 };
  const x = (landmarks[0].x + landmarks[5].x + landmarks[9].x + landmarks[13].x + landmarks[17].x) / 5;
  const y = (landmarks[0].y + landmarks[5].y + landmarks[9].y + landmarks[13].y + landmarks[17].y) / 5;
  return { x: clamp01(x), y: clamp01(y) };
}

/**
 * Computes a reversible, symmetric, clamped camera distance for 2-hand pinch zoom.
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

  const target = startDistance / ratio;
  return Math.max(minDistance, Math.min(maxDistance, target));
}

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
  private releaseFrames = 0;
  private anchorPoint: Point2D = { x: 0.5, y: 0.5 };
  private explodeState: ExplodeHysteresisState = { lockedAt: 'zero' };

  public update(
    landmarks: readonly Landmark[],
    aspect: number,
    activeMargin: number,
  ): SingleHandState {
    const handScale = computeHandScale(landmarks, aspect);
    const pinchRatio = computePinchRatio(landmarks, aspect);
    const pinchProgress = computePinchProgress(pinchRatio);
    const palmCenter = computePalmCenter(landmarks);

    const rawIndex = landmarks[8] ?? { x: 0.5, y: 0.5, z: 0 };
    const cursorPoint = remapCameraActiveArea({ x: rawIndex.x, y: rawIndex.y }, activeMargin);
    const pinchMidpoint = remapCameraActiveArea(computePinchMidpoint(landmarks), activeMargin);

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

    // Pinch hysteresis (< 0.30 engage, > 0.42 release confirmed over consecutive frames)
    const wasPinching = this.pinching;
    if (!this.pinching && pinchRatio < GESTURE_THRESHOLDS.pinchEngage) {
      this.pinching = true;
      this.releaseFrames = 0;
      if (!wasAnchorLocked) {
        this.anchorPoint = { ...cursorPoint };
        this.anchorLocked = true;
      }
    } else if (this.pinching) {
      if (pinchRatio > GESTURE_THRESHOLDS.pinchRelease) {
        this.releaseFrames++;
        if (this.releaseFrames >= GESTURE_THRESHOLDS.pinchReleaseConfirmFrames) {
          this.pinching = false;
          this.releaseFrames = 0;
          if (pinchRatio >= GESTURE_THRESHOLDS.anchorLock) {
            this.anchorLocked = false;
          }
        }
      } else {
        this.releaseFrames = 0;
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
      pinchProgress,
      isPinching: this.pinching,
      pinchJustStarted: !wasPinching && this.pinching,
      pinchJustEnded: wasPinching && !this.pinching,
      anchorLocked: this.anchorLocked,
      cursorPoint,
      pinchMidpoint,
      selectionPoint,
      openness,
      explodeFactor,
      palmCenter,
    };
  }

  public reset(): void {
    this.pinching = false;
    this.anchorLocked = false;
    this.releaseFrames = 0;
    this.anchorPoint = { x: 0.5, y: 0.5 };
    this.explodeState = { lockedAt: 'zero' };
  }
}

export interface MultiHandOptions {
  /** True when the scene is currently dragging a 3D part (blocks swipe and model rotation) */
  isHoldingPart?: boolean;
  /** True when in Guided Assembly mode */
  isAssemblyMode?: boolean;
  /** Active camera margin [0..0.28] to map inner camera area to full screen */
  activeMargin?: number;
}

/**
 * Matches newly detected hands to previous primary/secondary centers so MediaPipe
 * detection-order flips NEVER swap hand identities mid-pinch or mid-zoom.
 */
export function assignPersistentHands(
  validHands: ReadonlyArray<readonly Landmark[]>,
  prevPrimary: Point2D | null,
  prevSecondary: Point2D | null,
  aspect: number,
): { primary: readonly Landmark[]; secondary: readonly Landmark[] | null } {
  if (validHands.length === 1) {
    return { primary: validHands[0], secondary: null };
  }

  const a = validHands[0];
  const b = validHands[1];
  const ca = computePalmCenter(a);
  const cb = computePalmCenter(b);

  if (prevPrimary && prevSecondary) {
    const stayCost = isoDist(ca, prevPrimary, aspect) + isoDist(cb, prevSecondary, aspect);
    const swapCost = isoDist(cb, prevPrimary, aspect) + isoDist(ca, prevSecondary, aspect);
    return swapCost < stayCost
      ? { primary: b, secondary: a }
      : { primary: a, secondary: b };
  }

  if (prevPrimary) {
    return isoDist(cb, prevPrimary, aspect) < isoDist(ca, prevPrimary, aspect)
      ? { primary: b, secondary: a }
      : { primary: a, secondary: b };
  }

  // Fresh 2-hand entry: pick the larger (closer/dominant) hand as primary
  return computeHandScale(b, aspect) > computeHandScale(a, aspect)
    ? { primary: b, secondary: a }
    : { primary: a, secondary: b };
}

export class HandGestureAnalyzer {
  private readonly primaryHand = new SingleHandTracker();
  private readonly secondaryHand = new SingleHandTracker();

  private prevPrimaryPalm: Point2D | null = null;
  private prevSecondaryPalm: Point2D | null = null;

  private palmHistory: PalmSample[] = [];
  private lastSwipeMs = -Infinity;

  private twoHandActive = false;
  private twoHandBaselineDist = 0;

  public update(
    landmarks: readonly Landmark[],
    timestampMs: number,
    aspect = 4 / 3,
    options?: MultiHandOptions,
  ): GestureFrame {
    return this.updateMulti([landmarks], timestampMs, aspect, options);
  }

  public updateMulti(
    hands: ReadonlyArray<readonly Landmark[]>,
    timestampMs: number,
    aspect = 4 / 3,
    options?: MultiHandOptions,
  ): GestureFrame {
    const activeMargin = options?.activeMargin ?? 0;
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
      this.reset();
      return {
        state: 'idle',
        handCount: 0,
        handScale: 0,
        pinchRatio: Number.POSITIVE_INFINITY,
        pinchProgress: 0,
        isPinching: false,
        pinchJustStarted: false,
        pinchJustEnded: false,
        anchorLocked: false,
        cursorPoint: { x: 0.5, y: 0.5 },
        selectionPoint: { x: 0.5, y: 0.5 },
        isFastHorizontalMove: false,
        openness: 0,
        explodeFactor: 0,
        zoomDelta: 0,
        twoHandZoom: emptyZoom,
        swipe: null,
      };
    }

    // Persistent hand identity lock (zero mid-frame hand swapping!)
    const assigned = assignPersistentHands(
      validHands,
      this.prevPrimaryPalm,
      this.prevSecondaryPalm,
      aspect,
    );

    const s0 = this.primaryHand.update(assigned.primary, aspect, activeMargin);
    this.prevPrimaryPalm = s0.palmCenter;

    let s1: SingleHandState | null = null;
    if (assigned.secondary) {
      s1 = this.secondaryHand.update(assigned.secondary, aspect, activeMargin);
      this.prevSecondaryPalm = s1.palmCenter;
    } else {
      this.secondaryHand.reset();
      this.prevSecondaryPalm = null;
    }

    // Use steadier pinchMidpoint when actively pinched; index fingertip when pointing
    const activeCursorPoint = s0.isPinching ? s0.pinchMidpoint : s0.cursorPoint;

    // 1. Explicit 2-hand simultaneous pinch zoom
    const bothPinching = Boolean(s1 && s0.isPinching && s1.isPinching);
    const wasTwoHandActive = this.twoHandActive;
    let twoHandZoom: TwoHandZoomState = emptyZoom;

    if (bothPinching && s1) {
      // Measure true raw pinch midpoint distance in camera aspect space (independent of margin clamp!)
      const rawMid0 = computePinchMidpoint(assigned.primary);
      const rawMid1 = computePinchMidpoint(assigned.secondary!);
      const span = isoDist(rawMid0, rawMid1, aspect);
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
        pinchProgress: s0.pinchProgress,
        isPinching: true,
        pinchJustStarted: false,
        pinchJustEnded: false,
        anchorLocked: true,
        cursorPoint: activeCursorPoint,
        selectionPoint: s0.selectionPoint,
        isFastHorizontalMove: false,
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
      this.palmHistory.length = 0;
      return {
        state: 'pointing',
        handCount: validHands.length,
        handScale: s0.handScale,
        pinchRatio: s0.pinchRatio,
        pinchProgress: s0.pinchProgress,
        isPinching: s0.isPinching,
        pinchJustStarted: false,
        pinchJustEnded: false,
        anchorLocked: s0.anchorLocked,
        cursorPoint: activeCursorPoint,
        selectionPoint: s0.selectionPoint,
        isFastHorizontalMove: false,
        openness: s0.openness,
        explodeFactor: s0.explodeFactor,
        zoomDelta: 0,
        twoHandZoom,
        swipe: null,
      };
    }

    // 2. Palm speed & horizontal open-hand swipe detection
    let swipe: SwipeDirection | null = null;
    let isFastHorizontalMove = false;
    const isHoldingPart = Boolean(options?.isHoldingPart);
    const palmX = s0.palmCenter.x;
    const palmY = s0.palmCenter.y;

    if (s0.isPinching || isHoldingPart || s0.openness < GESTURE_THRESHOLDS.swipeOpennessMin) {
      this.palmHistory.length = 0;
    } else {
      this.palmHistory.push({ x: palmX, y: palmY, timeMs: timestampMs });
      const minTime = timestampMs - GESTURE_THRESHOLDS.swipeWindowMs;
      while (this.palmHistory.length > 0 && this.palmHistory[0].timeMs < minTime) {
        this.palmHistory.shift();
      }

      if (this.palmHistory.length >= 2) {
        const oldest = this.palmHistory[0];
        const dtMs = timestampMs - oldest.timeMs;
        if (dtMs > 0) {
          const speedH = (Math.abs(palmX - oldest.x) * aspect) / (dtMs / 1000);
          isFastHorizontalMove = speedH >= GESTURE_THRESHOLDS.fastMoveSpeedThreshold;
        }
        if (timestampMs - this.lastSwipeMs >= GESTURE_THRESHOLDS.swipeCooldownMs) {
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
      pinchProgress: s0.pinchProgress,
      isPinching: s0.isPinching,
      pinchJustStarted: s0.pinchJustStarted,
      pinchJustEnded: s0.pinchJustEnded,
      anchorLocked: s0.anchorLocked,
      cursorPoint: activeCursorPoint,
      selectionPoint: s0.selectionPoint,
      isFastHorizontalMove,
      openness: s0.openness,
      explodeFactor: s0.explodeFactor,
      zoomDelta: 0,
      twoHandZoom,
      swipe,
    };
  }

  public reset(): void {
    this.primaryHand.reset();
    this.secondaryHand.reset();
    this.prevPrimaryPalm = null;
    this.prevSecondaryPalm = null;
    this.palmHistory.length = 0;
    this.twoHandActive = false;
    this.twoHandBaselineDist = 0;
  }
}
