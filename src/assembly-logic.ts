/**
 * Pure LEGO-style Guided Assembly logic (no DOM, no Three.js dependencies).
 * - Target-depth drag plane intersection math
 * - Hybrid 3D + screen-projected snap proximity with generous 2.2x magnetic zone
 * - Step-by-step (Manual LEGO) & Free assembly sub-modes
 * - Semicircle tray positioning so parts never occlude each other
 * - Spring overshoot curve for tactile "clack" feedback
 */

import type { AssemblyStatus, AssemblySubMode, PartSpec, Vec3 } from './types.ts';

export const ASSEMBLY_DEFAULTS = {
  baseSnapRadius: 0.50,
  radiusMultiplier: 0.45,
  minSnapRadius: 0.48,
  maxSnapRadius: 1.15,
  /** Pre-attraction magnetic zone is exactly 2.2x the snap radius */
  pullRangeMultiplier: 2.2,
  /** Screen-space projected snap distance in viewport pixels for effortless LEGO snapping */
  screenSnapThresholdPx: 74,
  screenPullThresholdPx: 168,
  /** Instant snap on zone entry (0ms) so dragging near a slot snaps immediately */
  holdToSnapMs: 0,
} as const;

export function vec3Distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * Computes a forgiving, part-size-aware snap radius around a blueprint target.
 */
export function computeSnapRadius(boundingRadius: number): number {
  const safeR = Math.max(0, Number.isFinite(boundingRadius) ? boundingRadius : 0);
  const raw = ASSEMBLY_DEFAULTS.baseSnapRadius + safeR * ASSEMBLY_DEFAULTS.radiusMultiplier;
  return Math.max(
    ASSEMBLY_DEFAULTS.minSnapRadius,
    Math.min(ASSEMBLY_DEFAULTS.maxSnapRadius, raw),
  );
}

export interface SnapEvaluation {
  distance3D: number;
  screenDistPx: number | null;
  snapRadius: number;
  withinSnapZone: boolean;
  /** Magnetic attraction strength in [0..1] (0 outside pull zone, 1 at snap boundary) */
  magneticStrength: number;
}

/**
 * Hybrid proximity test combining true 3D distance AND projected screen-space distance.
 */
export function evaluateSnapProximity(
  currentPos: Vec3,
  targetPos: Vec3,
  boundingRadius: number,
  screenDistPx: number | null = null,
): SnapEvaluation {
  const distance3D = vec3Distance(currentPos, targetPos);
  const snapRadius = computeSnapRadius(boundingRadius);
  const pullRadius = snapRadius * ASSEMBLY_DEFAULTS.pullRangeMultiplier;

  const hit3D = distance3D <= snapRadius;
  const hitScreen =
    screenDistPx !== null &&
    Number.isFinite(screenDistPx) &&
    screenDistPx <= ASSEMBLY_DEFAULTS.screenSnapThresholdPx &&
    // Safety bound so parts dragged very far behind/in front still travel close to target
    distance3D <= pullRadius * 1.35;

  const withinSnapZone = hit3D || hitScreen;

  let strength3D = 0;
  if (hit3D) {
    strength3D = 1;
  } else if (distance3D < pullRadius) {
    const t = 1 - (distance3D - snapRadius) / (pullRadius - snapRadius);
    strength3D = t * t * (3 - 2 * t);
  }

  let strengthScreen = 0;
  if (screenDistPx !== null && Number.isFinite(screenDistPx) && distance3D <= pullRadius * 1.5) {
    if (screenDistPx <= ASSEMBLY_DEFAULTS.screenSnapThresholdPx) {
      strengthScreen = 1;
    } else if (screenDistPx < ASSEMBLY_DEFAULTS.screenPullThresholdPx) {
      const t =
        1 -
        (screenDistPx - ASSEMBLY_DEFAULTS.screenSnapThresholdPx) /
          (ASSEMBLY_DEFAULTS.screenPullThresholdPx - ASSEMBLY_DEFAULTS.screenSnapThresholdPx);
      strengthScreen = t * t * (3 - 2 * t);
    }
  }

  return {
    distance3D,
    screenDistPx,
    snapRadius,
    withinSnapZone,
    magneticStrength: Math.max(strength3D, strengthScreen),
  };
}

/**
 * Pure ray-plane intersection: intersects a ray (origin + t * dir) with the plane
 * perpendicular to `planeNormal` passing through `planePoint` (e.g., target assembledPosition).
 * Returns null if the ray is parallel to the plane or hits behind the camera.
 */
export function intersectRayWithTargetPlane(
  rayOrigin: Vec3,
  rayDir: Vec3,
  planePoint: Vec3,
  planeNormal: Vec3,
): Vec3 | null {
  const denom =
    rayDir.x * planeNormal.x + rayDir.y * planeNormal.y + rayDir.z * planeNormal.z;
  if (Math.abs(denom) < 1e-6) return null;

  const diffX = planePoint.x - rayOrigin.x;
  const diffY = planePoint.y - rayOrigin.y;
  const diffZ = planePoint.z - rayOrigin.z;
  const t = (diffX * planeNormal.x + diffY * planeNormal.y + diffZ * planeNormal.z) / denom;
  if (t < 0) return null;

  return {
    x: rayOrigin.x + rayDir.x * t,
    y: rayOrigin.y + rayDir.y * t,
    z: rayOrigin.z + rayDir.z * t,
  };
}

/**
 * Computes evenly spaced semicircle tray positions around the side/lower foreground
 * so loose parts are clearly visible and never hide behind the blueprint or each other.
 */
export function computeSemicircleTrayPositions(count: number): Vec3[] {
  if (count <= 0) return [];
  if (count === 1) return [{ x: 3.1, y: -1.1, z: 0.4 }];

  const positions: Vec3[] = [];
  // Two balanced wing rows if > 7 parts so every single part stays crisp inside the viewport
  if (count <= 7) {
    const startAngle = Math.PI * 0.88;
    const endAngle = Math.PI * 0.12;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      // Skip right behind center by bowing outward wide on left/right/bottom
      const angle = startAngle + (endAngle - startAngle) * t;
      const radiusX = 3.95;
      const x = Math.cos(angle) * radiusX;
      const y = -1.65 + (1 - Math.sin(angle)) * 1.45;
      const z = 0.55 + Math.sin(angle) * 0.45;
      positions.push({ x, y, z });
    }
    return positions;
  }

  // Split evenly into left wing and right wing arcs for 8-12+ part models
  const leftCount = Math.ceil(count / 2);
  const rightCount = count - leftCount;

  for (let i = 0; i < leftCount; i++) {
    const t = leftCount === 1 ? 0.5 : i / (leftCount - 1);
    const x = -3.45 - Math.sin(t * Math.PI) * 0.95;
    const y = 1.98 - t * 3.96;
    const z = 0.25 + (i % 2) * 0.55;
    positions.push({ x, y, z });
  }
  for (let i = 0; i < rightCount; i++) {
    const t = rightCount === 1 ? 0.5 : i / (rightCount - 1);
    const x = 3.45 + Math.sin(t * Math.PI) * 0.95;
    const y = 1.98 - t * 3.96;
    const z = 0.25 + (i % 2) * 0.55;
    positions.push({ x, y, z });
  }
  return positions;
}

/**
 * Spring overshoot scale factor for LEGO snap animation (t in [0..1]).
 * Rises swiftly to ~1.13 then settles cleanly back to 1.0.
 */
export function evaluateSpringOvershoot(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  if (c === 1) return 1;
  // Damped harmonic bounce around 1.0
  return 1 + Math.sin(c * Math.PI * 2.2) * 0.14 * Math.pow(1 - c, 1.35);
}

export function formatElapsedTime(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export class GuidedAssemblyTracker {
  private active = false;
  private subMode: AssemblySubMode = 'step-by-step';
  private completed = false;
  private startedAtMs = 0;
  private completedElapsedMs = 0;
  private orderedParts: Array<{ id: string; name: string }> = [];
  private snapped = new Set<string>();

  public start(
    parts: ReadonlyArray<Pick<PartSpec, 'id' | 'name' | 'assemblyOrder'>>,
    nowMs: number,
    subMode: AssemblySubMode = 'step-by-step',
  ): void {
    this.active = true;
    this.subMode = subMode;
    this.completed = false;
    this.startedAtMs = nowMs;
    this.completedElapsedMs = 0;
    this.snapped.clear();

    const sorted = [...parts]
      .map((p, idx) => ({ id: p.id, name: p.name, order: p.assemblyOrder ?? idx + 1, idx }))
      .sort((a, b) => a.order - b.order || a.idx - b.idx);

    this.orderedParts = sorted.map((s) => ({ id: s.id, name: s.name }));
    if (this.orderedParts.length === 0) {
      this.completed = true;
    }
  }

  public setSubMode(subMode: AssemblySubMode): void {
    this.subMode = subMode;
  }

  public getSubMode(): AssemblySubMode {
    return this.subMode;
  }

  public stop(): void {
    this.active = false;
    this.completed = false;
    this.snapped.clear();
  }

  public isSnapped(partId: string): boolean {
    return this.snapped.has(partId);
  }

  public getNextPart(): { id: string; name: string; index: number } | null {
    for (let i = 0; i < this.orderedParts.length; i++) {
      const p = this.orderedParts[i];
      if (!this.snapped.has(p.id)) {
        return { id: p.id, name: p.name, index: i };
      }
    }
    return null;
  }

  /**
   * Returns true if the part is eligible to be grabbed/snapped right now.
   * In 'step-by-step' mode, only the next part in assemblyOrder is eligible.
   */
  public canInteractWithPart(partId: string): boolean {
    if (!this.active || this.snapped.has(partId)) return false;
    if (this.subMode === 'free') {
      return this.orderedParts.some((p) => p.id === partId);
    }
    const next = this.getNextPart();
    return next !== null && next.id === partId;
  }

  public trySnap(
    partId: string,
    currentPos: Vec3,
    targetPos: Vec3,
    boundingRadius: number,
    nowMs: number,
    screenDistPx: number | null = null,
  ): { snappedNow: boolean; justCompleted: boolean; evaluation: SnapEvaluation } {
    const evaluation = evaluateSnapProximity(currentPos, targetPos, boundingRadius, screenDistPx);
    if (!this.canInteractWithPart(partId)) {
      return { snappedNow: false, justCompleted: false, evaluation };
    }
    if (!evaluation.withinSnapZone) {
      return { snappedNow: false, justCompleted: false, evaluation };
    }

    return this.commitSnap(partId, nowMs, evaluation);
  }

  /** Force-snaps the current logical next piece ("Encaixar Peça Atual" helper button). */
  public forceSnapCurrent(nowMs: number): { snappedId: string | null; justCompleted: boolean } {
    if (!this.active) return { snappedId: null, justCompleted: false };
    const next = this.getNextPart();
    if (!next) return { snappedId: null, justCompleted: false };
    const dummyEval = evaluateSnapProximity({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0.5, 0);
    const res = this.commitSnap(next.id, nowMs, dummyEval);
    return { snappedId: res.snappedNow ? next.id : null, justCompleted: res.justCompleted };
  }

  private commitSnap(
    partId: string,
    nowMs: number,
    evaluation: SnapEvaluation,
  ): { snappedNow: boolean; justCompleted: boolean; evaluation: SnapEvaluation } {
    this.snapped.add(partId);
    const justCompleted = this.snapped.size >= this.orderedParts.length;
    if (justCompleted) {
      this.completed = true;
      this.completedElapsedMs = Math.max(0, nowMs - this.startedAtMs);
    }
    return { snappedNow: true, justCompleted, evaluation };
  }

  public getStatus(nowMs: number): AssemblyStatus {
    const totalCount = this.orderedParts.length;
    const snappedCount = this.snapped.size;
    const next = this.getNextPart();
    const elapsedMs = !this.active
      ? 0
      : this.completed
        ? this.completedElapsedMs
        : Math.max(0, nowMs - this.startedAtMs);

    return {
      active: this.active,
      subMode: this.subMode,
      completed: this.completed,
      snappedCount,
      totalCount,
      currentStepIndex: next ? next.index : totalCount,
      nextPartId: next ? next.id : null,
      nextPartName: next ? next.name : null,
      elapsedMs,
      progress: totalCount === 0 ? 1 : snappedCount / totalCount,
      snappedIds: Array.from(this.snapped),
      orderedIds: this.orderedParts.map((p) => p.id),
    };
  }
}
