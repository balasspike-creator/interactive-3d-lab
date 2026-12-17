/**
 * Three.js Interactive 3D Lab scene engine (upgraded).
 * - Crisp rendering: antialias, capped DPR (2 desktop / 1.5 mobile), ACESFilmic (1.15), SRGB, PCFSoftShadowMap
 * - Hard safe camera zoom limits [4.4..13.5] synchronized with OrbitControls & 2-hand zoom
 * - Target-depth drag plane (passes through assembledPosition perpendicular to camera)
 * - Hybrid 3D + screen-projected snap proximity + 200ms aligned hold-to-snap
 * - Semicircle loose-parts tray + EdgesGeometry blueprint silhouettes
 * - Glowing alignment beam, LEGO spring overshoot animation, ring pulse & micro-particles
 * - Step-by-step (Manual LEGO) & Free assembly sub-modes + Hint & Auto-Snap helpers
 * - Full dispose() of textures, geometries, materials, and listeners
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  ASSEMBLY_DEFAULTS,
  computeSemicircleTrayPositions,
  evaluateSnapProximity,
  evaluateSpringOvershoot,
  GuidedAssemblyTracker,
  intersectRayWithTargetPlane,
} from './assembly-logic.ts';
import { CAMERA_ZOOM_LIMITS, computeTwoHandZoomDistance } from './hand-gestures.ts';
import { disposeObjectTree, type BuiltLabModel, type BuiltLabPart } from './models-library.ts';
import { createStageDiscTexture } from './procedural-textures.ts';
import type { AssemblyStatus, AssemblySubMode, HoverPayload, LabMode, PartSpec } from './types.ts';

export interface LabSceneCallbacks {
  onHoverChange: (payload: HoverPayload) => void;
  onSelectChange: (part: PartSpec | null) => void;
  /** Fired whenever the user grabs or selects a part (in Explore OR Assembly mode) */
  onPartGrab: (part: PartSpec) => void;
  onExplodeChange: (factor: number) => void;
  onAssemblyChange: (status: AssemblyStatus) => void;
  onPartSnapped: (part: PartSpec, justCompleted: boolean) => void;
  onOutOfOrderDrop?: (attempted: PartSpec, required: PartSpec) => void;
  onAnimationStatus: (text: string) => void;
  onCameraDistanceChange: (distance: number) => void;
  onContextLost?: (lost: boolean) => void;
}

interface GhostEntry {
  partId: string;
  group: THREE.Group;
  fillMat: THREE.MeshBasicMaterial;
  edgeMat: THREE.LineBasicMaterial;
}

interface SnapPulse {
  ring: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
}

interface ParticleBurst {
  points: THREE.Points;
  velocities: Float32Array;
  material: THREE.PointsMaterial;
  age: number;
  duration: number;
}

interface SpringAnim {
  partId: string;
  age: number;
  duration: number;
}

export class LabSceneController {
  private readonly container: HTMLElement;
  private readonly callbacks: LabSceneCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly envRT: THREE.WebGLRenderTarget;
  private stageDiscTexture: THREE.CanvasTexture | null = null;

  private readonly stageGroup = new THREE.Group();
  private readonly modelAnchor = new THREE.Group();
  private readonly guideLinesGroup = new THREE.Group();
  private readonly ghostGroup = new THREE.Group();
  private readonly pulsesGroup = new THREE.Group();
  private readonly particlesGroup = new THREE.Group();

  // Dynamic alignment beam shown when dragging near target OR when Hint is active
  private readonly alignBeamPositions = new Float32Array(6);
  private readonly alignBeamGeo = new THREE.BufferGeometry();
  private readonly alignBeamMat = new THREE.LineBasicMaterial({
    color: 0x34d399,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  private readonly alignBeam: THREE.Line;
  private hintUntilMs = 0;
  private hintPartId: string | null = null;

  // Floor projection ring under dragged part for crisp 3D depth perception
  private readonly dropHaloGeo = new THREE.RingGeometry(0.32, 0.44, 32);
  private readonly dropHaloMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.48,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly dropHalo: THREE.Mesh;
  private readonly stageFloorY = -2.98;

  private activeModel: BuiltLabModel | null = null;
  private ghostMap = new Map<string, GhostEntry>();
  private guideLinePairs: Array<{ part: BuiltLabPart; line: THREE.Line; positions: Float32Array }> = [];
  private snapPulses: SnapPulse[] = [];
  private particleBursts: ParticleBurst[] = [];
  private springAnims: SpringAnim[] = [];

  private mode: LabMode = 'explore';
  private assemblySubMode: AssemblySubMode = 'free';
  private animationEnabled = true;
  private targetExplode = 0;
  private currentExplode = 0;

  private hoveredPartId: string | null = null;
  private selectedPartId: string | null = null;

  private readonly assemblyTracker = new GuidedAssemblyTracker();
  private lastAssemblyPushMs = 0;
  private lastAnimStatusText = '';
  private lastReportedDistance = -1;

  // Aligned hold-to-snap timer
  private alignedHoldPartId: string | null = null;
  private alignedHoldStartMs = 0;

  // Raycasting / scratch math (separate vectors so projections never alias active positions)
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly tempVec = new THREE.Vector3();
  private readonly tempVec2 = new THREE.Vector3();
  private readonly tempVec3 = new THREE.Vector3();
  private readonly dragLocalPos = new THREE.Vector3();
  private readonly screenProjA = new THREE.Vector3();
  private readonly screenProjB = new THREE.Vector3();
  private readonly tempSphere = new THREE.Sphere();

  private pointerDraggedPartId: string | null = null;
  private pointerDownPos = { x: 0, y: 0 };
  private pointerMoved = false;

  private handDraggedPartId: string | null = null;
  private handRotating = false;
  private lastHandCursor = { x: 0.5, y: 0.5 };
  private targetModelYaw = 0;
  private targetModelPitch = 0;
  private currentModelYaw = 0;
  private currentModelPitch = 0;
  private modelYawVelocity = 0;
  private modelPitchVelocity = 0;
  private rotationSpeedMultiplier = 1.0;

  // Explicit 2-hand zoom baseline
  private twoHandStartDistance: number = CAMERA_ZOOM_LIMITS.defaultDistance;
  private targetCameraDistance: number = CAMERA_ZOOM_LIMITS.defaultDistance;
  private twoHandZoomActive = false;

  private readonly resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private lastFrameTimeMs = performance.now();
  private totalElapsedSec = 0;
  private disposed = false;

  private readonly defaultCameraPos = new THREE.Vector3(0.85, 2.05, 8.35);
  private readonly defaultTarget = new THREE.Vector3(0, 0.05, 0);
  private readonly cameraGoalOffset = new THREE.Vector3(0, 0, 0);

  // Reusable colors
  private readonly colorHoverEmissive = new THREE.Color(0x38bdf8);
  private readonly colorSelectEmissive = new THREE.Color(0x0ea5e9);
  private readonly colorNextStepEmissive = new THREE.Color(0xf59e0b);
  private readonly colorDimTint = new THREE.Color(0x475569);
  private readonly colorGhostIdle = new THREE.Color(0x38bdf8);
  private readonly colorGhostNext = new THREE.Color(0xfbbf24);
  private readonly colorGhostNear = new THREE.Color(0x34d399);
  private readonly colorSnapPulse = new THREE.Color(0x34d399);

  constructor(container: HTMLElement, callbacks: LabSceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x0b1220, 0.028);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 80);
    this.camera.position.copy(this.defaultCameraPos);

    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.innerWidth < 768;
    const maxDpr = isMobile ? 1.5 : 2;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    // RoomEnvironment IBL
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();
    const roomEnv = new RoomEnvironment();
    this.envRT = this.pmremGenerator.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.8;
    roomEnv.dispose();

    this.setupLights();
    this.setupStage();

    // Dynamic alignment beam
    this.alignBeamGeo.setAttribute('position', new THREE.BufferAttribute(this.alignBeamPositions, 3));
    this.alignBeam = new THREE.Line(this.alignBeamGeo, this.alignBeamMat);
    this.alignBeam.frustumCulled = false;
    this.alignBeam.visible = false;

    this.dropHalo = new THREE.Mesh(this.dropHaloGeo, this.dropHaloMat);
    this.dropHalo.rotation.x = -Math.PI / 2;
    this.dropHalo.position.y = this.stageFloorY + 0.025;
    this.dropHalo.visible = false;

    this.modelAnchor.add(this.guideLinesGroup);
    this.modelAnchor.add(this.ghostGroup);
    this.modelAnchor.add(this.alignBeam);
    this.modelAnchor.add(this.pulsesGroup);
    this.modelAnchor.add(this.particlesGroup);
    this.scene.add(this.dropHalo);
    this.scene.add(this.stageGroup);
    this.scene.add(this.modelAnchor);

    // OrbitControls with hard safe zoom bounds & disabled pan
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = CAMERA_ZOOM_LIMITS.minDistance;
    this.controls.maxDistance = CAMERA_ZOOM_LIMITS.maxDistance;
    this.controls.minPolarAngle = 0.14;
    this.controls.maxPolarAngle = Math.PI * 0.88;
    this.controls.target.copy(this.defaultTarget);
    this.controls.update();

    this.targetCameraDistance = this.getCameraDistance();
    this.controls.addEventListener('change', () => {
      if (!this.twoHandZoomActive) {
        this.targetCameraDistance = this.getCameraDistance();
      }
      this.emitCameraDistance();
    });

    this.bindPointerEvents();
    this.bindWebGLContextEvents();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.emitCameraDistance();
    this.startLoop();
  }

  public get isHoldingPart(): boolean {
    return this.handDraggedPartId !== null || this.pointerDraggedPartId !== null;
  }

  public getCameraDistance(): number {
    return this.camera.position.distanceTo(this.controls.target);
  }

  private emitCameraDistance(): void {
    const d = this.getCameraDistance();
    if (Math.abs(d - this.lastReportedDistance) > 0.03) {
      this.lastReportedDistance = d;
      this.callbacks.onCameraDistanceChange(d);
    }
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.72);
    this.scene.add(hemi);

    // Warm primary key light with soft shadows
    const key = new THREE.DirectionalLight(0xfff4e0, 2.25);
    key.position.set(5.8, 8.8, 6.2);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 26;
    const s = 5.4;
    key.shadow.camera.left = -s;
    key.shadow.camera.right = s;
    key.shadow.camera.top = s;
    key.shadow.camera.bottom = -s;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.025;
    this.scene.add(key);

    // Crisp cool-blue rim light
    const rim = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rim.position.set(-5.8, 4.2, -5.8);
    this.scene.add(rim);

    // Soft warm fill light
    const fill = new THREE.DirectionalLight(0xfde68a, 0.52);
    fill.position.set(-4.2, -1.2, 4.8);
    this.scene.add(fill);
  }

  private setupStage(): void {
    const floorY = this.stageFloorY;

    const grid = new THREE.GridHelper(22, 44, 0x334155, 0x1e293b);
    grid.position.y = floorY;
    if (grid.material instanceof THREE.Material) {
      grid.material.transparent = true;
      grid.material.opacity = 0.36;
    }
    this.stageGroup.add(grid);

    this.stageDiscTexture = createStageDiscTexture();
    const discMat = new THREE.MeshStandardMaterial({
      color: this.stageDiscTexture ? 0xffffff : 0x0f172a,
      map: this.stageDiscTexture,
      metalness: 0.32,
      roughness: 0.68,
      transparent: true,
      opacity: 0.88,
    });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(3.8, 72), discMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = floorY + 0.01;
    disc.receiveShadow = true;
    this.stageGroup.add(disc);

    const ringOuter = new THREE.Mesh(
      new THREE.RingGeometry(3.76, 3.82, 80),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.38,
        side: THREE.DoubleSide,
      }),
    );
    ringOuter.rotation.x = -Math.PI / 2;
    ringOuter.position.y = floorY + 0.018;
    this.stageGroup.add(ringOuter);
  }

  /* --------------------------------------------------------------------------
   * Model loading & mode management
   * ------------------------------------------------------------------------ */

  public loadModel(model: BuiltLabModel): void {
    this.clearCurrentModel();
    this.activeModel = model;
    this.modelAnchor.add(model.root);

    this.targetExplode = 0;
    this.currentExplode = 0;
    this.hoveredPartId = null;
    this.selectedPartId = null;
    this.handDraggedPartId = null;
    this.pointerDraggedPartId = null;
    this.handRotating = false;
    this.alignedHoldPartId = null;
    this.hintUntilMs = 0;
    this.hintPartId = null;
    this.alignBeam.visible = false;
    this.dropHalo.visible = false;

    this.targetModelYaw = 0;
    this.targetModelPitch = 0;
    this.currentModelYaw = 0;
    this.currentModelPitch = 0;
    this.modelYawVelocity = 0;
    this.modelPitchVelocity = 0;
    this.modelAnchor.rotation.set(0, 0, 0);
    if (this.mode === 'assembly') {
      this.modelAnchor.updateMatrixWorld(true);
    }

    this.buildGuideLines(model);
    this.callbacks.onSelectChange(null);
    this.callbacks.onHoverChange({ part: null, screenX: 0, screenY: 0 });
    this.callbacks.onExplodeChange(0);

    if (this.mode === 'assembly') {
      this.enterAssemblyMode();
    } else {
      this.callbacks.onAssemblyChange(this.assemblyTracker.getStatus(performance.now()));
    }

    this.applyPartPositions(0);
    this.updateMaterialHighlights();
    this.updateAnimationStatus();
  }

  private clearCurrentModel(): void {
    if (this.activeModel) {
      this.modelAnchor.remove(this.activeModel.root);
      this.activeModel.dispose();
      this.activeModel = null;
    }

    disposeObjectTree(this.guideLinesGroup);
    this.guideLinesGroup.clear();
    this.guideLinePairs = [];

    disposeObjectTree(this.ghostGroup);
    this.ghostGroup.clear();
    this.ghostMap.clear();

    disposeObjectTree(this.pulsesGroup);
    this.pulsesGroup.clear();
    this.snapPulses = [];

    disposeObjectTree(this.particlesGroup);
    this.particlesGroup.clear();
    this.particleBursts = [];

    this.springAnims = [];
  }

  private buildGuideLines(model: BuiltLabModel): void {
    for (const part of model.parts) {
      const positions = new Float32Array(6);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.guideLinesGroup.add(line);
      this.guideLinePairs.push({ part, line, positions });
    }
    this.guideLinesGroup.visible = false;
  }

  /**
   * Builds crisp technical blueprint silhouettes using translucent fill + `EdgesGeometry`.
   */
  private buildGhostTargets(model: BuiltLabModel): void {
    disposeObjectTree(this.ghostGroup);
    this.ghostGroup.clear();
    this.ghostMap.clear();

    for (const part of model.parts) {
      const ghostWrapper = new THREE.Group();
      ghostWrapper.position.set(
        part.spec.assembledPosition.x,
        part.spec.assembledPosition.y,
        part.spec.assembledPosition.z,
      );

      const fillMat = new THREE.MeshBasicMaterial({
        color: this.colorGhostIdle.clone(),
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const edgeMat = new THREE.LineBasicMaterial({
        color: this.colorGhostIdle.clone(),
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
      });

      part.object.updateMatrixWorld(true);
      const partInv = part.object.matrixWorld.clone().invert();
      part.object.traverse((child) => {
        if (!(child instanceof THREE.Mesh) || !child.geometry) return;
        const rel = new THREE.Matrix4().multiplyMatrices(partInv, child.matrixWorld);

        // Translucent fill silhouette
        const fillClone = new THREE.Mesh(child.geometry.clone(), fillMat);
        fillClone.applyMatrix4(rel);
        ghostWrapper.add(fillClone);

        // Sharp blueprint edges (`EdgesGeometry`)
        const edgesGeo = new THREE.EdgesGeometry(child.geometry, 24);
        const edgeLines = new THREE.LineSegments(edgesGeo, edgeMat);
        edgeLines.applyMatrix4(rel);
        ghostWrapper.add(edgeLines);
      });

      this.ghostGroup.add(ghostWrapper);
      this.ghostMap.set(part.spec.id, {
        partId: part.spec.id,
        group: ghostWrapper,
        fillMat,
        edgeMat,
      });
    }
    this.ghostGroup.visible = true;
  }

  public setMode(mode: LabMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.selectedPartId = null;
    this.handDraggedPartId = null;
    this.pointerDraggedPartId = null;
    this.alignedHoldPartId = null;
    this.hintUntilMs = 0;
    this.hintPartId = null;
    this.alignBeam.visible = false;
    this.dropHalo.visible = false;
    this.controls.enabled = true;
    this.callbacks.onSelectChange(null);

    if (mode === 'assembly') {
      this.enterAssemblyMode();
    } else {
      this.exitAssemblyMode();
    }
    this.updateMaterialHighlights();
    this.updateAnimationStatus();
  }

  public setAssemblySubMode(subMode: AssemblySubMode): void {
    this.assemblySubMode = subMode;
    if (this.mode === 'assembly') {
      this.assemblyTracker.setSubMode(subMode);
      this.callbacks.onAssemblyChange(this.assemblyTracker.getStatus(performance.now()));
      this.updateGhostStates();
      this.updateMaterialHighlights();
    }
  }

  public restartAssembly(): void {
    if (!this.activeModel) return;
    this.mode = 'assembly';
    this.enterAssemblyMode();
    this.updateMaterialHighlights();
  }

  private enterAssemblyMode(): void {
    if (!this.activeModel) return;
    this.activeModel.resetAnimation?.();
    this.targetExplode = 0;
    this.currentExplode = 0;
    this.hintUntilMs = 0;
    this.alignBeam.visible = false;
    this.alignedHoldPartId = null;

    // Reset rotation so semicircle tray faces camera clearly
    this.targetModelYaw = 0;
    this.targetModelPitch = 0;
    this.currentModelYaw = 0;
    this.currentModelPitch = 0;
    this.modelYawVelocity = 0;
    this.modelPitchVelocity = 0;
    this.modelAnchor.rotation.set(0, 0, 0);
    this.modelAnchor.updateMatrixWorld(true);

    // Ensure comfortable wide distance so BOTH blueprint and loose semicircle tray fit cleanly
    this.setCameraDistanceImmediate(Math.max(this.getCameraDistance(), 10.2));

    // Build blueprint silhouettes FIRST while parts sit at assembledPosition
    for (const part of this.activeModel.parts) {
      part.object.position.set(
        part.spec.assembledPosition.x,
        part.spec.assembledPosition.y,
        part.spec.assembledPosition.z,
      );
      part.object.scale.setScalar(1);
    }
    this.buildGhostTargets(this.activeModel);

    // Arrange loose parts in a crisp, non-overlapping semicircle tray
    const trayPositions = computeSemicircleTrayPositions(this.activeModel.parts.length);
    this.activeModel.parts.forEach((part, idx) => {
      const slot = trayPositions[idx] ?? {
        x: part.spec.assembledPosition.x + part.spec.explodedOffset.x,
        y: part.spec.assembledPosition.y + part.spec.explodedOffset.y,
        z: part.spec.assembledPosition.z + part.spec.explodedOffset.z,
      };
      part.object.position.set(slot.x, slot.y, slot.z);
    });

    this.guideLinesGroup.visible = false;
    this.assemblyTracker.start(
      this.activeModel.parts.map((p) => p.spec),
      performance.now(),
      this.assemblySubMode,
    );
    this.callbacks.onAssemblyChange(this.assemblyTracker.getStatus(performance.now()));
    this.updateGhostStates();
  }

  private exitAssemblyMode(): void {
    this.assemblyTracker.stop();
    disposeObjectTree(this.ghostGroup);
    this.ghostGroup.clear();
    this.ghostMap.clear();
    this.ghostGroup.visible = false;
    this.alignBeam.visible = false;
    this.hintUntilMs = 0;
    this.targetExplode = 0;
    this.callbacks.onExplodeChange(0);
    if (this.activeModel) {
      for (const p of this.activeModel.parts) p.object.scale.setScalar(1);
    }
    this.callbacks.onAssemblyChange(this.assemblyTracker.getStatus(performance.now()));
  }

  /** Shows a glowing alignment beam from the current unsnapped piece to its target slot. */
  public showAssemblyHint(): PartSpec | null {
    if (this.mode !== 'assembly' || !this.activeModel) return null;
    const next = this.assemblyTracker.getNextPart();
    if (!next) return null;
    const part = this.activeModel.parts.find((p) => p.spec.id === next.id);
    if (!part) return null;
    this.hintPartId = part.spec.id;
    this.hintUntilMs = performance.now() + 3600;
    this.updateAlignBeam(part.object.position, part.spec.assembledPosition, 0xfbbf24);
    this.callbacks.onPartGrab(part.spec);
    return part.spec;
  }

  /** Helper button: snaps the current logical next piece cleanly into place with full LEGO juice. */
  public snapCurrentStepPiece(): PartSpec | null {
    if (this.mode !== 'assembly' || !this.activeModel) return null;
    const result = this.assemblyTracker.forceSnapCurrent(performance.now());
    if (!result.snappedId) return null;
    const part = this.activeModel.parts.find((p) => p.spec.id === result.snappedId);
    if (!part) return null;
    this.finishSnapVisuals(part, result.justCompleted);
    return part.spec;
  }

  public setExplodeFactor(factor: number): void {
    if (this.mode !== 'explore') return;
    const clamped = Math.max(0, Math.min(1, factor));
    this.targetExplode = clamped;
    this.callbacks.onExplodeChange(clamped);
  }

  public getExplodeFactor(): number {
    return this.targetExplode;
  }

  public setAnimationEnabled(enabled: boolean): void {
    this.animationEnabled = enabled;
    if (!enabled) {
      this.activeModel?.resetAnimation?.();
    }
    this.updateAnimationStatus();
  }

  public setPanelOffset(panelOpen: boolean): void {
    const isDesktop = this.container.clientWidth >= 900;
    this.cameraGoalOffset.set(panelOpen && isDesktop ? 0.72 : 0, 0, 0);
  }

  public selectPartById(partId: string | null): void {
    if (!this.activeModel) return;
    if (partId === null) {
      this.selectedPartId = null;
      this.callbacks.onSelectChange(null);
      this.updateMaterialHighlights();
      return;
    }
    const found = this.activeModel.parts.find((p) => p.spec.id === partId);
    if (!found) return;
    this.selectedPartId = found.spec.id;
    this.callbacks.onSelectChange(found.spec);
    this.callbacks.onPartGrab(found.spec);
    this.updateMaterialHighlights();
  }

  /* --------------------------------------------------------------------------
   * Explicit, reversible Camera Zoom controls (2-hand pinch + buttons + wheel)
   * ------------------------------------------------------------------------ */

  public beginTwoHandZoom(): void {
    this.twoHandZoomActive = true;
    this.twoHandStartDistance = this.getCameraDistance();
    this.targetCameraDistance = this.twoHandStartDistance;
    this.handRotating = false;
    this.handDraggedPartId = null;
    this.controls.enabled = false;
  }

  public updateTwoHandZoom(baselineSpan: number, currentSpan: number): void {
    if (!this.twoHandZoomActive) return;
    this.targetCameraDistance = computeTwoHandZoomDistance(
      this.twoHandStartDistance,
      baselineSpan,
      currentSpan,
      CAMERA_ZOOM_LIMITS.minDistance,
      CAMERA_ZOOM_LIMITS.maxDistance,
    );
  }

  public endTwoHandZoom(): void {
    if (!this.twoHandZoomActive) return;
    this.twoHandZoomActive = false;
    this.controls.enabled = true;
    this.setCameraDistanceImmediate(this.targetCameraDistance);
  }

  public setRotationSpeed(multiplier: number): void {
    if (Number.isFinite(multiplier)) {
      this.rotationSpeedMultiplier = Math.max(0.4, Math.min(2.0, multiplier));
    }
  }

  public zoomByStep(deltaDistance: number): void {
    const base = this.twoHandZoomActive ? this.targetCameraDistance : this.getCameraDistance();
    this.setCameraDistanceImmediate(base + deltaDistance);
  }

  private setCameraDistanceImmediate(distance: number): void {
    const clamped = Math.max(
      CAMERA_ZOOM_LIMITS.minDistance,
      Math.min(CAMERA_ZOOM_LIMITS.maxDistance, distance),
    );
    this.targetCameraDistance = clamped;
    const dir = this.tempVec.subVectors(this.camera.position, this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    dir.normalize().multiplyScalar(clamped);
    this.camera.position.copy(this.controls.target).add(dir);
    this.controls.update();
    this.emitCameraDistance();
  }

  public resetView(): void {
    this.targetModelYaw = 0;
    this.targetModelPitch = 0;
    this.modelYawVelocity = 0;
    this.modelPitchVelocity = 0;
    this.camera.position.copy(this.defaultCameraPos);
    this.controls.target.copy(this.defaultTarget).add(this.cameraGoalOffset);
    const desiredDist = this.mode === 'assembly' ? 10.2 : this.defaultCameraPos.distanceTo(this.defaultTarget);
    this.setCameraDistanceImmediate(desiredDist);
  }

  /* --------------------------------------------------------------------------
   * Hand gesture interaction bridge
   * ------------------------------------------------------------------------ */

  public updateHandHover(selectionPoint: { x: number; y: number }): PartSpec | null {
    const hit = this.pickPartAtNormalized(selectionPoint.x, selectionPoint.y);
    this.setHover(hit, selectionPoint.x, selectionPoint.y);
    return hit ? hit.spec : null;
  }

  public clearHandHover(): void {
    if (this.handDraggedPartId || this.handRotating) {
      this.handDraggedPartId = null;
      this.handRotating = false;
      this.alignedHoldPartId = null;
      this.alignBeam.visible = false;
    }
    if (this.hoveredPartId !== null) {
      this.hoveredPartId = null;
      this.updateMaterialHighlights();
      this.callbacks.onHoverChange({ part: null, screenX: 0, screenY: 0 });
    }
  }

  public handleHandInteraction(params: {
    cursorPoint: { x: number; y: number };
    selectionPoint: { x: number; y: number };
    isPinching: boolean;
    pinchJustStarted: boolean;
    pinchJustEnded: boolean;
  }): { action: 'none' | 'select' | 'deselect' | 'grab' | 'rotate' | 'release' } {
    const { cursorPoint, selectionPoint, isPinching, pinchJustStarted, pinchJustEnded } = params;

    if (this.twoHandZoomActive) return { action: 'none' };

    if (pinchJustStarted) {
      // Anchor lock prevents jump when transitioning into pinch
      this.modelYawVelocity = 0;
      this.modelPitchVelocity = 0;
      this.lastHandCursor = { ...cursorPoint };
      const hit = this.pickPartAtNormalized(selectionPoint.x, selectionPoint.y);

      if (this.mode === 'assembly') {
        if (hit && !this.assemblyTracker.isSnapped(hit.spec.id)) {
          this.handDraggedPartId = hit.spec.id;
          this.handRotating = false;
          this.alignedHoldPartId = null;
          this.callbacks.onPartGrab(hit.spec);
          this.updateMaterialHighlights();
          return { action: 'grab' };
        }
        // In assembly mode, only rotate if pinch is far from any unsnapped part
        const nearby = this.findClosestUnsnappedPartByScreenPx(selectionPoint.x, selectionPoint.y, 130);
        if (nearby) {
          this.handDraggedPartId = nearby.spec.id;
          this.handRotating = false;
          this.alignedHoldPartId = null;
          this.callbacks.onPartGrab(nearby.spec);
          this.updateMaterialHighlights();
          return { action: 'grab' };
        }
        this.handRotating = true;
        return { action: 'rotate' };
      }

      // Explore mode
      if (hit) {
        if (this.selectedPartId === hit.spec.id) {
          this.selectedPartId = null;
          this.callbacks.onSelectChange(null);
          this.updateMaterialHighlights();
          return { action: 'deselect' };
        }
        this.selectedPartId = hit.spec.id;
        this.callbacks.onSelectChange(hit.spec);
        this.callbacks.onPartGrab(hit.spec);
        this.updateMaterialHighlights();
        return { action: 'select' };
      }

      // Pinch in empty space -> smooth model rotation (never changes zoom!)
      this.handRotating = true;
      return { action: 'rotate' };
    }

    if (isPinching) {
      if (this.handDraggedPartId && this.mode === 'assembly') {
        // Strictly block rotation while holding a part
        this.moveDraggedPartOnTargetPlane(this.handDraggedPartId, cursorPoint.x, cursorPoint.y);
      } else if (this.handRotating) {
        const rawDx = cursorPoint.x - this.lastHandCursor.x;
        const rawDy = cursorPoint.y - this.lastHandCursor.y;
        const deadzone = 0.0022;
        const dx = Math.abs(rawDx) < deadzone ? 0 : Math.max(-0.08, Math.min(0.08, rawDx));
        const dy = Math.abs(rawDy) < deadzone ? 0 : Math.max(-0.08, Math.min(0.08, rawDy));
        const dYaw = dx * 4.2 * this.rotationSpeedMultiplier;
        const dPitch = dy * 2.6 * this.rotationSpeedMultiplier;
        this.targetModelYaw += dYaw;
        this.targetModelPitch = Math.max(-0.92, Math.min(0.92, this.targetModelPitch + dPitch));
        // Track gentle turntable momentum so releasing feels silky-smooth
        this.modelYawVelocity = this.modelYawVelocity * 0.55 + dYaw * 10.0 * 0.45;
        this.modelPitchVelocity = this.modelPitchVelocity * 0.55 + dPitch * 8.0 * 0.45;
        this.lastHandCursor = { ...cursorPoint };
      }
    }

    if (pinchJustEnded) {
      if (this.handDraggedPartId) {
        const pid = this.handDraggedPartId;
        this.handDraggedPartId = null;
        this.alignedHoldPartId = null;
        this.evaluateAndMaybeSnap(pid);
        this.alignBeam.visible = false;
        return { action: 'release' };
      }
      if (this.handRotating) {
        this.handRotating = false;
        return { action: 'release' };
      }
    }

    return { action: 'none' };
  }

  /* --------------------------------------------------------------------------
   * Mouse / Touch pointer interactions
   * ------------------------------------------------------------------------ */

  private bindPointerEvents(): void {
    const el = this.renderer.domElement;

    const toNorm = (ev: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      return {
        x: (ev.clientX - rect.left) / Math.max(1, rect.width),
        y: (ev.clientY - rect.top) / Math.max(1, rect.height),
      };
    };

    const onDown = (ev: PointerEvent) => {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
      this.pointerMoved = false;

      if (this.mode === 'assembly') {
        const p = toNorm(ev);
        const hit =
          this.pickPartAtNormalized(p.x, p.y) ??
          this.findClosestUnsnappedPartByScreenPx(p.x, p.y, 88);
        if (hit && !this.assemblyTracker.isSnapped(hit.spec.id)) {
          // Stop OrbitControls from capturing this pointerdown and rotating the camera!
          ev.stopImmediatePropagation();
          ev.preventDefault();
          this.pointerDraggedPartId = hit.spec.id;
          this.alignedHoldPartId = null;
          this.controls.enabled = false;
          el.setPointerCapture?.(ev.pointerId);
          el.style.cursor = 'grabbing';
          this.callbacks.onPartGrab(hit.spec);
          this.updateMaterialHighlights();
        }
      }
    };

    const onMove = (ev: PointerEvent) => {
      const p = toNorm(ev);
      if (Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y) > 5) {
        this.pointerMoved = true;
      }

      if (this.pointerDraggedPartId && this.mode === 'assembly') {
        this.moveDraggedPartOnTargetPlane(this.pointerDraggedPartId, p.x, p.y);
        el.style.cursor = 'grabbing';
        return;
      }

      const hit = this.pickPartAtNormalized(p.x, p.y);
      this.setHover(hit, p.x, p.y);
      const grabbable = hit && this.mode === 'assembly' && !this.assemblyTracker.isSnapped(hit.spec.id);
      el.style.cursor = grabbable ? 'grab' : hit ? 'pointer' : 'default';
    };

    const onUp = (ev: PointerEvent) => {
      if (this.pointerDraggedPartId) {
        const pid = this.pointerDraggedPartId;
        this.pointerDraggedPartId = null;
        this.alignedHoldPartId = null;
        this.controls.enabled = true;
        el.releasePointerCapture?.(ev.pointerId);
        el.style.cursor = 'default';
        this.evaluateAndMaybeSnap(pid);
        this.alignBeam.visible = false;
        return;
      }

      if (!this.pointerMoved && this.mode === 'explore') {
        const p = toNorm(ev);
        const hit = this.pickPartAtNormalized(p.x, p.y);
        if (hit) {
          this.selectedPartId = this.selectedPartId === hit.spec.id ? null : hit.spec.id;
          const selected = this.selectedPartId ? hit.spec : null;
          this.callbacks.onSelectChange(selected);
          if (selected) this.callbacks.onPartGrab(selected);
        } else if (this.selectedPartId !== null) {
          this.selectedPartId = null;
          this.callbacks.onSelectChange(null);
        }
        this.updateMaterialHighlights();
      }
    };

    const onLeave = () => {
      if (this.hoveredPartId !== null) {
        this.hoveredPartId = null;
        this.updateMaterialHighlights();
        this.callbacks.onHoverChange({ part: null, screenX: 0, screenY: 0 });
      }
    };

    // Capture phase ensures our part grab intercepts pointerdown BEFORE OrbitControls!
    el.addEventListener('pointerdown', onDown, { capture: true });
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onLeave);

    this.cleanupPointers = () => {
      el.removeEventListener('pointerdown', onDown, { capture: true });
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('pointerleave', onLeave);
    };
  }

  private cleanupPointers: () => void = () => { };
  private cleanupContext: () => void = () => { };

  private bindWebGLContextEvents(): void {
    const el = this.renderer.domElement;
    const onLost = (ev: Event) => {
      ev.preventDefault();
      this.callbacks.onContextLost?.(true);
    };
    const onRestored = () => {
      this.callbacks.onContextLost?.(false);
      this.renderer.render(this.scene, this.camera);
    };
    el.addEventListener('webglcontextlost', onLost, false);
    el.addEventListener('webglcontextrestored', onRestored, false);
    this.cleanupContext = () => {
      el.removeEventListener('webglcontextlost', onLost, false);
      el.removeEventListener('webglcontextrestored', onRestored, false);
    };
  }

  /* --------------------------------------------------------------------------
   * Target-depth drag plane, hybrid snap & magnetic feedback
   * ------------------------------------------------------------------------ */

  private setRayFromNormalized(nx: number, ny: number): void {
    this.ndc.set(nx * 2 - 1, -(ny * 2 - 1));
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  private pickPartAtNormalized(nx: number, ny: number): BuiltLabPart | null {
    if (!this.activeModel) return null;
    this.setRayFromNormalized(nx, ny);

    // 1. Exact mesh raycast (in assembly mode allow grabbing ANY unsnapped piece!)
    const meshHits = this.raycaster.intersectObjects(this.activeModel.root.children, true);
    for (const hit of meshHits) {
      const partId = hit.object.userData.partId as string | undefined;
      if (!partId) continue;
      if (this.mode === 'assembly' && this.assemblyTracker.isSnapped(partId)) continue;
      const found = this.activeModel.parts.find((p) => p.spec.id === partId);
      if (found) return found;
    }

    // 2. Generous magnetic bounding sphere fallback
    let bestPart: BuiltLabPart | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    const camPos = this.camera.position;

    for (const part of this.activeModel.parts) {
      if (this.mode === 'assembly' && this.assemblyTracker.isSnapped(part.spec.id)) continue;

      const offset = part.spec.boundingCenterOffset;
      this.tempVec.set(offset?.x ?? 0, offset?.y ?? 0, offset?.z ?? 0);
      part.object.localToWorld(this.tempVec);

      const radius = part.spec.boundingRadius * (this.mode === 'assembly' ? 1.32 : 0.94);
      this.tempSphere.set(this.tempVec, radius);
      if (!this.raycaster.ray.intersectsSphere(this.tempSphere)) continue;

      const rayDist = this.raycaster.ray.distanceToPoint(this.tempVec);
      const camDist = this.tempVec.distanceTo(camPos);
      const score = rayDist * 2.1 + camDist * 0.12;
      if (score < bestScore) {
        bestScore = score;
        bestPart = part;
      }
    }
    if (bestPart) return bestPart;

    // 3. Forgiving 2D screen-space fallback in Assembly mode so grabbing thin/small pieces never misses
    if (this.mode === 'assembly') {
      return this.findClosestUnsnappedPartByScreenPx(nx, ny, 76);
    }
    return null;
  }

  private findClosestUnsnappedPartByScreenPx(
    nx: number,
    ny: number,
    maxDistPx: number,
  ): BuiltLabPart | null {
    if (!this.activeModel) return null;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const cx = nx * w;
    const cy = ny * h;

    let best: BuiltLabPart | null = null;
    let bestDist = maxDistPx;

    for (const part of this.activeModel.parts) {
      if (this.assemblyTracker.isSnapped(part.spec.id)) continue;
      const offset = part.spec.boundingCenterOffset;
      this.screenProjA.set(offset?.x ?? 0, offset?.y ?? 0, offset?.z ?? 0);
      part.object.localToWorld(this.screenProjA).project(this.camera);
      if (this.screenProjA.z > 1) continue;
      const px = (this.screenProjA.x * 0.5 + 0.5) * w;
      const py = (-this.screenProjA.y * 0.5 + 0.5) * h;
      const d = Math.hypot(px - cx, py - cy);
      if (d < bestDist) {
        bestDist = d;
        best = part;
      }
    }
    return best;
  }

  private setHover(part: BuiltLabPart | null, nx: number, ny: number): void {
    const newId = part ? part.spec.id : null;
    const screenX = nx * this.container.clientWidth;
    const screenY = ny * this.container.clientHeight;

    if (newId !== this.hoveredPartId) {
      this.hoveredPartId = newId;
      this.updateMaterialHighlights();
    }
    this.callbacks.onHoverChange({
      part: part ? part.spec : null,
      screenX,
      screenY,
    });
  }

  private computeScreenDistPx(
    localA: { x: number; y: number; z: number },
    localB: { x: number; y: number; z: number },
  ): number {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.screenProjA.set(localA.x, localA.y, localA.z);
    this.modelAnchor.localToWorld(this.screenProjA).project(this.camera);

    this.screenProjB.set(localB.x, localB.y, localB.z);
    this.modelAnchor.localToWorld(this.screenProjB).project(this.camera);

    const ax = (this.screenProjA.x * 0.5 + 0.5) * w;
    const ay = (-this.screenProjA.y * 0.5 + 0.5) * h;
    const bx = (this.screenProjB.x * 0.5 + 0.5) * w;
    const by = (-this.screenProjB.y * 0.5 + 0.5) * h;
    return Math.hypot(ax - bx, ay - by);
  }

  /**
   * Projects the cursor ray onto the 3D plane perpendicular to the camera
   * passing directly through the part's target `assembledPosition`.
   * Moves the piece freely and snaps automatically as soon as it reaches the target zone!
   */
  private moveDraggedPartOnTargetPlane(partId: string, nx: number, ny: number): void {
    if (!this.activeModel) return;
    const part = this.activeModel.parts.find((p) => p.spec.id === partId);
    if (!part || this.assemblyTracker.isSnapped(partId)) return;

    this.setRayFromNormalized(nx, ny);

    const targetWorld = this.tempVec.set(
      part.spec.assembledPosition.x,
      part.spec.assembledPosition.y,
      part.spec.assembledPosition.z,
    );
    this.modelAnchor.localToWorld(targetWorld);

    const camNormal = this.tempVec2;
    this.camera.getWorldDirection(camNormal).negate();

    const hitWorld = intersectRayWithTargetPlane(
      this.raycaster.ray.origin,
      this.raycaster.ray.direction,
      targetWorld,
      camNormal,
    );
    if (!hitWorld) return;

    this.tempVec3.set(hitWorld.x, hitWorld.y, hitWorld.z);
    this.modelAnchor.worldToLocal(this.tempVec3);
    // Copy into dedicated dragLocalPos so computeScreenDistPx never aliases/overwrites it!
    this.dragLocalPos.copy(this.tempVec3);
    this.dragLocalPos.x = Math.max(-5.2, Math.min(5.2, this.dragLocalPos.x));
    this.dragLocalPos.y = Math.max(-2.9, Math.min(3.1, this.dragLocalPos.y));
    this.dragLocalPos.z = Math.max(-4.2, Math.min(4.2, this.dragLocalPos.z));

    const screenDist = this.computeScreenDistPx(this.dragLocalPos, part.spec.assembledPosition);
    const evalRes = evaluateSnapProximity(
      this.dragLocalPos,
      part.spec.assembledPosition,
      part.spec.boundingRadius,
      screenDist,
    );

    // Tactile magnetic pull toward blueprint target
    if (evalRes.magneticStrength > 0) {
      const pull = evalRes.magneticStrength * 0.56;
      this.dragLocalPos.x += (part.spec.assembledPosition.x - this.dragLocalPos.x) * pull;
      this.dragLocalPos.y += (part.spec.assembledPosition.y - this.dragLocalPos.y) * pull;
      this.dragLocalPos.z += (part.spec.assembledPosition.z - this.dragLocalPos.z) * pull;
      this.updateAlignBeam(this.dragLocalPos, part.spec.assembledPosition, 0x34d399);
    } else if (performance.now() > this.hintUntilMs) {
      this.alignBeam.visible = false;
    }

    part.object.position.copy(this.dragLocalPos);

    // Update floor projection halo under dragged part for crisp 3D depth feedback
    this.tempVec.copy(this.dragLocalPos);
    this.modelAnchor.localToWorld(this.tempVec);
    this.dropHalo.position.set(this.tempVec.x, this.stageFloorY + 0.025, this.tempVec.z);
    this.dropHaloMat.color.setHex(evalRes.magneticStrength > 0.25 ? 0x34d399 : 0x38bdf8);
    this.dropHalo.visible = true;

    // Paint silhouette bright emerald green inside magnetic zone
    const ghost = this.ghostMap.get(partId);
    if (ghost) {
      ghost.fillMat.opacity = 0.1 + evalRes.magneticStrength * 0.36;
      ghost.edgeMat.opacity = 0.44 + evalRes.magneticStrength * 0.56;
      const baseColor = this.assemblySubMode === 'step-by-step' ? this.colorGhostNext : this.colorGhostIdle;
      ghost.fillMat.color.lerpColors(baseColor, this.colorGhostNear, evalRes.magneticStrength);
      ghost.edgeMat.color.lerpColors(baseColor, this.colorGhostNear, evalRes.magneticStrength);
    }

    // Immediate automatic magnetic snap the moment an eligible piece reaches its target spot!
    const nowMs = performance.now();
    if (evalRes.withinSnapZone && this.assemblyTracker.canInteractWithPart(partId)) {
      const readyToSnap =
        ASSEMBLY_DEFAULTS.holdToSnapMs <= 0 ||
        (this.alignedHoldPartId === partId &&
          nowMs - this.alignedHoldStartMs >= ASSEMBLY_DEFAULTS.holdToSnapMs);

      if (readyToSnap) {
        this.alignedHoldPartId = null;
        this.evaluateAndMaybeSnap(partId);
        if (this.pointerDraggedPartId === partId) {
          this.pointerDraggedPartId = null;
          this.controls.enabled = true;
          this.renderer.domElement.style.cursor = 'default';
        }
        if (this.handDraggedPartId === partId) {
          this.handDraggedPartId = null;
        }
        this.alignBeam.visible = false;
      } else if (this.alignedHoldPartId !== partId) {
        this.alignedHoldPartId = partId;
        this.alignedHoldStartMs = nowMs;
      }
    } else {
      this.alignedHoldPartId = null;
    }
  }

  private updateAlignBeam(
    from: { x: number; y: number; z: number },
    to: { x: number; y: number; z: number },
    colorHex: number,
  ): void {
    this.alignBeamPositions[0] = from.x;
    this.alignBeamPositions[1] = from.y;
    this.alignBeamPositions[2] = from.z;
    this.alignBeamPositions[3] = to.x;
    this.alignBeamPositions[4] = to.y;
    this.alignBeamPositions[5] = to.z;
    (this.alignBeamGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.alignBeamMat.color.setHex(colorHex);
    this.alignBeam.visible = true;
  }

  private evaluateAndMaybeSnap(partId: string): void {
    if (!this.activeModel) return;
    const part = this.activeModel.parts.find((p) => p.spec.id === partId);
    if (!part) return;

    const screenDist = this.computeScreenDistPx(part.object.position, part.spec.assembledPosition);
    const result = this.assemblyTracker.trySnap(
      partId,
      part.object.position,
      part.spec.assembledPosition,
      part.spec.boundingRadius,
      performance.now(),
      screenDist,
    );

    if (result.snappedNow) {
      this.finishSnapVisuals(part, result.justCompleted);
    } else {
      this.dropHalo.visible = false;
      if (
        this.assemblySubMode === 'step-by-step' &&
        result.evaluation.withinSnapZone &&
        this.callbacks.onOutOfOrderDrop
      ) {
        const next = this.assemblyTracker.getNextPart();
        const req = next ? this.activeModel.parts.find((p) => p.spec.id === next.id) : null;
        if (req && req.spec.id !== part.spec.id) {
          this.callbacks.onOutOfOrderDrop(part.spec, req.spec);
        }
      }
      this.updateGhostStates();
    }
  }

  private finishSnapVisuals(part: BuiltLabPart, justCompleted: boolean): void {
    part.object.position.set(
      part.spec.assembledPosition.x,
      part.spec.assembledPosition.y,
      part.spec.assembledPosition.z,
    );
    this.springAnims.push({ partId: part.spec.id, age: 0, duration: 0.36 });
    this.spawnSnapPulse(part.spec.assembledPosition, part.spec.boundingRadius);
    this.spawnSnapParticles(part.spec.assembledPosition, part.spec.boundingRadius);
    this.hintUntilMs = 0;
    this.hintPartId = null;
    this.alignBeam.visible = false;
    this.dropHalo.visible = false;

    this.callbacks.onPartSnapped(part.spec, justCompleted);
    this.callbacks.onAssemblyChange(this.assemblyTracker.getStatus(performance.now()));
    this.updateGhostStates();
    this.updateMaterialHighlights();
  }

  private spawnSnapPulse(pos: { x: number; y: number; z: number }, radius: number): void {
    const mat = new THREE.MeshBasicMaterial({
      color: this.colorSnapPulse.clone(),
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(Math.max(0.24, radius * 0.45), Math.max(0.35, radius * 0.62), 40),
      mat,
    );
    ring.position.set(pos.x, pos.y, pos.z);
    ring.lookAt(this.camera.position);
    this.pulsesGroup.add(ring);
    this.snapPulses.push({ ring, material: mat, age: 0, duration: 0.56 });
  }

  private spawnSnapParticles(pos: { x: number; y: number; z: number }, radius: number): void {
    const count = 26;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x;
      positions[i * 3 + 1] = pos.y;
      positions[i * 3 + 2] = pos.z;

      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const speed = 1.1 + Math.random() * (1.8 + radius * 0.8);
      velocities[i * 3] = Math.sin(phi) * Math.cos(theta) * speed;
      velocities[i * 3 + 1] = Math.cos(phi) * speed;
      velocities[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * speed;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0x6ee7b7,
      size: 0.11,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, mat);
    this.particlesGroup.add(points);
    this.particleBursts.push({ points, velocities, material: mat, age: 0, duration: 0.58 });
  }

  private updateGhostStates(): void {
    const next = this.assemblyTracker.getNextPart();
    for (const [partId, entry] of this.ghostMap) {
      if (this.assemblyTracker.isSnapped(partId)) {
        entry.group.visible = false;
        continue;
      }
      entry.group.visible = true;
      const isNext = this.assemblySubMode === 'step-by-step' && next?.id === partId;
      if (isNext) {
        entry.fillMat.color.copy(this.colorGhostNext);
        entry.edgeMat.color.copy(this.colorGhostNext);
        entry.fillMat.opacity = 0.16;
        entry.edgeMat.opacity = 0.85;
      } else if (this.assemblySubMode === 'step-by-step') {
        entry.fillMat.color.copy(this.colorGhostIdle);
        entry.edgeMat.color.copy(this.colorGhostIdle);
        entry.fillMat.opacity = 0.035;
        entry.edgeMat.opacity = 0.18;
      } else {
        entry.fillMat.color.copy(this.colorGhostIdle);
        entry.edgeMat.color.copy(this.colorGhostIdle);
        entry.fillMat.opacity = 0.09;
        entry.edgeMat.opacity = 0.42;
      }
    }
  }

  /* --------------------------------------------------------------------------
   * Highlight / isolate materials
   * ------------------------------------------------------------------------ */

  private updateMaterialHighlights(): void {
    if (!this.activeModel) return;
    const hasSelection = this.mode === 'explore' && this.selectedPartId !== null;
    const nextStep = this.mode === 'assembly' && this.assemblySubMode === 'step-by-step'
      ? this.assemblyTracker.getNextPart()
      : null;

    for (const part of this.activeModel.parts) {
      const isSelected = part.spec.id === this.selectedPartId;
      const isHovered = part.spec.id === this.hoveredPartId;
      const isNextStep = nextStep?.id === part.spec.id;
      const isLockedStep =
        this.mode === 'assembly' &&
        this.assemblySubMode === 'step-by-step' &&
        !this.assemblyTracker.isSnapped(part.spec.id) &&
        !isNextStep;

      for (const saved of part.materials) {
        const m = saved.material;
        m.color.copy(saved.color);
        m.emissive.copy(saved.emissive);
        m.emissiveIntensity = saved.emissiveIntensity;
        m.opacity = saved.opacity;
        m.transparent = saved.transparent;
        m.depthWrite = saved.depthWrite;

        if (isSelected) {
          m.emissive.lerp(this.colorSelectEmissive, 0.58);
          m.emissiveIntensity = Math.max(saved.emissiveIntensity, 0.36);
        } else if (hasSelection) {
          m.color.lerp(this.colorDimTint, 0.52);
          m.opacity = Math.min(saved.opacity, 0.24);
          m.transparent = true;
          m.depthWrite = false;
        } else if (isNextStep) {
          m.emissive.lerp(this.colorNextStepEmissive, 0.38);
          m.emissiveIntensity = Math.max(saved.emissiveIntensity, 0.28);
        } else if (isLockedStep) {
          m.color.lerp(this.colorDimTint, 0.36);
          m.opacity = Math.min(saved.opacity, 0.52);
          m.transparent = true;
          m.depthWrite = false;
        } else if (isHovered) {
          m.emissive.lerp(this.colorHoverEmissive, 0.5);
          m.emissiveIntensity = Math.max(saved.emissiveIntensity, 0.28);
        }
      }
    }
  }

  /* --------------------------------------------------------------------------
   * Render loop
   * ------------------------------------------------------------------------ */

  private applyPartPositions(explodeFactor: number): void {
    if (!this.activeModel) return;
    for (const part of this.activeModel.parts) {
      const a = part.spec.assembledPosition;
      const e = part.spec.explodedOffset;
      part.object.position.set(
        a.x + e.x * explodeFactor,
        a.y + e.y * explodeFactor,
        a.z + e.z * explodeFactor,
      );
    }

    const showGuides = this.mode === 'explore' && explodeFactor > 0.05;
    this.guideLinesGroup.visible = showGuides;
    if (showGuides) {
      for (const item of this.guideLinePairs) {
        const a = item.part.spec.assembledPosition;
        const p = item.part.object.position;
        item.positions[0] = a.x;
        item.positions[1] = a.y;
        item.positions[2] = a.z;
        item.positions[3] = p.x;
        item.positions[4] = p.y;
        item.positions[5] = p.z;
        (item.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        if (item.line.material instanceof THREE.LineBasicMaterial) {
          item.line.material.opacity = Math.min(0.34, explodeFactor * 0.38);
        }
      }
    }
  }

  private updateAnimationStatus(): void {
    if (!this.activeModel) return;
    const text =
      this.mode === 'assembly'
        ? (this.assemblySubMode === 'step-by-step' ? 'Modo LEGO passo a passo' : 'Modo montagem livre')
        : this.animationEnabled && this.activeModel.getAnimationStatus
          ? this.activeModel.getAnimationStatus()
          : '';
    if (text !== this.lastAnimStatusText) {
      this.lastAnimStatusText = text;
      this.callbacks.onAnimationStatus(text);
    }
  }

  private startLoop(): void {
    const loop = (nowMs: number) => {
      if (this.disposed) return;
      this.rafId = window.requestAnimationFrame(loop);

      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameTimeMs) / 1000));
      this.lastFrameTimeMs = nowMs;
      this.totalElapsedSec += dt;

      if (this.mode === 'explore' && this.activeModel) {
        const diff = this.targetExplode - this.currentExplode;
        if (Math.abs(diff) > 0.0008) {
          this.currentExplode += diff * Math.min(1, dt * 8.5);
        } else {
          this.currentExplode = this.targetExplode;
        }
        this.applyPartPositions(this.currentExplode);

        if (this.animationEnabled && this.activeModel.updateAnimation) {
          this.activeModel.updateAnimation(dt, this.totalElapsedSec, this.currentExplode);
          this.updateAnimationStatus();
        }
      }

      // Hint beam works in BOTH 'free' and 'step-by-step' modes!
      if (this.mode === 'assembly' && this.activeModel) {
        if (this.assemblySubMode === 'step-by-step') {
          const next = this.assemblyTracker.getNextPart();
          if (next) {
            const g = this.ghostMap.get(next.id);
            if (g && g.group.visible) {
              const p = 0.5 + 0.5 * Math.sin(this.totalElapsedSec * 4.2);
              g.edgeMat.opacity = 0.52 + p * 0.44;
            }
          }
        }
        if (nowMs <= this.hintUntilMs && this.hintPartId) {
          const hinted = this.activeModel.parts.find((pt) => pt.spec.id === this.hintPartId);
          if (hinted && !this.assemblyTracker.isSnapped(hinted.spec.id)) {
            this.updateAlignBeam(hinted.object.position, hinted.spec.assembledPosition, 0xfbbf24);
          } else {
            this.hintUntilMs = 0;
            this.hintPartId = null;
          }
        } else if (!this.isHoldingPart) {
          this.alignBeam.visible = false;
          this.dropHalo.visible = false;
        }
      }

      // Spring overshoot animations for snapped LEGO bricks
      for (let i = this.springAnims.length - 1; i >= 0; i--) {
        const s = this.springAnims[i];
        s.age += dt;
        const t = s.age / s.duration;
        const part = this.activeModel?.parts.find((p) => p.spec.id === s.partId);
        if (t >= 1) {
          if (part) part.object.scale.setScalar(1);
          this.springAnims.splice(i, 1);
        } else if (part) {
          part.object.scale.setScalar(evaluateSpringOvershoot(t));
        }
      }

      // Smooth explicit 2-hand zoom interpolation
      if (this.twoHandZoomActive) {
        const currentD = this.getCameraDistance();
        const nextD = currentD + (this.targetCameraDistance - currentD) * Math.min(1, dt * 12);
        const dir = this.tempVec.subVectors(this.camera.position, this.controls.target);
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        dir.normalize().multiplyScalar(
          Math.max(CAMERA_ZOOM_LIMITS.minDistance, Math.min(CAMERA_ZOOM_LIMITS.maxDistance, nextD)),
        );
        this.camera.position.copy(this.controls.target).add(dir);
        this.emitCameraDistance();
      }

      // Apply silky rotational inertia when hand releases a pinch spin
      if (!this.handRotating && !this.isHoldingPart && !this.twoHandZoomActive) {
        if (Math.abs(this.modelYawVelocity) > 0.008 || Math.abs(this.modelPitchVelocity) > 0.008) {
          this.targetModelYaw += this.modelYawVelocity * dt;
          this.targetModelPitch = Math.max(
            -0.92,
            Math.min(0.92, this.targetModelPitch + this.modelPitchVelocity * dt),
          );
          const damping = Math.pow(0.045, dt);
          this.modelYawVelocity *= damping;
          this.modelPitchVelocity *= damping;
        } else {
          this.modelYawVelocity = 0;
          this.modelPitchVelocity = 0;
        }
      }

      // Smooth model rotation interpolation
      this.currentModelYaw += (this.targetModelYaw - this.currentModelYaw) * Math.min(1, dt * 9);
      this.currentModelPitch += (this.targetModelPitch - this.currentModelPitch) * Math.min(1, dt * 9);
      this.modelAnchor.rotation.y = this.currentModelYaw;
      this.modelAnchor.rotation.x = this.currentModelPitch;

      if (!this.twoHandZoomActive) {
        const desiredTarget = this.tempVec.copy(this.defaultTarget).add(this.cameraGoalOffset);
        this.controls.target.lerp(desiredTarget, Math.min(1, dt * 5));
        this.controls.update();
      }

      // Ring pulses
      for (let i = this.snapPulses.length - 1; i >= 0; i--) {
        const pulse = this.snapPulses[i];
        pulse.age += dt;
        const t = pulse.age / pulse.duration;
        if (t >= 1) {
          this.pulsesGroup.remove(pulse.ring);
          pulse.ring.geometry.dispose();
          pulse.material.dispose();
          this.snapPulses.splice(i, 1);
        } else {
          pulse.ring.scale.setScalar(1 + t * 2.3);
          pulse.ring.lookAt(this.camera.position);
          pulse.material.opacity = (1 - t) * 0.92;
        }
      }

      // Sparkle micro-particle bursts
      for (let i = this.particleBursts.length - 1; i >= 0; i--) {
        const burst = this.particleBursts[i];
        burst.age += dt;
        const t = burst.age / burst.duration;
        if (t >= 1) {
          this.particlesGroup.remove(burst.points);
          burst.points.geometry.dispose();
          burst.material.dispose();
          this.particleBursts.splice(i, 1);
        } else {
          const attr = burst.points.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = attr.array as Float32Array;
          const drag = Math.pow(0.18, dt);
          for (let j = 0; j < arr.length; j += 3) {
            arr[j] += burst.velocities[j] * dt;
            arr[j + 1] += burst.velocities[j + 1] * dt;
            arr[j + 2] += burst.velocities[j + 2] * dt;
            burst.velocities[j] *= drag;
            burst.velocities[j + 1] *= drag;
            burst.velocities[j + 2] *= drag;
          }
          attr.needsUpdate = true;
          burst.material.opacity = 1 - t;
        }
      }

      if (this.mode === 'assembly' && nowMs - this.lastAssemblyPushMs > 200) {
        this.lastAssemblyPushMs = nowMs;
        this.callbacks.onAssemblyChange(this.assemblyTracker.getStatus(nowMs));
      }

      this.renderer.render(this.scene, this.camera);
    };

    this.rafId = window.requestAnimationFrame(loop);
  }

  private handleResize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || width < 768;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2));
    this.renderer.setSize(width, height);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.cleanupPointers();
    this.cleanupContext();
    this.resizeObserver.disconnect();
    this.clearCurrentModel();
    this.alignBeamGeo.dispose();
    this.alignBeamMat.dispose();
    this.dropHaloGeo.dispose();
    this.dropHaloMat.dispose();
    this.stageDiscTexture?.dispose();
    this.stageDiscTexture = null;
    disposeObjectTree(this.stageGroup);
    this.controls.dispose();
    this.envRT.dispose();
    this.pmremGenerator.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
