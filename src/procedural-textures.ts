/**
 * Offscreen <canvas> procedural PBR texture generator (zero external asset weight).
 * Provides brushed/machined metal, cast aluminum, organic cellular stipple,
 * ceramic gloss roughness maps, and a precision lab pedestal texture.
 * Always dispose via `textures.dispose()`.
 */

import * as THREE from 'three';

export interface ProceduralTextureSet {
  brushedBump: THREE.CanvasTexture;
  brushedRoughness: THREE.CanvasTexture;
  castBump: THREE.CanvasTexture;
  castRoughness: THREE.CanvasTexture;
  organicBump: THREE.CanvasTexture;
  organicRoughness: THREE.CanvasTexture;
  ceramicRoughness: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function toTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function generateBrushedMaps(): { bump: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const size = 256;
  const rng = seededRandom(1013);
  const bumpC = makeCanvas(size)!;
  const roughC = makeCanvas(size)!;

  bumpC.ctx.fillStyle = '#808080';
  bumpC.ctx.fillRect(0, 0, size, size);
  roughC.ctx.fillStyle = '#686868';
  roughC.ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y++) {
    const shade = 104 + Math.floor((rng() - 0.5) * 48);
    const rough = 72 + Math.floor((rng() - 0.5) * 46);
    bumpC.ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    bumpC.ctx.fillRect(0, y, size, 1);

    roughC.ctx.fillStyle = `rgb(${rough},${rough},${rough})`;
    roughC.ctx.fillRect(0, y, size, 1);
  }

  // Fine directional brushed streaks
  for (let i = 0; i < 420; i++) {
    const y = rng() * size;
    const x = rng() * size;
    const w = 24 + rng() * 90;
    const bright = rng() > 0.5 ? 165 : 88;
    bumpC.ctx.fillStyle = `rgba(${bright},${bright},${bright},0.22)`;
    bumpC.ctx.fillRect(x, y, w, 1);

    const rShade = bright > 128 ? 55 : 135;
    roughC.ctx.fillStyle = `rgba(${rShade},${rShade},${rShade},0.2)`;
    roughC.ctx.fillRect(x, y, w, 1);
  }

  return {
    bump: toTexture(bumpC.canvas, 2, 2),
    roughness: toTexture(roughC.canvas, 2, 2),
  };
}

function generateCastMaps(): { bump: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const size = 256;
  const rng = seededRandom(4242);
  const bumpC = makeCanvas(size)!;
  const roughC = makeCanvas(size)!;

  bumpC.ctx.fillStyle = '#808080';
  bumpC.ctx.fillRect(0, 0, size, size);
  roughC.ctx.fillStyle = '#9a9a9a';
  roughC.ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 0.8 + rng() * 2.2;
    const v = 90 + Math.floor(rng() * 78);
    bumpC.ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    bumpC.ctx.beginPath();
    bumpC.ctx.arc(x, y, r, 0, Math.PI * 2);
    bumpC.ctx.fill();

    const rv = 115 + Math.floor(rng() * 70);
    roughC.ctx.fillStyle = `rgba(${rv},${rv},${rv},0.28)`;
    roughC.ctx.beginPath();
    roughC.ctx.arc(x, y, r, 0, Math.PI * 2);
    roughC.ctx.fill();
  }

  return {
    bump: toTexture(bumpC.canvas, 2, 2),
    roughness: toTexture(roughC.canvas, 2, 2),
  };
}

function generateOrganicMaps(): { bump: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const size = 256;
  const rng = seededRandom(7771);
  const bumpC = makeCanvas(size)!;
  const roughC = makeCanvas(size)!;

  bumpC.ctx.fillStyle = '#808080';
  bumpC.ctx.fillRect(0, 0, size, size);
  roughC.ctx.fillStyle = '#909090';
  roughC.ctx.fillRect(0, 0, size, size);

  // Soft overlapping cellular dimples
  for (let i = 0; i < 240; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 8 + rng() * 22;
    const grad = bumpC.ctx.createRadialGradient(x, y, 0, x, y, r);
    const bright = rng() > 0.45 ? 175 : 75;
    grad.addColorStop(0, `rgba(${bright},${bright},${bright},0.25)`);
    grad.addColorStop(1, 'rgba(128,128,128,0)');
    bumpC.ctx.fillStyle = grad;
    bumpC.ctx.beginPath();
    bumpC.ctx.arc(x, y, r, 0, Math.PI * 2);
    bumpC.ctx.fill();

    const rg = roughC.ctx.createRadialGradient(x, y, 0, x, y, r);
    const rv = bright > 128 ? 96 : 168;
    rg.addColorStop(0, `rgba(${rv},${rv},${rv},0.26)`);
    rg.addColorStop(1, 'rgba(144,144,144,0)');
    roughC.ctx.fillStyle = rg;
    roughC.ctx.beginPath();
    roughC.ctx.arc(x, y, r, 0, Math.PI * 2);
    roughC.ctx.fill();
  }

  return {
    bump: toTexture(bumpC.canvas, 2, 2),
    roughness: toTexture(roughC.canvas, 2, 2),
  };
}

function generateCeramicRoughness(): THREE.CanvasTexture {
  const size = 128;
  const rng = seededRandom(9001);
  const c = makeCanvas(size)!;
  c.ctx.fillStyle = '#383838';
  c.ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 650; i++) {
    const v = 35 + Math.floor(rng() * 40);
    c.ctx.fillStyle = `rgba(${v},${v},${v},0.22)`;
    c.ctx.fillRect(rng() * size, rng() * size, 3 + rng() * 6, 3 + rng() * 6);
  }
  return toTexture(c.canvas, 1, 1);
}

/**
 * Generates a subtle radial laboratory pedestal albedo texture (for floor disc).
 */
export function createStageDiscTexture(): THREE.CanvasTexture | null {
  const size = 512;
  const c = makeCanvas(size);
  if (!c) return null;
  const { ctx, canvas } = c;
  const half = size / 2;

  const grad = ctx.createRadialGradient(half, half, 12, half, half, half);
  grad.addColorStop(0, '#16253b');
  grad.addColorStop(0.55, '#0f1b2e');
  grad.addColorStop(1, '#0a1220');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle concentric calibration rings
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.lineWidth = 1.5;
  for (const r of [68, 128, 188, 242]) {
    ctx.beginPath();
    ctx.arc(half, half, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Degree tick marks around outer calibration ring
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
  for (let deg = 0; deg < 360; deg += 15) {
    const a = (deg * Math.PI) / 180;
    const major = deg % 45 === 0;
    const r0 = major ? 224 : 234;
    const r1 = 242;
    ctx.lineWidth = major ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(half + Math.cos(a) * r0, half + Math.sin(a) * r0);
    ctx.lineTo(half + Math.cos(a) * r1, half + Math.sin(a) * r1);
    ctx.stroke();
  }

  // Optical bench center crosshairs
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(half - 242, half);
  ctx.lineTo(half + 242, half);
  ctx.moveTo(half, half - 242);
  ctx.lineTo(half, half + 242);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a complete PBR texture set when running in a browser DOM environment.
 * Returns null cleanly in headless Node/Vitest tests.
 */
export function createProceduralTextureSet(): ProceduralTextureSet | null {
  if (typeof document === 'undefined') return null;

  try {
    const brushed = generateBrushedMaps();
    const cast = generateCastMaps();
    const organic = generateOrganicMaps();
    const ceramicRoughness = generateCeramicRoughness();

    return {
      brushedBump: brushed.bump,
      brushedRoughness: brushed.roughness,
      castBump: cast.bump,
      castRoughness: cast.roughness,
      organicBump: organic.bump,
      organicRoughness: organic.roughness,
      ceramicRoughness,
      dispose: () => {
        brushed.bump.dispose();
        brushed.roughness.dispose();
        cast.bump.dispose();
        cast.roughness.dispose();
        organic.bump.dispose();
        organic.roughness.dispose();
        ceramicRoughness.dispose();
      },
    };
  } catch {
    return null;
  }
}
