import { describe, expect, it } from 'vitest';
import {
  ASSEMBLY_DEFAULTS,
  computeSemicircleTrayPositions,
  computeSnapRadius,
  evaluateSnapProximity,
  evaluateSpringOvershoot,
  formatElapsedTime,
  GuidedAssemblyTracker,
  intersectRayWithTargetPlane,
  vec3Distance,
} from '../src/assembly-logic.ts';

describe('drag plane projection and hybrid magnetic snap math', () => {
  it('computes Euclidean 3D distance accurately', () => {
    expect(vec3Distance({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 })).toBe(5);
  });

  it('projects cursor ray exactly onto the plane passing through target assembledPosition', () => {
    // Camera at z=8 looking down -Z toward target depth z=-1.5
    const hit = intersectRayWithTargetPlane(
      { x: 0, y: 0, z: 8 },
      { x: 0.2, y: -0.1, z: -1 },
      { x: 1, y: 2, z: -1.5 },
      { x: 0, y: 0, z: 1 },
    );
    expect(hit).not.toBeNull();
    expect(hit!.z).toBeCloseTo(-1.5, 6);
    expect(hit!.x).toBeCloseTo(0.2 * 9.5, 5);
    expect(hit!.y).toBeCloseTo(-0.1 * 9.5, 5);

    // Parallel ray returns null
    expect(
      intersectRayWithTargetPlane(
        { x: 0, y: 0, z: 8 },
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
      ),
    ).toBeNull();
  });

  it('uses generous 2.2x magnetic zone and hybrid 3D + screen-space snap', () => {
    const target = { x: 0, y: 1, z: 0 };
    const snapR = computeSnapRadius(0.5);
    expect(ASSEMBLY_DEFAULTS.pullRangeMultiplier).toBe(2.2);

    const far = evaluateSnapProximity({ x: 5, y: 1, z: 0 }, target, 0.5, 280);
    expect(far.withinSnapZone).toBe(false);
    expect(far.magneticStrength).toBe(0);

    // Inside 2.2x magnetic zone -> non-zero smooth pull
    const mid = evaluateSnapProximity({ x: snapR * 1.6, y: 1, z: 0 }, target, 0.5, 190);
    expect(mid.withinSnapZone).toBe(false);
    expect(mid.magneticStrength).toBeGreaterThan(0);

    // Screen-space projected proximity snaps cleanly even slightly outside 3D snapRadius
    const screenHit = evaluateSnapProximity({ x: snapR * 1.35, y: 1, z: 0 }, target, 0.5, 32);
    expect(screenHit.withinSnapZone).toBe(true);
    expect(screenHit.magneticStrength).toBe(1);
  });

  it('generates well-spaced non-overlapping semicircle tray positions', () => {
    for (const count of [6, 8, 9, 11]) {
      const slots = computeSemicircleTrayPositions(count);
      expect(slots).toHaveLength(count);
      for (let i = 0; i < slots.length; i++) {
        for (let j = i + 1; j < slots.length; j++) {
          expect(vec3Distance(slots[i], slots[j])).toBeGreaterThan(0.75);
        }
      }
    }
  });

  it('computes tactile LEGO spring overshoot curve settling cleanly to 1.0', () => {
    expect(evaluateSpringOvershoot(0)).toBeCloseTo(1, 5);
    expect(evaluateSpringOvershoot(0.2)).toBeGreaterThan(1.04);
    expect(evaluateSpringOvershoot(1)).toBe(1);
  });
});

describe('GuidedAssemblyTracker (Manual LEGO step-by-step & Free mode)', () => {
  const parts = [
    { id: 'spark-plug', name: 'Vela', assemblyOrder: 3 },
    { id: 'block', name: 'Bloco', assemblyOrder: 1 },
    { id: 'piston', name: 'Pistão', assemblyOrder: 2 },
  ];

  it('enforces sequential assemblyOrder in step-by-step mode', () => {
    const tracker = new GuidedAssemblyTracker();
    tracker.start(parts, 1000, 'step-by-step');

    expect(tracker.getStatus(1000).orderedIds).toEqual(['block', 'piston', 'spark-plug']);
    expect(tracker.getStatus(1000).nextPartId).toBe('block');
    expect(tracker.canInteractWithPart('block')).toBe(true);
    expect(tracker.canInteractWithPart('piston')).toBe(false);

    // Out-of-order attempt on piston MUST be rejected
    const outOfOrder = tracker.trySnap('piston', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0.5, 2000, 0);
    expect(outOfOrder.snappedNow).toBe(false);

    // Correct step 1 snaps block and unlocks step 2 (piston)
    const step1 = tracker.trySnap('block', { x: 0.1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0.5, 3000, 10);
    expect(step1.snappedNow).toBe(true);
    expect(tracker.getStatus(3000).nextPartId).toBe('piston');
    expect(tracker.canInteractWithPart('piston')).toBe(true);

    // Helper "Encaixar Peça Atual" snaps step 2 (piston)
    const autoStep = tracker.forceSnapCurrent(4500);
    expect(autoStep.snappedId).toBe('piston');
    expect(autoStep.justCompleted).toBe(false);

    // Final step 3 completes challenge and freezes timer
    const step3 = tracker.trySnap('spark-plug', { x: 0, y: 0.05, z: 0 }, { x: 0, y: 0, z: 0 }, 0.4, 7000, 5);
    expect(step3.snappedNow).toBe(true);
    expect(step3.justCompleted).toBe(true);
    expect(tracker.getStatus(25000).elapsedMs).toBe(6000);
    expect(formatElapsedTime(tracker.getStatus(25000).elapsedMs)).toBe('00:06');
  });

  it('allows snapping parts in any order when switched to free mode', () => {
    const tracker = new GuidedAssemblyTracker();
    tracker.start(parts, 0, 'free');

    expect(tracker.canInteractWithPart('spark-plug')).toBe(true);
    const snapLastFirst = tracker.trySnap('spark-plug', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0.5, 1200, 0);
    expect(snapLastFirst.snappedNow).toBe(true);
    expect(tracker.getStatus(1200).snappedCount).toBe(1);
  });
});
