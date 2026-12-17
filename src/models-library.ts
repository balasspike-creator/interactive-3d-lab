/**
 * Rich procedural multi-part 3D models for the Interactive 3D Lab:
 * 1. Motor Monocilíndrico a 4 Tempos (Engenharia Mecânica)
 * 2. Molécula de Cafeína C8H10N4O2 com Orbitais π (Química)
 * 3. Célula Eucariótica em Corte (Biologia)
 *
 * Includes procedural offscreen-canvas PBR maps, higher geometric detail,
 * subtle LEGO-style junction pins/collars, logical `assemblyOrder`,
 * and full 4-field Portuguese educational sheets + `spokenSummary`.
 */

import * as THREE from 'three';
import { createProceduralTextureSet } from './procedural-textures.ts';
import type { ModelSummary, PartSpec, Vec3 } from './types.ts';

export interface SavedMaterialState {
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
}

export interface BuiltLabPart {
  spec: PartSpec;
  object: THREE.Group;
  materials: SavedMaterialState[];
}

export interface BuiltLabModel {
  summary: ModelSummary;
  root: THREE.Group;
  parts: BuiltLabPart[];
  updateAnimation?: (dt: number, elapsed: number, explodeFactor: number) => void;
  resetAnimation?: () => void;
  getAnimationStatus?: () => string;
  dispose: () => void;
}

function v3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

function collectPartMaterials(root: THREE.Object3D): SavedMaterialState[] {
  const seen = new Set<THREE.Material>();
  const saved: SavedMaterialState[] = [];
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    for (const mat of mats) {
      if (
        (mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshPhysicalMaterial) &&
        !seen.has(mat)
      ) {
        seen.add(mat);
        saved.push({
          material: mat,
          color: mat.color.clone(),
          emissive: mat.emissive.clone(),
          emissiveIntensity: mat.emissiveIntensity,
          opacity: mat.opacity,
          transparent: mat.transparent,
          depthWrite: mat.depthWrite,
        });
      }
    }
  });
  return saved;
}

export function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
      if (obj.geometry) geometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m) materials.add(m);
      }
    }
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) {
    // Note: shared procedural texture set is disposed separately by model.dispose()
    m.dispose();
  }
}

function makePart(spec: PartSpec, group: THREE.Group): BuiltLabPart {
  group.name = spec.id;
  group.position.set(spec.assembledPosition.x, spec.assembledPosition.y, spec.assembledPosition.z);
  group.traverse((child) => {
    child.userData.partId = spec.id;
    if (child instanceof THREE.Mesh) {
      const mat = child.material as THREE.Material | undefined;
      child.castShadow = !mat || !mat.transparent;
      child.receiveShadow = true;
    }
  });
  return {
    spec,
    object: group,
    materials: collectPartMaterials(group),
  };
}

function createHelicalSpringGeometry(
  radius: number,
  height: number,
  turns: number,
  wireRadius: number,
): THREE.TubeGeometry {
  const points: THREE.Vector3[] = [];
  const segs = turns * 22;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const angle = t * turns * Math.PI * 2;
    points.push(
      new THREE.Vector3(Math.cos(angle) * radius, t * height, Math.sin(angle) * radius),
    );
  }
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, segs, wireRadius, 10, false);
}

/* ============================================================================
 * 1. MOTOR MONOCILÍNDRICO A 4 TEMPOS (Engenharia Mecânica)
 * ========================================================================== */

function buildFourStrokeEngine(): BuiltLabModel {
  const root = new THREE.Group();
  root.name = 'model-engine';
  const tex = createProceduralTextureSet();

  const summary: ModelSummary = {
    id: 'engine',
    name: 'Motor Monocilíndrico',
    subtitle: 'Ciclo Otto de 4 Tempos',
    discipline: 'Engenharia Mecânica',
    description:
      'Motor de combustão interna em corte com cinemática real biela-manivela, texturas PBR de metal escovado/fundido e pinos de encaixe estilo LEGO.',
    partCount: 8,
    hasAnimation: true,
    animationLabel: 'Ciclo 4 Tempos',
  };

  const crankY = -0.92;
  const crankRadius = 0.42;
  const rodLength = 1.18;
  const boreRadius = 0.56;
  const pistonTdcY = crankY + crankRadius + rodLength; // 0.68
  const headBaseY = 1.06;

  // PBR Materials
  const blockOuterMat = new THREE.MeshPhysicalMaterial({
    color: 0x94a3b8,
    metalness: 0.72,
    roughness: 0.46,
    roughnessMap: tex?.castRoughness ?? null,
    bumpMap: tex?.castBump ?? null,
    bumpScale: 0.015,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const blockRimMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.80,
    roughness: 0.38,
    roughnessMap: tex?.castRoughness ?? null,
    bumpMap: tex?.castBump ?? null,
    bumpScale: 0.018,
  });
  const linerMat = new THREE.MeshPhysicalMaterial({
    color: 0xcbd5e1,
    metalness: 0.88,
    roughness: 0.24,
    roughnessMap: tex?.brushedRoughness ?? null,
    bumpMap: tex?.brushedBump ?? null,
    bumpScale: 0.008,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.92,
    roughness: 0.24,
    roughnessMap: tex?.brushedRoughness ?? null,
    bumpMap: tex?.brushedBump ?? null,
    bumpScale: 0.01,
  });
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.82,
    roughness: 0.42,
    roughnessMap: tex?.castRoughness ?? null,
    bumpMap: tex?.castBump ?? null,
    bumpScale: 0.016,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xdca04c,
    metalness: 0.90,
    roughness: 0.28,
    roughnessMap: tex?.brushedRoughness ?? null,
  });
  const aluminumMat = new THREE.MeshStandardMaterial({
    color: 0xe8edf4,
    metalness: 0.86,
    roughness: 0.28,
    roughnessMap: tex?.brushedRoughness ?? null,
    bumpMap: tex?.brushedBump ?? null,
    bumpScale: 0.01,
  });
  const headMat = new THREE.MeshStandardMaterial({
    color: 0x7c8b9e,
    metalness: 0.74,
    roughness: 0.42,
    roughnessMap: tex?.castRoughness ?? null,
    bumpMap: tex?.castBump ?? null,
    bumpScale: 0.016,
  });
  const ceramicMat = new THREE.MeshPhysicalMaterial({
    color: 0xf8fafc,
    metalness: 0.04,
    roughness: 0.16,
    roughnessMap: tex?.ceramicRoughness ?? null,
    clearcoat: 0.85,
    clearcoatRoughness: 0.12,
  });
  const intakeMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    metalness: 0.62,
    roughness: 0.26,
  });
  const exhaustMat = new THREE.MeshStandardMaterial({
    color: 0xf97316,
    metalness: 0.62,
    roughness: 0.26,
  });

  // --- 1. Bloco do Cilindro e Cárter (em corte) ---
  const blockGroup = new THREE.Group();
  const arcLen = Math.PI * 1.24;
  const arcStart = Math.PI - arcLen / 2;

  const jacket = new THREE.Mesh(
    new THREE.CylinderGeometry(boreRadius + 0.19, boreRadius + 0.19, 1.48, 56, 1, true, arcStart, arcLen),
    blockOuterMat.clone(),
  );
  jacket.position.y = 0.30;
  blockGroup.add(jacket);

  const liner = new THREE.Mesh(
    new THREE.CylinderGeometry(boreRadius + 0.03, boreRadius + 0.03, 1.50, 56, 1, true, arcStart, arcLen),
    linerMat.clone(),
  );
  liner.position.y = 0.30;
  blockGroup.add(liner);

  // Cooling fins wrapped symmetrically along back -Z cutaway arc
  for (let i = 0; i < 7; i++) {
    const fin = new THREE.Mesh(
      new THREE.TorusGeometry(boreRadius + 0.27, 0.03, 12, 48, arcLen),
      blockRimMat.clone(),
    );
    fin.rotation.x = -Math.PI / 2;
    fin.rotation.z = Math.PI / 2 - arcLen / 2;
    fin.position.y = -0.32 + i * 0.20;
    blockGroup.add(fin);
  }

  // Lower crankcase cutaway cradle
  const caseBack = new THREE.Mesh(
    new THREE.BoxGeometry(1.68, 1.20, 0.14),
    blockRimMat.clone(),
  );
  caseBack.position.set(0, crankY - 0.18, -0.44);
  blockGroup.add(caseBack);

  for (const sx of [-0.79, 0.79]) {
    const cheek = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 1.20, 0.88),
      blockOuterMat.clone(),
    );
    cheek.position.set(sx, crankY - 0.18, -0.04);
    blockGroup.add(cheek);
  }

  // Chamfered base mounting plate + LEGO-style alignment studs
  const basePlate = new THREE.Mesh(
    new THREE.BoxGeometry(1.80, 0.14, 1.32),
    darkSteelMat.clone(),
  );
  basePlate.position.y = crankY - 0.88;
  blockGroup.add(basePlate);

  for (const sx of [-0.72, 0.72]) {
    for (const sz of [-0.48, 0.48]) {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.09, 6), steelMat.clone());
      bolt.position.set(sx, crankY - 0.77, sz);
      blockGroup.add(bolt);
    }
  }

  // Subtle brass alignment dowel pins at deck top (for cylinder head LEGO snap)
  for (const [px, pz] of [[-0.64, -0.35], [0.64, -0.35]]) {
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.14, 16), brassMat.clone());
    pin.position.set(px, headBaseY - 0.02, pz);
    blockGroup.add(pin);
  }

  const chamberMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const chamberGlow = new THREE.Mesh(
    new THREE.CylinderGeometry(boreRadius - 0.04, boreRadius - 0.04, 0.4, 32),
    chamberMat,
  );
  chamberGlow.position.y = headBaseY - 0.2;
  blockGroup.add(chamberGlow);

  const blockPart = makePart(
    {
      id: 'engine-block',
      name: 'Bloco do Cilindro (Corte)',
      category: 'Estrutura',
      categoryIcon: '🧱',
      assemblyOrder: 1,
      purpose: 'Suporta o cilindro retificado e o cárter, dissipando o calor da combustão pelas alhetas externas.',
      connection: 'Fica na base do motor e aloja a cambota em baixo, o pistão no centro e a cabeça no topo.',
      funFact: 'Em motores reais, a camisa interna sofre acabamento cruzado a diamante para reter uma película microscópica de óleo.',
      description: 'Aloja o cilindro retificado e suporta o cárter inferior.',
      spokenSummary: 'Bloco do cilindro: estrutura principal que aloja o pistão e a cambota e dissipa o calor através das alhetas.',
      metrics: [
        { label: 'Material', value: 'Liga de Alumínio' },
        { label: 'Arrefecimento', value: '7 alhetas a ar' },
        { label: 'Corte', value: 'Seção frontal aberta' },
      ],
      assembledPosition: v3(0, 0, 0),
      explodedOffset: v3(0, -0.05, -1.45),
      boundingRadius: 1.05,
      assemblyHint: 'Encaixe o bloco no centro do palco para servir de base ao motor.',
    },
    blockGroup,
  );

  // --- 2. Cambota (Virabrequim) ---
  const crankGroup = new THREE.Group();
  const crankPivot = new THREE.Group();
  crankGroup.add(crankPivot);

  const mainShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.11, 0.11, 1.42, 32),
    steelMat.clone(),
  );
  mainShaft.rotation.x = Math.PI / 2;
  crankPivot.add(mainShaft);

  // Bearing shoulder collars
  for (const zc of [-0.36, 0.36]) {
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.155, 0.155, 0.06, 28),
      brassMat.clone(),
    );
    collar.rotation.x = Math.PI / 2;
    collar.position.z = zc;
    crankPivot.add(collar);
  }

  const webShape = new THREE.Shape();
  webShape.absarc(0, 0, 0.48, Math.PI * 0.85, Math.PI * 2.15, false);
  webShape.lineTo(0.18, crankRadius + 0.14);
  webShape.absarc(0, crankRadius, 0.18, 0, Math.PI, false);
  webShape.closePath();

  const webGeo = new THREE.ExtrudeGeometry(webShape, {
    depth: 0.12,
    bevelEnabled: true,
    bevelThickness: 0.024,
    bevelSize: 0.022,
    bevelSegments: 3,
  });
  webGeo.translate(0, 0, -0.06);
  const webMat = darkSteelMat.clone();
  for (const zOff of [-0.21, 0.21]) {
    const web = new THREE.Mesh(webGeo, webMat);
    web.position.z = zOff;
    crankPivot.add(web);
  }

  const crankPin = new THREE.Mesh(
    new THREE.CylinderGeometry(0.10, 0.10, 0.50, 28),
    brassMat.clone(),
  );
  crankPin.rotation.x = Math.PI / 2;
  crankPin.position.set(0, crankRadius, 0);
  crankPivot.add(crankPin);

  const flywheel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.68, 0.68, 0.11, 48),
    darkSteelMat.clone(),
  );
  flywheel.rotation.x = Math.PI / 2;
  flywheel.position.z = -0.56;
  crankPivot.add(flywheel);

  const flywheelHub = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.24, 0.16, 32),
    brassMat.clone(),
  );
  flywheelHub.rotation.x = Math.PI / 2;
  flywheelHub.position.z = -0.56;
  crankPivot.add(flywheelHub);

  const toothGeo = new THREE.BoxGeometry(0.062, 0.092, 0.11);
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const tooth = new THREE.Mesh(toothGeo, steelMat.clone());
    tooth.position.set(Math.cos(a) * 0.71, Math.sin(a) * 0.71, -0.56);
    tooth.rotation.z = a - Math.PI / 2;
    crankPivot.add(tooth);
  }

  const crankPart = makePart(
    {
      id: 'crankshaft',
      name: 'Cambota e Volante',
      category: 'Transmissão',
      categoryIcon: '⚙️',
      assemblyOrder: 2,
      purpose: 'Transforma o movimento vertical do pistão em rotação contínua para mover as rodas ou um gerador.',
      connection: 'Encaixa no fundo do cárter e liga-se à cabeça grande da biela pelo moente de bronze.',
      funFact: 'Num motor a 6000 rpm, esta cambota daria 100 voltas completas a cada segundo!',
      description: 'Converte movimento linear em rotação contínua.',
      spokenSummary: 'Cambota e volante: convertem o movimento de sobe e desce do pistão em rotação contínua e suave.',
      metrics: [
        { label: 'Raio da manivela', value: '42 mm (escala)' },
        { label: 'Volante', value: '28 dentes periféricos' },
        { label: 'Material', value: 'Aço forjado' },
      ],
      assembledPosition: v3(0, crankY, 0),
      explodedOffset: v3(0.28, -0.78, 0.72),
      boundingRadius: 0.85,
      assemblyHint: 'Alinhe o eixo principal da cambota com o centro inferior do cárter.',
    },
    crankGroup,
  );

  // --- 3. Biela ---
  const rodGroup = new THREE.Group();
  const rodPivot = new THREE.Group();
  rodGroup.add(rodPivot);

  const shank = new THREE.Mesh(
    new THREE.BoxGeometry(0.165, rodLength - 0.16, 0.12),
    aluminumMat.clone(),
  );
  shank.position.y = rodLength * 0.5;
  rodPivot.add(shank);

  const webInset = new THREE.Mesh(
    new THREE.BoxGeometry(0.082, rodLength - 0.34, 0.148),
    darkSteelMat.clone(),
  );
  webInset.position.y = rodLength * 0.5;
  rodPivot.add(webInset);

  const bigEnd = new THREE.Mesh(
    new THREE.TorusGeometry(0.145, 0.056, 16, 32),
    steelMat.clone(),
  );
  rodPivot.add(bigEnd);

  // Clamping bolts on big-end cap
  for (const bx of [-0.19, 0.19]) {
    const capBolt = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.13, 6), brassMat.clone());
    capBolt.position.set(bx, -0.02, 0);
    rodPivot.add(capBolt);
  }

  const smallEnd = new THREE.Mesh(
    new THREE.TorusGeometry(0.09, 0.036, 14, 28),
    brassMat.clone(),
  );
  smallEnd.position.y = rodLength;
  rodPivot.add(smallEnd);

  const rodPart = makePart(
    {
      id: 'connecting-rod',
      name: 'Biela',
      category: 'Cinemática',
      categoryIcon: '🔩',
      assemblyOrder: 3,
      purpose: 'Transmite a força da explosão desde o pistão até à cambota como uma alavanca articulada.',
      connection: 'A extremidade maior abraça o moente da cambota e a menor encaixa no pino do pistão.',
      funFact: 'O perfil em "H" remove material onde há menos esforço, poupando peso para resistir a milhares de inversões por minuto.',
      description: 'Liga o moente da cambota ao pino do pistão.',
      spokenSummary: 'Biela: liga o pistão à cambota e transmite a força da combustão com um perfil leve em forma de H.',
      metrics: [
        { label: 'Comprimento', value: '118 mm (escala)' },
        { label: 'Perfil', value: 'Viga em H maquinada' },
        { label: 'Casquilho', value: 'Bronze fosforoso' },
      ],
      assembledPosition: v3(0, crankY + crankRadius, 0),
      explodedOffset: v3(-1.38, -0.25, 0.78),
      boundingRadius: 0.72,
      boundingCenterOffset: v3(0, rodLength * 0.45, 0),
      assemblyHint: 'Ligue a cabeça inferior da biela sobre o moente de bronze da cambota.',
    },
    rodGroup,
  );

  // --- 4. Pistão e Segmentos ---
  const pistonGroup = new THREE.Group();
  const pistonInner = new THREE.Group();
  pistonGroup.add(pistonInner);

  const pistonCrown = new THREE.Mesh(
    new THREE.CylinderGeometry(boreRadius - 0.02, boreRadius - 0.02, 0.52, 48),
    aluminumMat.clone(),
  );
  pistonCrown.position.y = 0.06;
  pistonInner.add(pistonCrown);

  const bowl = new THREE.Mesh(
    new THREE.CylinderGeometry(boreRadius - 0.14, boreRadius - 0.22, 0.055, 36),
    darkSteelMat.clone(),
  );
  bowl.position.y = 0.305;
  pistonInner.add(bowl);

  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(boreRadius - 0.012, 0.02, 12, 48),
      i === 2 ? brassMat.clone() : darkSteelMat.clone(),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.24 - i * 0.085;
    pistonInner.add(ring);
  }

  const wristPin = new THREE.Mesh(
    new THREE.CylinderGeometry(0.085, 0.085, boreRadius * 1.92, 28),
    steelMat.clone(),
  );
  wristPin.rotation.x = Math.PI / 2;
  wristPin.position.y = -0.02;
  pistonInner.add(wristPin);

  const pistonPart = makePart(
    {
      id: 'piston',
      name: 'Pistão e Segmentos',
      category: 'Câmara de Combustão',
      categoryIcon: '⚡',
      assemblyOrder: 4,
      purpose: 'Comprime a mistura ar-combustível e transforma a energia da explosão em movimento linear.',
      connection: 'Desliza justo dentro do cilindro e articula-se com o topo da biela através do pino central.',
      funFact: 'A cabeça do pistão suporta temperaturas momentâneas superiores a 2000 °C durante a ignição sem derreter.',
      description: 'Êmbolo móvel vedado por 3 segmentos metálicos.',
      spokenSummary: 'Pistão: comprime a mistura ar-combustível e transforma a explosão em movimento linear.',
      metrics: [
        { label: 'Diâmetro', value: '108 mm (escala)' },
        { label: 'Segmentos', value: '3 anéis de vedação' },
        { label: 'Liga', value: 'Alumínio-Silício' },
      ],
      assembledPosition: v3(0, pistonTdcY, 0),
      explodedOffset: v3(1.38, 0.18, 0.62),
      boundingRadius: 0.68,
      assemblyHint: 'Deslize o pistão para o interior do cilindro acima da biela.',
    },
    pistonGroup,
  );

  // --- 5. Cabeça do Cilindro ---
  const headGroup = new THREE.Group();
  const headBody = new THREE.Mesh(
    new THREE.CylinderGeometry(boreRadius + 0.24, boreRadius + 0.24, 0.34, 48, 1, false, arcStart - 0.12, arcLen + 0.24),
    headMat.clone(),
  );
  headBody.position.y = 0.17;
  headGroup.add(headBody);

  const headDeck = new THREE.Mesh(
    new THREE.RingGeometry(boreRadius - 0.05, boreRadius + 0.26, 48),
    blockRimMat.clone(),
  );
  headDeck.rotation.x = Math.PI / 2;
  headGroup.add(headDeck);

  for (let i = 0; i < 3; i++) {
    const fin = new THREE.Mesh(
      new THREE.TorusGeometry(boreRadius + 0.29, 0.026, 12, 48),
      aluminumMat.clone(),
    );
    fin.rotation.x = Math.PI / 2;
    fin.position.y = 0.08 + i * 0.11;
    headGroup.add(fin);
  }

  // Head bolts + LEGO valve seat rings
  for (const angle of [0.3, 1.85, 3.45, 5.0]) {
    const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.40, 6), steelMat.clone());
    bolt.position.set(Math.cos(angle) * (boreRadius + 0.18), 0.22, Math.sin(angle) * (boreRadius + 0.18));
    headGroup.add(bolt);
  }
  const seatL = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.02, 10, 28), intakeMat.clone());
  seatL.rotation.x = Math.PI / 2;
  seatL.position.set(-0.28, 0.02, 0.12);
  headGroup.add(seatL);

  const seatR = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.02, 10, 28), exhaustMat.clone());
  seatR.rotation.x = Math.PI / 2;
  seatR.position.set(0.28, 0.02, 0.12);
  headGroup.add(seatR);

  const headPart = makePart(
    {
      id: 'cylinder-head',
      name: 'Cabeça do Cilindro',
      category: 'Câmara de Combustão',
      categoryIcon: '🛡️',
      assemblyOrder: 5,
      purpose: 'Sela hermeticamente o topo do cilindro para formar a câmara onde ocorre a compressão e a explosão.',
      connection: 'Assenta nos pinos-guia do topo do bloco e recebe as duas válvulas e a vela de ignição.',
      funFact: 'Num motor moderno, os pernos da cabeça são apertados em espiral com torquímetro para evitar empenos térmicos.',
      description: 'Fecha hermeticamente o topo do cilindro.',
      spokenSummary: 'Cabeça do cilindro: fecha a câmara de combustão no topo e suporta as válvulas e a vela.',
      metrics: [
        { label: 'Vedação', value: 'Junta metálica' },
        { label: 'Fixação', value: '4 pernos sextavados' },
        { label: 'Distribuição', value: 'OHV / 2 válvulas' },
      ],
      assembledPosition: v3(0, headBaseY, 0),
      explodedOffset: v3(0, 0.85, -0.58),
      boundingRadius: 0.85,
      assemblyHint: 'Assente a cabeça do cilindro sobre os pinos no topo do bloco.',
    },
    headGroup,
  );

  function buildValveAssembly(accentMat: THREE.Material): { outer: THREE.Group; moving: THREE.Group } {
    const outer = new THREE.Group();
    const moving = new THREE.Group();
    outer.add(moving);

    const head = new THREE.Mesh(
      new THREE.CylinderGeometry(0.20, 0.14, 0.075, 32),
      accentMat,
    );
    moving.add(head);

    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.036, 0.72, 20),
      steelMat.clone(),
    );
    stem.position.y = 0.38;
    moving.add(stem);

    const retainer = new THREE.Mesh(
      new THREE.CylinderGeometry(0.115, 0.09, 0.055, 24),
      darkSteelMat.clone(),
    );
    retainer.position.y = 0.68;
    moving.add(retainer);

    const spring = new THREE.Mesh(
      createHelicalSpringGeometry(0.095, 0.42, 5, 0.018),
      steelMat.clone(),
    );
    spring.position.y = 0.24;
    outer.add(spring);

    return { outer, moving };
  }

  // --- 6. Válvula de Admissão ---
  const intakeBuilt = buildValveAssembly(intakeMat.clone());
  intakeBuilt.outer.rotation.z = 0.26;
  const intakePart = makePart(
    {
      id: 'intake-valve',
      name: 'Válvula de Admissão',
      category: 'Distribuição',
      categoryIcon: '💨',
      assemblyOrder: 6,
      purpose: 'Abre no 1.º tempo para deixar entrar ar fresco (ou mistura ar-combustível) no cilindro.',
      connection: 'Encaixa no assento azul do lado esquerdo da cabeça do cilindro.',
      funFact: 'Costuma ter um diâmetro ligeiramente maior do que a válvula de escape para facilitar o enchimento natural da câmara.',
      description: 'Controla a entrada de mistura ar-combustível.',
      spokenSummary: 'Válvula de admissão: abre no primeiro tempo para deixar entrar a mistura fresca de ar e combustível.',
      metrics: [
        { label: 'Tempo ativo', value: 'Admissão (0°–180°)' },
        { label: 'Sinalização', value: 'Anel azul' },
        { label: 'Retorno', value: 'Mola helicoidal' },
      ],
      assembledPosition: v3(-0.30, headBaseY + 0.04, 0.12),
      explodedOffset: v3(-1.25, 0.92, 0.55),
      boundingRadius: 0.52,
      boundingCenterOffset: v3(0, 0.32, 0),
      assemblyHint: 'Encaixe a válvula azul no assento esquerdo (admissão) da cabeça.',
    },
    intakeBuilt.outer,
  );

  // --- 7. Válvula de Escape ---
  const exhaustBuilt = buildValveAssembly(exhaustMat.clone());
  exhaustBuilt.outer.rotation.z = -0.26;
  const exhaustPart = makePart(
    {
      id: 'exhaust-valve',
      name: 'Válvula de Escape',
      category: 'Distribuição',
      categoryIcon: '🔥',
      assemblyOrder: 7,
      purpose: 'Abre no 4.º tempo para expulsar os gases quentes já queimados após a expansão.',
      connection: 'Encaixa no assento laranja do lado direito da cabeça do cilindro.',
      funFact: 'Por estar exposta a gases incandescentes até ~800 °C, é muitas vezes recheada com sódio metálico para arrefecer.',
      description: 'Expulsa os gases queimados após a combustão.',
      spokenSummary: 'Válvula de escape: abre no quarto tempo para libertar os gases quentes depois da explosão.',
      metrics: [
        { label: 'Tempo ativo', value: 'Escape (540°–720°)' },
        { label: 'Sinalização', value: 'Anel laranja' },
        { label: 'Temperatura', value: 'Até ~800 °C' },
      ],
      assembledPosition: v3(0.30, headBaseY + 0.04, 0.12),
      explodedOffset: v3(1.25, 0.92, 0.55),
      boundingRadius: 0.52,
      boundingCenterOffset: v3(0, 0.32, 0),
      assemblyHint: 'Encaixe a válvula laranja no assento direito (escape) da cabeça.',
    },
    exhaustBuilt.outer,
  );

  // --- 8. Vela de Ignição ---
  const sparkGroup = new THREE.Group();
  const thread = new THREE.Mesh(
    new THREE.CylinderGeometry(0.085, 0.085, 0.22, 24),
    darkSteelMat.clone(),
  );
  thread.position.y = 0.08;
  sparkGroup.add(thread);

  const hexNut = new THREE.Mesh(
    new THREE.CylinderGeometry(0.132, 0.132, 0.14, 6),
    steelMat.clone(),
  );
  hexNut.position.y = 0.25;
  sparkGroup.add(hexNut);

  const ceramic = new THREE.Mesh(
    new THREE.CylinderGeometry(0.078, 0.088, 0.38, 32),
    ceramicMat.clone(),
  );
  ceramic.position.y = 0.50;
  sparkGroup.add(ceramic);

  for (let i = 0; i < 3; i++) {
    const rib = new THREE.Mesh(
      new THREE.TorusGeometry(0.086, 0.015, 10, 28),
      ceramicMat.clone(),
    );
    rib.rotation.x = Math.PI / 2;
    rib.position.y = 0.41 + i * 0.08;
    sparkGroup.add(rib);
  }

  const terminal = new THREE.Mesh(
    new THREE.CylinderGeometry(0.046, 0.046, 0.11, 20),
    brassMat.clone(),
  );
  terminal.position.y = 0.72;
  sparkGroup.add(terminal);

  const electrode = new THREE.Mesh(
    new THREE.CylinderGeometry(0.02, 0.02, 0.09, 12),
    brassMat.clone(),
  );
  electrode.position.y = -0.06;
  sparkGroup.add(electrode);

  const sparkFlashMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sparkFlash = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 20), sparkFlashMat);
  sparkFlash.position.y = -0.11;
  sparkGroup.add(sparkFlash);

  const sparkPart = makePart(
    {
      id: 'spark-plug',
      name: 'Vela de Ignição',
      category: 'Ignição',
      categoryIcon: '✨',
      assemblyOrder: 8,
      purpose: 'Dispara uma faísca elétrica de alta tensão no instante exato para inflamar a mistura comprimida.',
      connection: 'Rosca-se verticalmente no centro da cabeça do cilindro, com o elétrodo apontado para o pistão.',
      funFact: 'Trabalha entre 15 000 e 30 000 volts e usa cerâmica de alumina para evitar fugas elétricas.',
      description: 'Produz a faísca elétrica que inicia a combustão.',
      spokenSummary: 'Vela de ignição: dispara uma faísca elétrica de alta tensão que inicia a explosão no topo da compressão.',
      metrics: [
        { label: 'Tensão', value: '15–30 kV' },
        { label: 'Isolador', value: 'Cerâmica alumina' },
        { label: 'Ignição', value: '360° (PMS)' },
      ],
      assembledPosition: v3(0, headBaseY + 0.08, -0.05),
      explodedOffset: v3(0, 1.05, 0.52),
      boundingRadius: 0.50,
      boundingCenterOffset: v3(0, 0.34, 0),
      assemblyHint: 'Insira a vela de ignição verticalmente no centro da cabeça.',
    },
    sparkGroup,
  );

  const parts = [
    blockPart,
    crankPart,
    rodPart,
    pistonPart,
    headPart,
    intakePart,
    exhaustPart,
    sparkPart,
  ];
  for (const p of parts) root.add(p.object);

  let cycleAngle = 0;
  let strokeLabel = '1.º Tempo · Admissão';

  function updateAnimation(dt: number, _elapsed: number, explodeFactor: number): void {
    cycleAngle = (cycleAngle + dt * 2.4) % (Math.PI * 4);
    const deg = (cycleAngle * 180) / Math.PI;

    const pinX = Math.sin(cycleAngle) * crankRadius;
    const pinY = Math.cos(cycleAngle) * crankRadius;
    const pistonRelY = pinY + Math.sqrt(Math.max(0.01, rodLength * rodLength - pinX * pinX));
    const rodTilt = Math.asin(Math.max(-0.99, Math.min(0.99, -pinX / rodLength)));

    const animScale = 1 - Math.min(1, explodeFactor * 1.15);

    crankPivot.rotation.z = -cycleAngle;
    rodPivot.rotation.z = rodTilt * animScale;

    const pDeltaY = (crankY + pistonRelY - pistonTdcY) * animScale;
    pistonInner.position.y = pDeltaY;
    rodPivot.position.set(pinX * animScale, (pinY - crankRadius) * animScale, 0);

    let intakeLift = 0;
    let exhaustLift = 0;
    if (deg < 180) {
      intakeLift = Math.sin((deg / 180) * Math.PI);
      strokeLabel = '1.º Tempo · Admissão';
      chamberMat.color.setHex(0x38bdf8);
      chamberMat.opacity = 0.24 * intakeLift * animScale;
      sparkFlashMat.opacity = 0;
    } else if (deg < 360) {
      const t = (deg - 180) / 180;
      strokeLabel = '2.º Tempo · Compressão';
      chamberMat.color.setHex(0xf59e0b);
      chamberMat.opacity = (0.08 + 0.26 * t) * animScale;
      sparkFlashMat.opacity = deg > 348 ? ((deg - 348) / 12) * 0.9 * animScale : 0;
    } else if (deg < 540) {
      const t = (deg - 360) / 180;
      strokeLabel = '3.º Tempo · Expansão';
      chamberMat.color.setHex(t < 0.22 ? 0xffffff : 0xf97316);
      chamberMat.opacity = Math.max(0, 0.48 * (1 - t * 0.85)) * animScale;
      sparkFlashMat.opacity = deg < 382 ? (1 - (deg - 360) / 22) * 1.0 * animScale : 0;
    } else {
      exhaustLift = Math.sin(((deg - 540) / 180) * Math.PI);
      strokeLabel = '4.º Tempo · Escape';
      chamberMat.color.setHex(0x94a3b8);
      chamberMat.opacity = 0.20 * exhaustLift * animScale;
      sparkFlashMat.opacity = 0;
    }

    const chamberTop = headBaseY;
    const pistonTop = pistonTdcY + pDeltaY + 0.30;
    const chamberH = Math.max(0.08, chamberTop - pistonTop);
    chamberGlow.scale.y = chamberH / 0.4;
    chamberGlow.position.y = pistonTop + chamberH * 0.5;

    intakeBuilt.moving.position.y = -0.14 * intakeLift * animScale;
    exhaustBuilt.moving.position.y = -0.14 * exhaustLift * animScale;
  }

  function resetAnimation(): void {
    cycleAngle = 0;
    strokeLabel = '1.º Tempo · Admissão';
    crankPivot.rotation.z = 0;
    rodPivot.rotation.z = 0;
    rodPivot.position.set(0, 0, 0);
    pistonInner.position.set(0, 0, 0);
    intakeBuilt.moving.position.set(0, 0, 0);
    exhaustBuilt.moving.position.set(0, 0, 0);
    chamberMat.opacity = 0;
    sparkFlashMat.opacity = 0;
  }

  return {
    summary,
    root,
    parts,
    updateAnimation,
    resetAnimation,
    getAnimationStatus: () => strokeLabel,
    dispose: () => {
      disposeObjectTree(root);
      tex?.dispose();
    },
  };
}

/* ============================================================================
 * 2. MOLÉCULA DE CAFEÍNA (C8H10N4O2) COM ORBITAIS π (Química)
 * ========================================================================== */

function createBondCylinder(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  material: THREE.Material,
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 18), material);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

function addDoubleBond(
  group: THREE.Group,
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  material: THREE.Material,
): void {
  const dir = new THREE.Vector3().subVectors(b, a).normalize();
  const side = new THREE.Vector3(-dir.y, dir.x, 0).normalize().multiplyScalar(0.068);
  group.add(createBondCylinder(a.clone().add(side), b.clone().add(side), radius, material));
  group.add(createBondCylinder(a.clone().sub(side), b.clone().sub(side), radius, material));
}

function buildCaffeineMolecule(): BuiltLabModel {
  const root = new THREE.Group();
  root.name = 'model-caffeine';
  const tex = createProceduralTextureSet();

  const summary: ModelSummary = {
    id: 'caffeine',
    name: 'Molécula de Cafeína',
    subtitle: 'C₈H₁₀N₄O₂ · Orbitais π',
    discipline: 'Química',
    description:
      'Alcaloide xantínico com código CPK (C cinza, N azul, O vermelho, H branco), ligações covalentes nítidas e orbitais π deslocalizados.',
    partCount: 11,
    hasAnimation: true,
    animationLabel: 'Eletrões π',
  };

  const C2 = new THREE.Vector3(-0.88, -0.78, 0);
  const N1 = new THREE.Vector3(-1.32, 0.04, 0);
  const C6 = new THREE.Vector3(-0.74, 0.88, 0);
  const C5 = new THREE.Vector3(0.24, 0.72, 0);
  const C4 = new THREE.Vector3(0.24, -0.18, 0);
  const N3 = new THREE.Vector3(-0.24, -0.96, 0);
  const N7 = new THREE.Vector3(1.16, 0.94, 0);
  const C8 = new THREE.Vector3(1.62, 0.14, 0);
  const N9 = new THREE.Vector3(1.12, -0.58, 0);
  const O2 = new THREE.Vector3(-1.38, -1.52, 0);
  const O6 = new THREE.Vector3(-1.22, 1.66, 0);

  const M1 = new THREE.Vector3(-2.30, 0.14, 0);
  const M3 = new THREE.Vector3(-0.08, -1.94, 0);
  const M7 = new THREE.Vector3(1.74, 1.78, 0);
  const H8 = new THREE.Vector3(2.38, 0.06, 0);

  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: 0x334155,
    metalness: 0.26,
    roughness: 0.22,
    roughnessMap: tex?.ceramicRoughness ?? null,
    clearcoat: 0.85,
    clearcoatRoughness: 0.14,
  });
  const nitrogenMat = new THREE.MeshPhysicalMaterial({
    color: 0x2563eb,
    metalness: 0.18,
    roughness: 0.20,
    roughnessMap: tex?.ceramicRoughness ?? null,
    clearcoat: 0.9,
  });
  const oxygenMat = new THREE.MeshPhysicalMaterial({
    color: 0xdc2626,
    metalness: 0.18,
    roughness: 0.18,
    roughnessMap: tex?.ceramicRoughness ?? null,
    clearcoat: 0.92,
  });
  const hydrogenMat = new THREE.MeshPhysicalMaterial({
    color: 0xf1f5f9,
    metalness: 0.06,
    roughness: 0.22,
    clearcoat: 0.78,
  });
  const bondMat = new THREE.MeshStandardMaterial({
    color: 0xdbe4ee,
    metalness: 0.72,
    roughness: 0.24,
    roughnessMap: tex?.brushedRoughness ?? null,
  });

  // 1. Esqueleto de Carbonos
  const ringGroup = new THREE.Group();
  for (const pt of [C2, C4, C5, C6, C8]) {
    const atom = new THREE.Mesh(new THREE.SphereGeometry(0.28, 40, 40), carbonMat.clone());
    atom.position.copy(pt);
    ringGroup.add(atom);
  }
  const singlePairs: Array<[THREE.Vector3, THREE.Vector3]> = [
    [N1, C2], [C2, N3], [N3, C4], [C5, C6], [C6, N1],
    [C5, N7], [N7, C8], [N9, C4],
    [N1, M1], [N3, M3], [N7, M7], [C8, H8],
  ];
  for (const [a, b] of singlePairs) {
    ringGroup.add(createBondCylinder(a, b, 0.064, bondMat.clone()));
  }
  addDoubleBond(ringGroup, C4, C5, 0.045, bondMat.clone());
  addDoubleBond(ringGroup, C8, N9, 0.045, bondMat.clone());
  addDoubleBond(ringGroup, C2, O2, 0.045, bondMat.clone());
  addDoubleBond(ringGroup, C6, O6, 0.045, bondMat.clone());

  const ringPart = makePart(
    {
      id: 'carbon-skeleton',
      name: 'Esqueleto de Carbonos (5× C)',
      category: 'Carbono (Z = 6)',
      categoryIcon: '⬢',
      assemblyOrder: 1,
      purpose: 'Cria a estrutura rígida bicíclica (purínica) que sustenta todos os átomos e ligações da cafeína.',
      connection: 'Liga-se centralmente aos quatro nitrogénios, aos dois oxigénios carbonílicos e ao hidrogénio H8.',
      funFact: 'Os 5 carbonos têm hibridização sp², o que mantém os dois anéis da molécula perfeitamente planos.',
      description: 'Núcleo bicíclico purínico de carbono.',
      spokenSummary: 'Esqueleto de carbonos: forma o núcleo plano de dois anéis onde todos os outros átomos se ligam.',
      metrics: [
        { label: 'Número atómico', value: 'Z = 6' },
        { label: 'Hibridização', value: 'sp² (planar)' },
        { label: 'Massa molar C', value: '12,011 g/mol' },
      ],
      assembledPosition: v3(0, 0, 0),
      explodedOffset: v3(0, 0, -1.25),
      boundingRadius: 1.45,
      assemblyHint: 'Coloque o esqueleto de carbonos no centro do plano molecular.',
    },
    ringGroup,
  );

  function buildAtomPart(
    id: string,
    name: string,
    category: string,
    order: number,
    pos: THREE.Vector3,
    radius: number,
    mat: THREE.Material,
    offset: Vec3,
    purpose: string,
    connection: string,
    funFact: string,
    spokenSummary: string,
    metrics: Array<{ label: string; value: string }>,
    hint: string,
    icon: string,
  ): BuiltLabPart {
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 40, 40), mat);
    g.add(mesh);
    return makePart(
      {
        id,
        name,
        category,
        categoryIcon: icon,
        assemblyOrder: order,
        purpose,
        connection,
        funFact,
        description: purpose,
        spokenSummary,
        metrics,
        assembledPosition: v3(pos.x, pos.y, pos.z),
        explodedOffset: offset,
        boundingRadius: radius * 1.45,
        assemblyHint: hint,
      },
      g,
    );
  }

  const nMetrics = [
    { label: 'Número atómico', value: 'Z = 7' },
    { label: 'Eletronegatividade', value: '3,04 (Pauling)' },
    { label: 'Massa molar', value: '14,007 g/mol' },
  ];
  const oMetrics = [
    { label: 'Número atómico', value: 'Z = 8' },
    { label: 'Eletronegatividade', value: '3,44 (Pauling)' },
    { label: 'Ligação', value: 'Dupla C=O' },
  ];

  const atomN1 = buildAtomPart(
    'atom-n1', 'Nitrogénio N1', 'Nitrogénio (Z = 7)', 2, N1, 0.27, nitrogenMat.clone(),
    v3(-1.15, 0.15, 0.72),
    'Estabiliza o anel hexagonal e dá caráter químico de base fraca à molécula.',
    'Encaixa entre os carbonos C2 e C6 e sustenta o grupo metilo esquerdo.',
    'O nitrogénio compõe cerca de 78% do ar que respiramos, mas aqui entra em ligações covalentes sólidas.',
    'Nitrogénio N1: fecha o lado esquerdo do anel hexagonal e liga-se ao grupo metilo.',
    nMetrics, 'Encaixe o N1 azul no vértice esquerdo do anel.', '🔵',
  );
  const atomN3 = buildAtomPart(
    'atom-n3', 'Nitrogénio N3', 'Nitrogénio (Z = 7)', 3, N3, 0.27, nitrogenMat.clone(),
    v3(-0.35, -1.05, 0.80),
    'Dá rigidez estrutural para que a cafeína imite a forma da adenosina no cérebro.',
    'Posiciona-se na base entre C2 e C4 e liga-se ao metilo inferior.',
    'A semelhança com a adenosina explica por que o café bloqueia os sinais de sonolência.',
    'Nitrogénio N3: ajuda a cafeína a imitar a adenosina e bloquear o sono.',
    nMetrics, 'Encaixe o N3 azul na base inferior do anel hexagonal.', '🔵',
  );
  const atomN7 = buildAtomPart(
    'atom-n7', 'Nitrogénio N7', 'Nitrogénio (Z = 7)', 4, N7, 0.27, nitrogenMat.clone(),
    v3(0.95, 0.95, 0.75),
    'Integra o anel imidazol de 5 membros e suporta o terceiro grupo metilo.',
    'Une os carbonos C5 e C8 no topo direito da estrutura.',
    'É este terceiro metilo em N7 que diferencia a cafeína da teofilina (encontrada no chá).',
    'Nitrogénio N7: suporta o terceiro grupo metilo que distingue a cafeína da teofilina.',
    nMetrics, 'Encaixe o N7 azul no topo do anel pentagonal direito.', '🔵',
  );
  const atomN9 = buildAtomPart(
    'atom-n9', 'Nitrogénio N9', 'Nitrogénio (Z = 7)', 5, N9, 0.27, nitrogenMat.clone(),
    v3(1.15, -0.75, 0.75),
    'Possui um par de eletrões livres que pode formar pontes de hidrogénio com recetores biológicos.',
    'Fecha o anel pentagonal entre C4 e C8 através de uma ligação dupla com C8.',
    'Por não ter hidrogénio ligado a si, funciona sobretudo como aceitador de pontes de hidrogénio.',
    'Nitrogénio N9: fecha o anel de cinco membros e ajuda na ligação aos recetores.',
    nMetrics, 'Encaixe o N9 azul no canto inferior direito do anel pentagonal.', '🔵',
  );
  const atomO2 = buildAtomPart(
    'atom-o2', 'Oxigénio O2 (=O)', 'Oxigénio (Z = 8)', 6, O2, 0.25, oxygenMat.clone(),
    v3(-1.15, -0.68, 0.45),
    'Atrai densidade eletrónica criando forte polaridade para interação com proteínas cerebrais.',
    'Liga-se por ligação dupla (=O) ao carbono C2 no lado inferior esquerdo.',
    'Com eletronegatividade 3,44, o oxigénio é o elemento mais "guloso" por eletrões desta molécula.',
    'Oxigénio O2: cria polaridade através de uma ligação dupla ao carbono C2.',
    oMetrics, 'Ligue o O2 vermelho à dupla ligação inferior esquerda.', '🔴',
  );
  const atomO6 = buildAtomPart(
    'atom-o6', 'Oxigénio O6 (=O)', 'Oxigénio (Z = 8)', 7, O6, 0.25, oxygenMat.clone(),
    v3(-1.05, 0.68, 0.45),
    'Permite que a molécula se encaixe como chave-fechadura nos recetores de adenosina A1 e A2A.',
    'Liga-se por ligação dupla (=O) ao carbono C6 na zona superior esquerda.',
    'A distância entre O2 e O6 ajuda a orientar a cafeína no sítio ativo da enzima.',
    'Oxigénio O6: segundo grupo carbonílico essencial para o encaixe nos recetores.',
    oMetrics, 'Ligue o O6 vermelho à dupla ligação superior esquerda.', '🔴',
  );

  function buildMethylPart(
    id: string,
    name: string,
    order: number,
    pos: THREE.Vector3,
    offset: Vec3,
    outDir: THREE.Vector3,
    extraH: THREE.Vector3 | undefined,
    hint: string,
    connection: string,
    funFact: string,
  ): BuiltLabPart {
    const g = new THREE.Group();
    const c = new THREE.Mesh(new THREE.SphereGeometry(0.24, 34, 34), carbonMat.clone());
    g.add(c);

    const dir = outDir.clone().normalize();
    const up = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const tangent = new THREE.Vector3().crossVectors(dir, up).normalize();
    const bitangent = new THREE.Vector3().crossVectors(dir, tangent).normalize();

    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      const hPos = dir.clone().multiplyScalar(0.24)
        .add(tangent.clone().multiplyScalar(Math.cos(a) * 0.42))
        .add(bitangent.clone().multiplyScalar(Math.sin(a) * 0.42));
      const h = new THREE.Mesh(new THREE.SphereGeometry(0.145, 28, 28), hydrogenMat.clone());
      h.position.copy(hPos);
      g.add(h);
      g.add(createBondCylinder(new THREE.Vector3(0, 0, 0), hPos, 0.036, bondMat.clone()));
    }

    if (extraH) {
      const relH = extraH.clone().sub(pos);
      const hMesh = new THREE.Mesh(new THREE.SphereGeometry(0.155, 28, 28), hydrogenMat.clone());
      hMesh.position.copy(relH);
      g.add(hMesh);
    }

    const purpose = 'Aumenta a afinidade por lípidos, facilitando a passagem da cafeína pelo cérebro.';
    return makePart(
      {
        id,
        name,
        category: 'Grupo Metilo (–CH₃)',
        categoryIcon: '⚛️',
        assemblyOrder: order,
        purpose,
        connection,
        funFact,
        description: purpose,
        spokenSummary: `${name}: aumenta a solubilidade em gorduras e ajuda a cafeína a chegar rapidamente ao cérebro.`,
        metrics: [
          { label: 'Fórmula', value: '–CH₃ (tetraédrico)' },
          { label: 'Hibridização', value: 'sp³ (~109,5°)' },
          { label: 'Átomos H', value: extraH ? '3 + H8 aromático' : '3 hidrogénios' },
        ],
        assembledPosition: v3(pos.x, pos.y, pos.z),
        explodedOffset: offset,
        boundingRadius: 0.58,
        assemblyHint: hint,
      },
      g,
    );
  }

  const methyl1 = buildMethylPart(
    'methyl-1', 'Grupo Metilo N1 (–CH₃)', 8, M1, v3(-1.25, 0.35, -0.52),
    new THREE.Vector3(-1, 0.1, 0), undefined,
    'Encaixe o metilo N1 na ligação esquerda exterior.',
    'Encaixa na extremidade esquerda, diretamente no nitrogénio N1.',
    'O fígado remove primeiro um destes grupos metilo para transformar a cafeína em paraxantina.',
  );
  const methyl3 = buildMethylPart(
    'methyl-3', 'Grupo Metilo N3 (–CH₃)', 9, M3, v3(0.65, -0.45, -0.65),
    new THREE.Vector3(0.15, -1, 0), undefined,
    'Encaixe o metilo N3 na base inferior.',
    'Liga-se ao nitrogénio N3 na base do anel de 6 membros.',
    'Cada ligação C–H num grupo metilo forma um ângulo tetraédrico próximo de 109,5 graus.',
  );
  const methyl7 = buildMethylPart(
    'methyl-7', 'Grupo Metilo N7 + H8', 10, M7, v3(1.18, 0.55, -0.42),
    new THREE.Vector3(0.6, 0.85, 0), H8,
    'Encaixe o metilo N7 no topo direito.',
    'Fixa-se no nitrogénio N7 enquanto o hidrogénio H8 fecha o carbono C8.',
    'A presença simultânea dos 3 grupos metilo dá à cafeína o nome químico 1,3,7-trimetilxantina.',
  );

  // Orbitais π
  const orbitalGroup = new THREE.Group();
  const lobeMat = new THREE.MeshPhysicalMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.45,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    roughness: 0.15,
  });
  const lobeMatBottom = new THREE.MeshPhysicalMaterial({
    color: 0xa78bfa,
    emissive: 0x7c3aed,
    emissiveIntensity: 0.42,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    roughness: 0.15,
  });

  for (const zSign of [1, -1]) {
    const cloud = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.16, 20, 64),
      zSign > 0 ? lobeMat.clone() : lobeMatBottom.clone(),
    );
    cloud.scale.set(1.25, 0.82, 0.72);
    cloud.position.set(0.12, 0.05, zSign * 0.44);
    orbitalGroup.add(cloud);
  }

  const electronMat = new THREE.MeshStandardMaterial({
    color: 0x7dd3fc,
    emissive: 0x38bdf8,
    emissiveIntensity: 1.9,
    roughness: 0.08,
  });
  const electrons: THREE.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.068, 20, 20), electronMat);
    orbitalGroup.add(e);
    electrons.push(e);
  }

  const orbitalPart = makePart(
    {
      id: 'pi-orbitals',
      name: 'Orbitais π e Eletrões',
      category: 'Nuvem Eletrónica',
      categoryIcon: '🌀',
      assemblyOrder: 11,
      purpose: 'Partilham eletrões deslocalizados sobre todo o anel aromático, reduzindo a energia e estabilizando a cafeína.',
      connection: 'Envolvem acima e abaixo todo o plano formado pelos átomos de carbono e nitrogénio.',
      funFact: 'As duas cores (azul e violeta) representam as fases opostas da função de onda quântica.',
      description: 'Nuvem de densidade eletrónica π deslocalizada.',
      spokenSummary: 'Orbitais pi: partilham eletrões por cima e por baixo dos anéis, dando estabilidade quântica à molécula.',
      metrics: [
        { label: 'Tipo', value: 'Orbital molecular π' },
        { label: 'Fases', value: '+ (azul) / − (violeta)' },
        { label: 'Simetria', value: 'Ressonância aromática' },
      ],
      assembledPosition: v3(0, 0, 0),
      explodedOffset: v3(0, 0, 1.55),
      boundingRadius: 1.25,
      assemblyHint: 'Envolva os anéis aromáticos com a nuvem de orbitais π.',
    },
    orbitalGroup,
  );

  const parts = [
    ringPart,
    atomN1,
    atomN3,
    atomN7,
    atomN9,
    atomO2,
    atomO6,
    methyl1,
    methyl3,
    methyl7,
    orbitalPart,
  ];
  for (const p of parts) root.add(p.object);

  let phase = 0;
  function updateAnimation(dt: number): void {
    phase += dt * 1.45;
    for (let i = 0; i < electrons.length; i++) {
      const a = phase + (i / electrons.length) * Math.PI * 2;
      const zSign = i % 2 === 0 ? 1 : -1;
      electrons[i].position.set(
        0.12 + Math.cos(a) * 1.18,
        0.05 + Math.sin(a) * 0.78,
        zSign * (0.44 + Math.sin(a * 2) * 0.08),
      );
    }
  }
  updateAnimation(0);

  return {
    summary,
    root,
    parts,
    updateAnimation,
    resetAnimation: () => {
      phase = 0;
      updateAnimation(0);
    },
    getAnimationStatus: () => 'Ressonância aromática ativa',
    dispose: () => {
      disposeObjectTree(root);
      tex?.dispose();
    },
  };
}

/* ============================================================================
 * 3. CÉLULA EUCARIÓTICA EM CORTE (Biologia)
 * ========================================================================== */

function buildEukaryoticCell(): BuiltLabModel {
  const root = new THREE.Group();
  root.name = 'model-cell';
  const tex = createProceduralTextureSet();

  const summary: ModelSummary = {
    id: 'cell',
    name: 'Célula Eucariótica',
    subtitle: 'Organelos em Corte 3D',
    discipline: 'Biologia',
    description:
      'Modelo anatómico de célula animal em corte com texturas orgânicas PBR, núcleo, nucléolo, retículo rugoso, Golgi, mitocôndrias, lisossomas e centríolos.',
    partCount: 9,
    hasAnimation: true,
    animationLabel: 'Pulso Vital',
  };

  // --- 1. Membrana Plasmática ---
  const membraneGroup = new THREE.Group();
  const outerShellMat = new THREE.MeshPhysicalMaterial({
    color: 0x14b8a6,
    metalness: 0.04,
    roughness: 0.28,
    roughnessMap: tex?.organicRoughness ?? null,
    bumpMap: tex?.organicBump ?? null,
    bumpScale: 0.022,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const outerBowl = new THREE.Mesh(
    new THREE.SphereGeometry(1.75, 56, 36, 0, Math.PI * 2, Math.PI * 0.46, Math.PI * 0.54),
    outerShellMat,
  );
  outerBowl.scale.y = 0.72;
  membraneGroup.add(outerBowl);

  const cytoFloor = new THREE.Mesh(
    new THREE.CircleGeometry(1.70, 56),
    new THREE.MeshPhysicalMaterial({
      color: 0x0f766e,
      metalness: 0.02,
      roughness: 0.42,
      roughnessMap: tex?.organicRoughness ?? null,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    }),
  );
  cytoFloor.rotation.x = -Math.PI / 2;
  cytoFloor.position.y = 0.14;
  membraneGroup.add(cytoFloor);

  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(1.73, 0.075, 20, 64),
    new THREE.MeshStandardMaterial({
      color: 0x2dd4bf,
      metalness: 0.15,
      roughness: 0.32,
      bumpMap: tex?.organicBump ?? null,
      bumpScale: 0.015,
    }),
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.14;
  membraneGroup.add(rim);

  const channelMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.32, metalness: 0.14 });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.25;
    const ch = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.22, 18), channelMat.clone());
    ch.position.set(Math.cos(a) * 1.73, 0.14, Math.sin(a) * 1.73);
    ch.rotation.z = Math.PI / 2;
    ch.rotation.y = -a;
    membraneGroup.add(ch);
  }

  const membranePart = makePart(
    {
      id: 'cell-membrane',
      name: 'Membrana Plasmática',
      category: 'Fronteira Celular',
      categoryIcon: '🫧',
      assemblyOrder: 1,
      purpose: 'Protege a célula e controla com rigor que substâncias, nutrientes e iões podem entrar ou sair.',
      connection: 'Envolve todo o citoplasma e contém os organelos internos; os canais amarelos são proteínas de transporte.',
      funFact: 'A sua espessura real é de apenas 7 a 10 nanómetros — cerca de 10 000 vezes mais fina que um fio de cabelo.',
      description: 'Bicamada fosfolipídica semipermeável em corte.',
      spokenSummary: 'Membrana plasmática: fronteira seletiva que protege a célula e regula tudo o que entra e sai.',
      metrics: [
        { label: 'Estrutura', value: 'Bicamada fosfolipídica' },
        { label: 'Espessura real', value: '~7–10 nm' },
        { label: 'Função', value: 'Permeabilidade seletiva' },
      ],
      assembledPosition: v3(0, -0.25, 0),
      explodedOffset: v3(0, -0.95, -0.35),
      boundingRadius: 1.55,
      assemblyHint: 'A membrana plasmática serve de base contentora a toda a célula.',
    },
    membraneGroup,
  );

  // --- 2. Núcleo Celular ---
  const nucleusGroup = new THREE.Group();
  const nucShell = new THREE.Mesh(
    new THREE.SphereGeometry(0.62, 48, 36, Math.PI * 0.72, Math.PI * 1.50, 0, Math.PI),
    new THREE.MeshPhysicalMaterial({
      color: 0x6366f1,
      roughness: 0.34,
      roughnessMap: tex?.organicRoughness ?? null,
      bumpMap: tex?.organicBump ?? null,
      bumpScale: 0.02,
      metalness: 0.06,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    }),
  );
  nucleusGroup.add(nucShell);

  const poreMat = new THREE.MeshStandardMaterial({ color: 0xc7d2fe, roughness: 0.32 });
  for (let i = 0; i < 18; i++) {
    const theta = Math.acos(1 - 2 * ((i + 0.5) / 18));
    const phi = (i * 2.39996) % (Math.PI * 2);
    if (phi > Math.PI * 0.20 && phi < Math.PI * 0.74) continue;
    const pore = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.015, 8, 16), poreMat);
    const nx = -Math.sin(theta) * Math.cos(phi);
    const ny = Math.cos(theta);
    const nz = Math.sin(theta) * Math.sin(phi);
    pore.position.set(nx * 0.62, ny * 0.62, nz * 0.62);
    pore.lookAt(nx * 2, ny * 2, nz * 2);
    nucleusGroup.add(pore);
  }

  const nucleusPart = makePart(
    {
      id: 'nucleus',
      name: 'Núcleo Celular',
      category: 'Informação Genética',
      categoryIcon: '🧬',
      assemblyOrder: 2,
      purpose: 'Guarda o ADN cromossómico e comanda as instruções para construir todas as proteínas da célula.',
      connection: 'Fica no centro da célula, aloja o nucléolo no seu interior e liga-se ao retículo rugoso.',
      funFact: 'Se esticássemos o ADN de um único núcleo humano, ele teria cerca de 2 metros de comprimento!',
      description: 'Centro de comando genético com poros nucleares.',
      spokenSummary: 'Núcleo celular: guarda o ADN e coordena todas as instruções vitais da célula.',
      metrics: [
        { label: 'Conteúdo', value: 'ADN / Cromatina' },
        { label: 'Envoltório', value: 'Dupla membrana + poros' },
        { label: 'Diâmetro real', value: '~5–10 µm' },
      ],
      assembledPosition: v3(-0.18, 0.38, -0.22),
      explodedOffset: v3(-0.55, 0.95, -0.75),
      boundingRadius: 0.72,
      assemblyHint: 'Encaixe o núcleo violeta próximo do centro da célula.',
    },
    nucleusGroup,
  );

  // --- 3. Nucléolo ---
  const nucleolusGroup = new THREE.Group();
  const nucleolusMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 36, 36),
    new THREE.MeshPhysicalMaterial({
      color: 0xdb2777,
      emissive: 0x831843,
      emissiveIntensity: 0.38,
      roughness: 0.28,
      bumpMap: tex?.organicBump ?? null,
      bumpScale: 0.018,
      clearcoat: 0.55,
    }),
  );
  nucleolusGroup.add(nucleolusMesh);

  const nucleolusPart = makePart(
    {
      id: 'nucleolus',
      name: 'Nucléolo',
      category: 'Informação Genética',
      categoryIcon: '🟣',
      assemblyOrder: 3,
      purpose: 'Fabrica os componentes dos ribossomas (as pequenas fábricas que montam proteínas).',
      connection: 'Encaixa diretamente no centro oco do núcleo celular.',
      funFact: 'Ao contrário dos outros organelos, o nucléolo não tem membrana própria à sua volta.',
      description: 'Região densa produtora de ribossomas.',
      spokenSummary: 'Nucléolo: fábrica interna do núcleo que produz as peças dos ribossomas.',
      metrics: [
        { label: 'Função', value: 'Síntese de ARNr' },
        { label: 'Membrana', value: 'Não membranoso' },
        { label: 'Composição', value: 'ARN + proteínas' },
      ],
      assembledPosition: v3(-0.18, 0.40, -0.18),
      explodedOffset: v3(-0.18, 1.48, 0.48),
      boundingRadius: 0.36,
      assemblyHint: 'Encaixe o nucléolo rosa denso exatamente no interior do núcleo.',
    },
    nucleolusGroup,
  );

  // --- 4. Retículo Endoplasmático Rugoso ---
  const erGroup = new THREE.Group();
  const erMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.38,
    roughnessMap: tex?.organicRoughness ?? null,
    bumpMap: tex?.organicBump ?? null,
    bumpScale: 0.015,
    metalness: 0.06,
  });
  const riboMat = new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.35 });
  for (let layer = 0; layer < 3; layer++) {
    const arcR = 0.78 + layer * 0.17;
    const sheet = new THREE.Mesh(
      new THREE.TorusGeometry(arcR, 0.058, 14, 40, Math.PI * 1.1),
      erMat.clone(),
    );
    sheet.rotation.x = Math.PI / 2;
    sheet.rotation.z = Math.PI * 0.55;
    sheet.scale.y = 0.85;
    sheet.position.y = (layer - 1) * 0.08;
    erGroup.add(sheet);

    for (let r = 0; r < 8; r++) {
      const a = Math.PI * 0.60 + (r / 7) * Math.PI * 0.98;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 12), riboMat);
      dot.position.set(Math.cos(a) * arcR, (layer - 1) * 0.08 + 0.052, Math.sin(a) * arcR * 0.85);
      erGroup.add(dot);
    }
  }

  const erPart = makePart(
    {
      id: 'er-rough',
      name: 'Retículo Endoplasmático Rugoso',
      category: 'Síntese Proteica',
      categoryIcon: '🧪',
      assemblyOrder: 4,
      purpose: 'Produz, dobra e controla a qualidade das proteínas graças aos ribossomas que o cobrem.',
      connection: 'Abraça diretamente a parte externa do núcleo e envia vesículas para o Complexo de Golgi.',
      funFact: 'Os pontos amarelos (ribossomas) dão-lhe aspeto rugoso ao microscópio eletrónico.',
      description: 'Cisternas achatadas cravadas de ribossomas.',
      spokenSummary: 'Retículo rugoso: usa os ribossomas amarelos para fabricar e dobrar novas proteínas.',
      metrics: [
        { label: 'Marca', value: 'Ribossomas aderidos' },
        { label: 'Função', value: 'Síntese e dobragem' },
        { label: 'Ligação', value: 'Contínuo com o núcleo' },
      ],
      assembledPosition: v3(-0.22, 0.20, -0.18),
      explodedOffset: v3(-1.45, 0.75, -0.35),
      boundingRadius: 0.92,
      assemblyHint: 'Envolva o lado esquerdo do núcleo com as cisternas azuis do retículo.',
    },
    erGroup,
  );

  // --- 5. Complexo de Golgi ---
  const golgiGroup = new THREE.Group();
  const golgiMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.34,
    roughnessMap: tex?.organicRoughness ?? null,
    bumpMap: tex?.organicBump ?? null,
    bumpScale: 0.014,
    metalness: 0.06,
  });
  for (let i = 0; i < 4; i++) {
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(0.38 - i * 0.035, 0.052, 14, 34, Math.PI * 0.95),
      golgiMat.clone(),
    );
    arc.scale.z = 1.4;
    arc.rotation.x = Math.PI / 2;
    arc.rotation.z = -0.35;
    arc.position.set(i * 0.09, (i - 1.5) * 0.055, 0);
    golgiGroup.add(arc);
  }
  for (const [vx, vy, vz] of [[0.34, 0.08, 0.26], [0.42, -0.02, 0.05], [0.30, 0.12, -0.22]]) {
    const ves = new THREE.Mesh(
      new THREE.SphereGeometry(0.065, 18, 18),
      new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.28 }),
    );
    ves.position.set(vx, vy, vz);
    golgiGroup.add(ves);
  }

  const golgiPart = makePart(
    {
      id: 'golgi',
      name: 'Complexo de Golgi',
      category: 'Empacotamento',
      categoryIcon: '📦',
      assemblyOrder: 5,
      purpose: 'Funciona como os "correios da célula": etiqueta, empacota e envia proteínas em vesículas para o destino certo.',
      connection: 'Recebe vesículas do retículo rugoso e expede-as rumo à membrana ou aos lisossomas.',
      funFact: 'Descoberto em 1898 por Camillo Golgi através de uma técnica inovadora de coloração com prata.',
      description: 'Pilha de cisternas curvas de triagem e secreção.',
      spokenSummary: 'Complexo de Golgi: empacota e etiqueta proteínas em vesículas para envio dentro ou fora da célula.',
      metrics: [
        { label: 'Polos', value: 'Face Cis e Trans' },
        { label: 'Função', value: 'Triagem e secreção' },
        { label: 'Vesículas', value: '3 brotos secretores' },
      ],
      assembledPosition: v3(0.68, 0.22, 0.56),
      explodedOffset: v3(1.15, 0.95, 1.05),
      boundingRadius: 0.55,
      assemblyHint: 'Coloque o Complexo de Golgi dourado no quadrante frontal direito.',
    },
    golgiGroup,
  );

  function buildMitoGeometry(scale = 1): THREE.Group {
    const g = new THREE.Group();
    const outer = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.18 * scale, 0.42 * scale, 16, 28),
      new THREE.MeshPhysicalMaterial({
        color: 0xea580c,
        roughness: 0.32,
        bumpMap: tex?.organicBump ?? null,
        bumpScale: 0.015,
        clearcoat: 0.48,
      }),
    );
    outer.rotation.z = Math.PI / 2;
    g.add(outer);

    const innerMat = new THREE.MeshStandardMaterial({ color: 0xfde047, roughness: 0.34 });
    for (let i = -2; i <= 2; i++) {
      const crista = new THREE.Mesh(
        new THREE.BoxGeometry(0.03 * scale, 0.21 * scale, 0.22 * scale),
        innerMat,
      );
      crista.position.set(i * 0.085 * scale, 0.07 * scale, 0);
      g.add(crista);
    }
    return g;
  }

  // --- 6. Mitocôndria Principal ---
  const mito1Group = buildMitoGeometry(1.08);
  mito1Group.rotation.y = 0.45;
  const mito1Part = makePart(
    {
      id: 'mitochondria-main',
      name: 'Mitocôndria (Corte)',
      category: 'Bioenergética',
      categoryIcon: '🔋',
      assemblyOrder: 6,
      purpose: 'Converte nutrientes e oxigénio em ATP, a moeda energética que alimenta toda a célula.',
      connection: 'Flutua livremente no citoplasma perto das zonas que mais energia consomem.',
      funFact: 'As mitocôndrias possuem o seu próprio ADN circular — herança exclusiva da mãe na maioria dos mamíferos.',
      description: 'Central energética produtora de ATP.',
      spokenSummary: 'Mitocôndria: a central energética da célula que transforma glicose e oxigénio em energia ATP.',
      metrics: [
        { label: 'Produto', value: 'ATP (energia)' },
        { label: 'ADN próprio', value: 'Mitocondrial circular' },
        { label: 'Cristas', value: 'Membrana dobrada' },
      ],
      assembledPosition: v3(0.86, 0.24, -0.34),
      explodedOffset: v3(1.45, 0.85, -0.65),
      boundingRadius: 0.52,
      assemblyHint: 'Coloque a mitocôndria principal no setor direito da célula.',
    },
    mito1Group,
  );

  // --- 7. Mitocôndria Secundária ---
  const mito2Group = buildMitoGeometry(0.88);
  mito2Group.rotation.y = -0.62;
  const mito2Part = makePart(
    {
      id: 'mitochondria-secondary',
      name: 'Mitocôndria Periférica',
      category: 'Bioenergética',
      categoryIcon: '🔋',
      assemblyOrder: 7,
      purpose: 'Reforça a produção contínua de energia química em zonas periféricas do citoplasma.',
      connection: 'Trabalha em paralelo com a mitocôndria principal na respiração celular aeróbica.',
      funFact: 'Uma única célula muscular cardíaca pode abrigar mais de 5000 mitocôndrias!',
      description: 'Segunda central energética no citoplasma.',
      spokenSummary: 'Mitocôndria periférica: ajuda a manter o abastecimento constante de energia em toda a célula.',
      metrics: [
        { label: 'Reação', value: 'Glicose + O₂ → ATP' },
        { label: 'Origem', value: 'Teoria endossimbiótica' },
        { label: 'Forma', value: 'Bastão (~0,5–1 µm)' },
      ],
      assembledPosition: v3(-0.78, 0.16, 0.82),
      explodedOffset: v3(-1.25, 0.45, 1.35),
      boundingRadius: 0.44,
      assemblyHint: 'Encaixe a segunda mitocôndria na região frontal esquerda.',
    },
    mito2Group,
  );

  // --- 8. Lisossomas ---
  const lysoGroup = new THREE.Group();
  const lysoMat = new THREE.MeshPhysicalMaterial({
    color: 0x10b981,
    roughness: 0.22,
    clearcoat: 0.72,
  });
  for (const [lx, ly, lz, r] of [
    [0, 0, 0, 0.17],
    [0.26, 0.06, -0.18, 0.125],
    [-0.18, -0.02, 0.22, 0.11],
  ]) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(r, 28, 28), lysoMat.clone());
    s.position.set(lx, ly, lz);
    lysoGroup.add(s);
  }
  const lysoPart = makePart(
    {
      id: 'lysosomes',
      name: 'Lisossomas e Vesículas',
      category: 'Digestão Celular',
      categoryIcon: '♻️',
      assemblyOrder: 8,
      purpose: 'Reciclam resíduos celulares e destroem bactérias ou organelos envelhecidos com enzimas ácidas.',
      connection: 'Originam-se no Complexo de Golgi e circulam pelo citoplasma perto da membrana.',
      funFact: 'O interior dos lisossomas é tão ácido (pH ~4,5) quanto o sumo de tomate ou vinagre diluído.',
      description: 'Bolsas ácidas de digestão e reciclagem celular.',
      spokenSummary: 'Lisossomas: usam enzimas ácidas para reciclar resíduos e manter a célula limpa.',
      metrics: [
        { label: 'pH interno', value: 'Ácido (~4,5–5,0)' },
        { label: 'Enzimas', value: 'Hidrolases ácidas' },
        { label: 'Função', value: 'Autofagia e reciclagem' },
      ],
      assembledPosition: v3(0.18, 0.12, 1.05),
      explodedOffset: v3(0.25, 0.65, 1.55),
      boundingRadius: 0.42,
      assemblyHint: 'Posicione o grupo de lisossomas verdes perto da margem frontal.',
    },
    lysoGroup,
  );

  // --- 9. Centríolos ---
  const centGroup = new THREE.Group();
  const centMat = new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.28, metalness: 0.28 });
  function makeCentrioleBarrel(): THREE.Group {
    const b = new THREE.Group();
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.32, 12), centMat.clone());
      tube.position.set(Math.cos(a) * 0.095, 0, Math.sin(a) * 0.095);
      b.add(tube);
    }
    return b;
  }
  const cA = makeCentrioleBarrel();
  const cB = makeCentrioleBarrel();
  cB.rotation.z = Math.PI / 2;
  cB.position.set(0.16, 0.08, 0.12);
  centGroup.add(cA, cB);

  const centPart = makePart(
    {
      id: 'centrioles',
      name: 'Centríolos (Centrossoma)',
      category: 'Divisão Celular',
      categoryIcon: '✖️',
      assemblyOrder: 9,
      purpose: 'Organizam os cabos de microtúbulos que puxam e separam corretamente os cromossomas na divisão celular.',
      connection: 'Alojam-se perto do núcleo em posição perpendicular (90° entre si).',
      funFact: 'Cada centríolo segue uma simetria geométrica perfeita de 9 tripletos de túbulos de tubulina.',
      description: 'Par de cilindros organizadores da mitose.',
      spokenSummary: 'Centríolos: par de cilindros perpendiculares que organizam a separação do ADN durante a divisão celular.',
      metrics: [
        { label: 'Simetria', value: '9 tripletos (9×3)' },
        { label: 'Proteína', value: 'Tubulina' },
        { label: 'Ângulo', value: '90° entre si' },
      ],
      assembledPosition: v3(0.45, 0.26, -0.82),
      explodedOffset: v3(0.75, 1.35, -1.25),
      boundingRadius: 0.38,
      assemblyHint: 'Encaixe os centríolos perpendiculares no setor traseiro direito.',
    },
    centGroup,
  );

  const parts = [
    membranePart,
    nucleusPart,
    nucleolusPart,
    erPart,
    golgiPart,
    mito1Part,
    mito2Part,
    lysoPart,
    centPart,
  ];
  for (const p of parts) root.add(p.object);

  function updateAnimation(_dt: number, elapsed: number, explodeFactor: number): void {
    const gentle = 1 - Math.min(1, explodeFactor);
    const pulse = 1 + Math.sin(elapsed * 2.2) * 0.045 * gentle;
    nucleolusMesh.scale.setScalar(pulse);
    centGroup.rotation.y = elapsed * 0.25 * gentle;
  }

  return {
    summary,
    root,
    parts,
    updateAnimation,
    resetAnimation: () => {
      nucleolusMesh.scale.setScalar(1);
      centGroup.rotation.set(0, 0, 0);
    },
    getAnimationStatus: () => 'Pulso metabólico ativo',
    dispose: () => {
      disposeObjectTree(root);
      tex?.dispose();
    },
  };
}

export interface BuiltInModelEntry {
  summary: ModelSummary;
  build: () => BuiltLabModel;
}

export const BUILT_IN_MODELS: ReadonlyArray<BuiltInModelEntry> = [
  {
    summary: {
      id: 'engine',
      name: 'Motor Monocilíndrico',
      subtitle: 'Ciclo Otto de 4 Tempos',
      discipline: 'Engenharia Mecânica',
      description:
        'Motor em corte com cinemática biela-manivela, válvulas e vela de ignição.',
      partCount: 8,
      hasAnimation: true,
      animationLabel: 'Ciclo 4 Tempos',
    },
    build: buildFourStrokeEngine,
  },
  {
    summary: {
      id: 'caffeine',
      name: 'Molécula de Cafeína',
      subtitle: 'C₈H₁₀N₄O₂ · Orbitais π',
      discipline: 'Química',
      description:
        'Átomos CPK (C, H, O, N), ligações covalentes e nuvem eletrónica π.',
      partCount: 11,
      hasAnimation: true,
      animationLabel: 'Eletrões π',
    },
    build: buildCaffeineMolecule,
  },
  {
    summary: {
      id: 'cell',
      name: 'Célula Eucariótica',
      subtitle: 'Organelos em Corte 3D',
      discipline: 'Biologia',
      description:
        'Membrana, núcleo, nucléolo, retículo rugoso, Golgi, mitocôndrias, lisossomas e centríolos.',
      partCount: 9,
      hasAnimation: true,
      animationLabel: 'Pulso Vital',
    },
    build: buildEukaryoticCell,
  },
];
