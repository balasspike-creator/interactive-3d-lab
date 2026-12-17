/**
 * Custom GLB / GLTF model importer using Three.js GLTFLoader + DRACOLoader.
 * Automatically normalizes scale/center, extracts sub-meshes as inspectable parts,
 * computes radial explode vectors from bounding box centroids, and generates Portuguese specs.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  disposeObjectTree,
  type BuiltLabModel,
  type BuiltLabPart,
  type SavedMaterialState,
} from './models-library.ts';
import type { ModelSummary, PartSpec } from './types.ts';

const DRACO_DECODER_PATH = './draco/gltf/';
const TARGET_MODEL_SIZE = 3.5;
const MAX_EXPLODED_PARTS = 28;

function prettifyNodeName(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .replace(/[_.-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return `Componente ${fallbackIndex + 1}`;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function countGeometryStats(obj: THREE.Object3D): { vertices: number; triangles: number } {
  let vertices = 0;
  let triangles = 0;
  obj.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.geometry) return;
    const pos = child.geometry.attributes.position;
    if (pos) vertices += pos.count;
    if (child.geometry.index) {
      triangles += Math.floor(child.geometry.index.count / 3);
    } else if (pos) {
      triangles += Math.floor(pos.count / 3);
    }
  });
  return { vertices, triangles };
}

function cloneAndCollectMaterials(root: THREE.Object3D): SavedMaterialState[] {
  const saved: SavedMaterialState[] = [];
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    if (Array.isArray(child.material)) {
      child.material = child.material.map((m) => m.clone());
    } else if (child.material) {
      child.material = child.material.clone();
    }
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    for (const mat of mats) {
      if (mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshPhysicalMaterial) {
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

/**
 * Selects inspectable top-level sub-assemblies or sub-meshes from a loaded GLTF scene.
 */
function extractCandidates(sceneRoot: THREE.Object3D): THREE.Object3D[] {
  // Collect meshes with real geometry
  const meshes: THREE.Mesh[] = [];
  sceneRoot.traverse((child) => {
    if (child instanceof THREE.Mesh && child.geometry) {
      meshes.push(child);
    }
  });

  if (meshes.length === 0) return [];
  if (meshes.length === 1) return [meshes[0]];

  // Prefer direct meaningful children if they partition the scene nicely
  let candidates = sceneRoot.children.filter((child) => {
    let hasMesh = false;
    child.traverse((sub) => {
      if (sub instanceof THREE.Mesh) hasMesh = true;
    });
    return hasMesh;
  });

  // Unwrap single container nodes until we split into multiple sub-assemblies
  while (candidates.length === 1 && candidates[0].children.length > 0 && !(candidates[0] instanceof THREE.Mesh)) {
    const next = candidates[0].children.filter((child) => {
      let hasMesh = false;
      child.traverse((sub) => {
        if (sub instanceof THREE.Mesh) hasMesh = true;
      });
      return hasMesh;
    });
    if (next.length === 0) break;
    candidates = next;
  }

  // If too few groups, fall back to individual meshes (up to MAX_EXPLODED_PARTS)
  if (candidates.length <= 1 && meshes.length > 1) {
    return meshes.slice(0, MAX_EXPLODED_PARTS);
  }
  return candidates.slice(0, MAX_EXPLODED_PARTS);
}

export async function loadGlbFileAsLabModel(file: File): Promise<BuiltLabModel> {
  const objectUrl = URL.createObjectURL(file);
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath(DRACO_DECODER_PATH);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  try {
    const gltf = await gltfLoader.loadAsync(objectUrl);
    const loadedScene = gltf.scene;
    loadedScene.updateMatrixWorld(true);

    // Measure overall bounding box to normalize scale & center at origin
    const overallBox = new THREE.Box3().setFromObject(loadedScene);
    const overallSize = new THREE.Vector3();
    const overallCenter = new THREE.Vector3();
    overallBox.getSize(overallSize);
    overallBox.getCenter(overallCenter);

    const maxDim = Math.max(overallSize.x, overallSize.y, overallSize.z, 0.001);
    const normScale = TARGET_MODEL_SIZE / maxDim;

    const candidates = extractCandidates(loadedScene);
    if (candidates.length === 0) {
      disposeObjectTree(loadedScene);
      throw new Error('O ficheiro não contém malhas 3D visíveis.');
    }

    const root = new THREE.Group();
    const baseName = file.name.replace(/\.(glb|gltf)$/i, '');
    root.name = `custom-${baseName}`;

    const parts: BuiltLabPart[] = [];
    const totalCount = candidates.length;

    candidates.forEach((candidate, idx) => {
      candidate.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(candidate);
      const boxCenter = new THREE.Vector3();
      const boxSize = new THREE.Vector3();
      box.getCenter(boxCenter);
      box.getSize(boxSize);

      // Compute normalized center relative to overall scene center
      const relCenter = boxCenter.clone().sub(overallCenter).multiplyScalar(normScale);

      // Wrap candidate inside its own normalized part group centered at relCenter
      const wrapper = new THREE.Group();
      const partId = `glb-part-${idx}`;
      wrapper.name = partId;
      wrapper.position.copy(relCenter);

      // Preserve world transform relative to candidate boxCenter, shifted into normalized root frame
      const worldMatrix = candidate.matrixWorld.clone();
      const detachGroup = new THREE.Group();
      candidate.removeFromParent();
      detachGroup.add(candidate);
      candidate.position.set(0, 0, 0);
      candidate.quaternion.identity();
      candidate.scale.set(1, 1, 1);
      candidate.applyMatrix4(worldMatrix);

      // Shift by -boxCenter then scale uniformly around relCenter origin
      detachGroup.position.copy(boxCenter).multiplyScalar(-normScale);
      detachGroup.scale.setScalar(normScale);
      wrapper.add(detachGroup);

      // Radial explode vector outward from overall center (with fallback direction for central parts)
      const radial = relCenter.clone();
      if (radial.lengthSq() < 0.015) {
        const angle = (idx / Math.max(1, totalCount)) * Math.PI * 2;
        radial.set(Math.cos(angle), 0.35, Math.sin(angle));
      }
      const dist = radial.length();
      const explodeMag = Math.max(1.05, Math.min(2.1, dist * 0.95 + 0.95));
      const explodedOffset = radial.normalize().multiplyScalar(explodeMag);

      // Bounding sphere radius scaled into lab space
      const normSize = boxSize.clone().multiplyScalar(normScale);
      const boundingRadius = Math.max(0.28, normSize.length() * 0.45);
      const stats = countGeometryStats(wrapper);
      const displayName = prettifyNodeName(candidate.name, idx);

      const materials = cloneAndCollectMaterials(wrapper);
      wrapper.traverse((node) => {
        node.userData.partId = partId;
        if (node instanceof THREE.Mesh) {
          node.castShadow = true;
          node.receiveShadow = true;
        }
      });

      const spec: PartSpec = {
        id: partId,
        name: displayName,
        category: 'Sub-malha Importada',
        categoryIcon: '🧊',
        assemblyOrder: idx + 1,
        purpose: `Componente extraído automaticamente de "${file.name}" para inspeção e desmontagem interativa.`,
        connection: 'Encaixa na posição relativa original dentro da montagem principal do modelo importado.',
        funFact: `Contém ${stats.triangles.toLocaleString('pt-PT')} triângulos e ${stats.vertices.toLocaleString('pt-PT')} vértices.`,
        description:
          `Componente extraído automaticamente de "${file.name}". ` +
          `O vetor de vista explodida foi calculado a partir do centroide da bounding box.`,
        spokenSummary: `${displayName}: sub-peça importada com ${stats.triangles} triângulos.`,
        metrics: [
          { label: 'Triângulos', value: stats.triangles.toLocaleString('pt-PT') },
          { label: 'Vértices', value: stats.vertices.toLocaleString('pt-PT') },
          {
            label: 'Dimensões',
            value: `${normSize.x.toFixed(2)} × ${normSize.y.toFixed(2)} × ${normSize.z.toFixed(2)} u`,
          },
        ],
        assembledPosition: { x: relCenter.x, y: relCenter.y, z: relCenter.z },
        explodedOffset: { x: explodedOffset.x, y: explodedOffset.y, z: explodedOffset.z },
        boundingRadius,
        assemblyHint: `Alinhe "${displayName}" com a silhueta correspondente.`,
      };

      parts.push({ spec, object: wrapper, materials });
      root.add(wrapper);
    });

    // Clean up any leftover empty source scene nodes
    disposeObjectTree(loadedScene);

    const summary: ModelSummary = {
      id: `custom-${Date.now()}`,
      name: prettifyNodeName(baseName, 0),
      subtitle: file.name,
      discipline: 'Importado (GLB/GLTF)',
      description: `Modelo personalizado carregado localmente com ${parts.length} sub-peça(s) inspecionáveis e vista explodida radial automática.`,
      partCount: parts.length,
      hasAnimation: false,
      isCustom: true,
    };

    return {
      summary,
      root,
      parts,
      dispose: () => {
        // Explicitly dispose imported GLB/GLTF textures before disposing materials & geometries
        const textures = new Set<THREE.Texture>();
        root.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!mat) continue;
            for (const val of Object.values(mat)) {
              if (val instanceof THREE.Texture) textures.add(val);
            }
          }
        });
        for (const tex of textures) tex.dispose();
        disposeObjectTree(root);
      },
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
    dracoLoader.dispose();
  }
}
