/**
 * Interactive 3D Lab main orchestration (upgraded).
 * - Dual OneEuroFilter instances (cursor/rotation + extra-smooth explodeFactor)
 * - Explicit symmetric 2-hand pinch zoom + air-friendly Zoom+/Zoom-/Reset buttons
 * - Conflict-free hand state machine (explode disabled during Montagem LEGO)
 * - LEGO Guided Assembly HUD (Step-by-step default / Free + Hint + Auto-Snap)
 * - Automatic 4-field educational card on grab + optional pt-PT SpeechSynthesis narrator
 * - Air cursor dwell-to-click (700ms) AND pinch-to-click on HUD buttons
 */

import '../style.css';
import { formatElapsedTime } from './assembly-logic.ts';
import { loadGlbFileAsLabModel } from './glb-importer.ts';
import { HandTrackerCore } from './hand-core.ts';
import { CAMERA_ZOOM_LIMITS, HandGestureAnalyzer } from './hand-gestures.ts';
import { LabSceneController } from './lab-scene.ts';
import { BUILT_IN_MODELS, type BuiltLabModel } from './models-library.ts';
import { createCursorFilter, createExplodeFilter } from './one-euro-filter.ts';
import { LabAudioEngine } from './sound.ts';
import type {
  AssemblyStatus,
  AssemblySubMode,
  LabMode,
  ModelSummary,
  PartSpec,
  TrackingState,
} from './types.ts';

interface CatalogItem {
  id: string;
  summary: ModelSummary;
  factory: () => BuiltLabModel;
}

const DWELL_CLICK_MS = 700;
const DWELL_CIRCUMFERENCE = 2 * Math.PI * 18; // r = 18 in SVG

/* ----------------------------------------------------------------------------
 * DOM references
 * -------------------------------------------------------------------------- */

const viewport = document.getElementById('viewport')!;
const modelSwitcher = document.getElementById('model-switcher')!;
const modelDiscipline = document.getElementById('model-discipline')!;
const modelTitle = document.getElementById('model-title')!;
const modelSubtitle = document.getElementById('model-subtitle')!;
const animStatusPill = document.getElementById('anim-status-pill')!;
const animStatusText = document.getElementById('anim-status-text')!;

const btnCamera = document.getElementById('btn-camera') as HTMLButtonElement;
const btnCameraLabel = document.getElementById('btn-camera-label')!;
const btnVoice = document.getElementById('btn-voice') as HTMLButtonElement;
const btnVoiceLabel = document.getElementById('btn-voice-label')!;
const btnAudio = document.getElementById('btn-audio') as HTMLButtonElement;
const iconAudioOn = document.getElementById('icon-audio-on')!;
const iconAudioOff = document.getElementById('icon-audio-off')!;
const glbFileInput = document.getElementById('glb-file-input') as HTMLInputElement;

const btnZoomIn = document.getElementById('btn-zoom-in') as HTMLButtonElement;
const btnZoomOut = document.getElementById('btn-zoom-out') as HTMLButtonElement;
const btnResetView = document.getElementById('btn-reset-view') as HTMLButtonElement;
const zoomMeterFill = document.getElementById('zoom-meter-fill')!;
const twoHandZoomHud = document.getElementById('two-hand-zoom-hud')!;
const twoHandZoomFill = document.getElementById('two-hand-zoom-fill')!;
const twoHandZoomPct = document.getElementById('two-hand-zoom-pct')!;

const btnModeExplore = document.getElementById('btn-mode-explore') as HTMLButtonElement;
const btnModeAssembly = document.getElementById('btn-mode-assembly') as HTMLButtonElement;
const explodeControlGroup = document.getElementById('explode-control-group')!;
const explodeSlider = document.getElementById('explode-slider') as HTMLInputElement;
const explodeValue = document.getElementById('explode-value')!;
const btnHandExplode = document.getElementById('btn-hand-explode') as HTMLButtonElement;
const btnToggleAnim = document.getElementById('btn-toggle-anim') as HTMLButtonElement;
const btnToggleAnimLabel = document.getElementById('btn-toggle-anim-label')!;
const btnGestureHelp = document.getElementById('btn-gesture-help') as HTMLButtonElement;
const gestureGuide = document.getElementById('gesture-guide')!;

const partDrawer = document.getElementById('part-drawer')!;
const partIcon = document.getElementById('part-icon')!;
const partCategory = document.getElementById('part-category')!;
const partName = document.getElementById('part-name')!;
const partPurpose = document.getElementById('part-purpose')!;
const partConnection = document.getElementById('part-connection')!;
const partFunFact = document.getElementById('part-funfact')!;
const partMetrics = document.getElementById('part-metrics')!;
const drawerNav = document.getElementById('drawer-nav')!;
const partIndexLabel = document.getElementById('part-index-label')!;
const btnSpeakPart = document.getElementById('btn-speak-part') as HTMLButtonElement;
const btnCloseDrawer = document.getElementById('btn-close-drawer') as HTMLButtonElement;
const btnPrevPart = document.getElementById('btn-prev-part') as HTMLButtonElement;
const btnNextPart = document.getElementById('btn-next-part') as HTMLButtonElement;

const assemblyHud = document.getElementById('assembly-hud')!;
const btnSubStep = document.getElementById('btn-sub-step') as HTMLButtonElement;
const btnSubFree = document.getElementById('btn-sub-free') as HTMLButtonElement;
const assemblyCounter = document.getElementById('assembly-counter')!;
const assemblyTimer = document.getElementById('assembly-timer')!;
const assemblyStepBanner = document.getElementById('assembly-step-banner')!;
const assemblyProgressFill = document.getElementById('assembly-progress-fill')!;
const btnAssemblyHint = document.getElementById('btn-assembly-hint') as HTMLButtonElement;
const btnAssemblyAuto = document.getElementById('btn-assembly-auto') as HTMLButtonElement;
const btnAssemblyRestart = document.getElementById('btn-assembly-restart') as HTMLButtonElement;

const assemblyComplete = document.getElementById('assembly-complete')!;
const completeSummary = document.getElementById('complete-summary')!;
const btnCompleteReplay = document.getElementById('btn-complete-replay') as HTMLButtonElement;
const btnCompleteExplore = document.getElementById('btn-complete-explore') as HTMLButtonElement;

const hoverLabel = document.getElementById('hover-label')!;
const hoverLabelText = document.getElementById('hover-label-text')!;
const toastEl = document.getElementById('toast')!;
const dropOverlay = document.getElementById('drop-overlay')!;

const cameraWidget = document.getElementById('camera-widget')!;
const cameraPreview = document.getElementById('camera-preview') as HTMLCanvasElement;
const cameraRing = document.getElementById('camera-ring')!;
const cameraStatusDot = document.getElementById('camera-status-dot')!;
const cameraStatusText = document.getElementById('camera-status-text')!;
const airCursor = document.getElementById('air-cursor')!;
const airDwellRing = document.getElementById('air-dwell-ring') as unknown as SVGCircleElement;

/* ----------------------------------------------------------------------------
 * Application state
 * -------------------------------------------------------------------------- */

const audio = new LabAudioEngine();
const gestureAnalyzer = new HandGestureAnalyzer();
const cursorFilter = createCursorFilter();
const explodeFilter = createExplodeFilter();

const catalog: CatalogItem[] = BUILT_IN_MODELS.map((entry) => ({
  id: entry.summary.id,
  summary: entry.summary,
  factory: entry.build,
}));

let customModelInstance: BuiltLabModel | null = null;
let currentModelIndex = 0;
let currentParts: PartSpec[] = [];
let activeDrawerPart: PartSpec | null = null;
let currentMode: LabMode = 'explore';
let currentSubMode: AssemblySubMode = 'free';
let handExplodeEnabled = true;
let animEnabled = true;
let voiceEnabled = false;
let lastHoveredId: string | null = null;
let lastSpokenPartId: string | null = null;
let toastTimer: number | null = null;

// Air cursor dwell tracking
let lastAirHoveredEl: HTMLElement | null = null;
let airDwellStartMs = 0;
let airDwellFiredForEl: HTMLElement | null = null;

function showToast(message: string, durationMs = 2500): void {
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.add('hidden');
    toastTimer = null;
  }, durationMs);
}

/* ----------------------------------------------------------------------------
 * Optional pt-PT SpeechSynthesis Narrator
 * -------------------------------------------------------------------------- */

function pickPortugueseVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => v.lang.toLowerCase() === 'pt-pt') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('pt')) ??
    null
  );
}

function speakPartSummary(part: PartSpec, force = false): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  if (!voiceEnabled && !force) return;
  if (!force && part.id === lastSpokenPartId) return;

  lastSpokenPartId = part.id;
  try {
    window.speechSynthesis.cancel();
    const text = part.spokenSummary || `${part.name}: ${part.purpose}`;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-PT';
    utterance.rate = 1.02;
    utterance.pitch = 1.0;
    const voice = pickPortugueseVoice();
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
  } catch {
    /* ignore speech errors in unsupported browsers */
  }
}

function cancelSpeech(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

/* ----------------------------------------------------------------------------
 * Three.js Scene setup
 * -------------------------------------------------------------------------- */

function updateZoomMeter(distance: number): void {
  const { minDistance, maxDistance } = CAMERA_ZOOM_LIMITS;
  // Closer distance = higher fill (100% = max zoomed in)
  const norm = 1 - (distance - minDistance) / (maxDistance - minDistance);
  const clamped = Math.max(0, Math.min(1, norm));
  zoomMeterFill.style.height = `${Math.round(clamped * 100)}%`;
}

const labScene = new LabSceneController(viewport, {
  onHoverChange: ({ part, screenX, screenY }) => {
    if (!part) {
      lastHoveredId = null;
      hoverLabel.classList.add('hidden');
      return;
    }
    if (part.id !== lastHoveredId) {
      lastHoveredId = part.id;
      audio.playHover();
    }
    hoverLabelText.textContent = part.name;
    hoverLabel.style.left = `${Math.min(window.innerWidth - 200, Math.max(66, screenX))}px`;
    hoverLabel.style.top = `${Math.min(window.innerHeight - 84, Math.max(64, screenY))}px`;
    hoverLabel.classList.remove('hidden');
  },
  onSelectChange: (part) => {
    if (!part && currentMode === 'explore') {
      activeDrawerPart = null;
      lastSpokenPartId = null;
      renderPartDrawer(null);
      labScene.setPanelOffset(false);
    }
  },
  onPartGrab: (part) => {
    // Automatically open educational 4-field card whenever user grabs or selects ANY part!
    activeDrawerPart = part;
    renderPartDrawer(part);
    labScene.setPanelOffset(true);
    speakPartSummary(part, false);
  },
  onExplodeChange: (factor) => {
    const pct = Math.round(factor * 100);
    explodeSlider.value = String(pct);
    explodeValue.textContent = `${pct}%`;
  },
  onAssemblyChange: (status) => {
    renderAssemblyHud(status);
  },
  onPartSnapped: (part, justCompleted) => {
    audio.playSnap();
    if (justCompleted) {
      audio.playComplete();
      showToast(`Montagem LEGO concluída: ${catalog[currentModelIndex].summary.name}!`, 3600);
    } else {
      showToast(`Clack! Encaixado: ${part.name}`, 1800);
    }
  },
  onAnimationStatus: (text) => {
    if (!text) {
      animStatusPill.classList.add('hidden');
      return;
    }
    animStatusText.textContent = text;
    animStatusPill.classList.remove('hidden');
  },
  onCameraDistanceChange: (distance) => {
    updateZoomMeter(distance);
  },
});

/* ----------------------------------------------------------------------------
 * Model loading & HUD rendering
 * -------------------------------------------------------------------------- */

function renderModelSwitcher(): void {
  modelSwitcher.innerHTML = '';
  catalog.forEach((item, index) => {
    const btn = document.createElement('button');
    btn.className = `model-pill${index === currentModelIndex ? ' active' : ''}`;
    btn.setAttribute('data-air-interactive', '');
    btn.textContent = item.summary.name.replace('Molécula de ', '').replace('Célula Eucariótica', 'Célula');
    btn.title = `${item.summary.name} — ${item.summary.discipline}`;
    btn.addEventListener('click', () => {
      audio.unlock();
      audio.playUiClick();
      selectModel(index, true);
    });
    modelSwitcher.appendChild(btn);
  });
}

function selectModel(index: number, playWhoosh = false): void {
  let safeIdx = ((index % catalog.length) + catalog.length) % catalog.length;
  const target = catalog[safeIdx];

  if (customModelInstance && catalog[currentModelIndex]?.summary.isCustom && safeIdx !== currentModelIndex) {
    const oldIdx = currentModelIndex;
    const targetId = target.id;
    catalog.splice(oldIdx, 1);
    customModelInstance = null;
    safeIdx = Math.max(0, catalog.findIndex((c) => c.id === targetId));
  } else if (target.summary.isCustom && safeIdx !== currentModelIndex) {
    showToast('Para reabrir um modelo GLB personalizado, volte a importá-lo.', 3200);
    catalog.splice(safeIdx, 1);
    customModelInstance = null;
    renderModelSwitcher();
    return;
  }

  cancelSpeech();
  lastSpokenPartId = null;
  currentModelIndex = safeIdx;
  const item = catalog[safeIdx];
  const model = item.factory();
  currentParts = model.parts.map((p) => p.spec);
  activeDrawerPart = null;
  explodeFilter.reset();

  modelDiscipline.textContent = item.summary.discipline;
  modelTitle.textContent = item.summary.name;
  modelSubtitle.textContent = item.summary.subtitle;

  if (item.summary.hasAnimation) {
    btnToggleAnim.classList.remove('hidden');
    btnToggleAnimLabel.textContent = item.summary.animationLabel ?? 'Animação';
    btnToggleAnim.classList.toggle('active', animEnabled);
    labScene.setAnimationEnabled(animEnabled);
  } else {
    btnToggleAnim.classList.add('hidden');
    labScene.setAnimationEnabled(false);
  }

  assemblyComplete.classList.add('hidden');
  labScene.loadModel(model);
  renderModelSwitcher();
  if (playWhoosh) audio.playSwipe();
  showToast(`${item.summary.name} · ${item.summary.partCount} peças`, 2000);
}

function renderPartDrawer(part: PartSpec | null): void {
  if (!part) {
    partDrawer.classList.add('hidden');
    return;
  }
  partIcon.textContent = part.categoryIcon ?? '🔧';
  partCategory.textContent = part.category;
  partName.textContent = part.name;
  partPurpose.textContent = part.purpose;
  partConnection.textContent = part.connection;
  partFunFact.textContent = part.funFact;

  partMetrics.innerHTML = '';
  if (part.metrics && part.metrics.length > 0) {
    for (const m of part.metrics) {
      const row = document.createElement('div');
      row.className = 'metric-row';
      const label = document.createElement('span');
      label.className = 'metric-label';
      label.textContent = m.label;
      const val = document.createElement('span');
      val.className = 'metric-value';
      val.textContent = m.value;
      row.append(label, val);
      partMetrics.appendChild(row);
    }
  }

  drawerNav.classList.toggle('hidden', currentMode === 'assembly');
  const idx = currentParts.findIndex((p) => p.id === part.id);
  partIndexLabel.textContent = idx >= 0 ? `${idx + 1} / ${currentParts.length}` : '—';
  partDrawer.classList.remove('hidden');
}

function renderAssemblyHud(status: AssemblyStatus): void {
  if (!status.active) {
    assemblyHud.classList.add('hidden');
    assemblyComplete.classList.add('hidden');
    return;
  }
  assemblyHud.classList.remove('hidden');
  assemblyCounter.textContent = `${status.snappedCount} / ${status.totalCount}`;
  assemblyTimer.textContent = formatElapsedTime(status.elapsedMs);
  assemblyProgressFill.style.width = `${Math.round(status.progress * 100)}%`;

  btnSubStep.classList.toggle('active', status.subMode === 'step-by-step');
  btnSubFree.classList.toggle('active', status.subMode === 'free');

  if (status.completed) {
    assemblyStepBanner.textContent = 'Todos os encaixes concluídos!';
    completeSummary.textContent =
      `Montou as ${status.totalCount} peças em ${formatElapsedTime(status.elapsedMs)}.`;
    assemblyComplete.classList.remove('hidden');
  } else {
    assemblyComplete.classList.add('hidden');
    if (status.subMode === 'step-by-step' && status.nextPartName) {
      assemblyStepBanner.textContent =
        `Passo ${status.currentStepIndex + 1}/${status.totalCount}: Encaixa ${status.nextPartName}`;
    } else {
      assemblyStepBanner.textContent =
        `Montagem Livre: agarra qualquer peça (${status.totalCount - status.snappedCount} restantes)`;
    }
  }
}

function setMode(mode: LabMode): void {
  if (currentMode === mode) return;
  currentMode = mode;
  cancelSpeech();
  lastSpokenPartId = null;
  btnModeExplore.classList.toggle('active', mode === 'explore');
  btnModeAssembly.classList.toggle('active', mode === 'assembly');
  explodeControlGroup.classList.toggle('hidden', mode === 'assembly');
  // Strictly hide hand-explode during LEGO assembly so it never fights grabbing
  btnHandExplode.classList.toggle('hidden', mode === 'assembly' || !handTracker.isRunning);
  labScene.setMode(mode);

  if (mode === 'assembly') {
    activeDrawerPart = null;
    partDrawer.classList.add('hidden');
    showToast('Montagem LEGO — agarre qualquer peça e aproxime da silhueta!', 2800);
  } else {
    assemblyComplete.classList.add('hidden');
  }
}

/* ----------------------------------------------------------------------------
 * Hand Tracker + Conflict-Free Air Cursor (Pinch & Dwell)
 * -------------------------------------------------------------------------- */

function clearAirHover(): void {
  if (lastAirHoveredEl) {
    lastAirHoveredEl.classList.remove('air-hover');
    lastAirHoveredEl = null;
  }
  airDwellStartMs = 0;
  airDwellFiredForEl = null;
  airDwellRing.style.strokeDashoffset = String(DWELL_CIRCUMFERENCE);
}

function findAirInteractiveAt(clientX: number, clientY: number): HTMLElement | null {
  const el = document.elementFromPoint(clientX, clientY);
  if (!el) return null;
  return el.closest('[data-air-interactive]') as HTMLElement | null;
}

const handTracker = new HandTrackerCore(cameraPreview, {
  onStateChange: (state: TrackingState, message: string) => {
    cameraStatusText.textContent = message;
    cameraStatusDot.className = 'cam-dot';
    cameraRing.className = 'camera-ring';

    if (state === 'active') {
      cameraStatusDot.classList.add('active');
      cameraRing.classList.add('active');
    } else if (state === 'loading') {
      cameraStatusDot.classList.add('loading');
    } else if (state === 'error' || state === 'denied') {
      cameraStatusDot.classList.add('error');
      cameraRing.classList.add('error');
      showToast(message, 4200);
    }

    const active = state === 'active' || state === 'no-hand' || state === 'loading';
    btnCamera.classList.toggle('active', active);
    btnCameraLabel.textContent = active ? 'Desativar Gestos' : 'Ativar Gestos';
    btnHandExplode.classList.toggle('hidden', !active || currentMode === 'assembly');
  },
  onLandmarks: (detection) => {
    if (!detection) {
      gestureAnalyzer.reset();
      cursorFilter.reset();
      explodeFilter.reset();
      airCursor.classList.add('hidden');
      twoHandZoomHud.classList.add('hidden');
      cameraRing.classList.remove('pinch', 'zoom');
      clearAirHover();
      labScene.endTwoHandZoom();
      labScene.clearHandHover();
      return;
    }

    const tSec = detection.timestampMs / 1000;
    const frame = gestureAnalyzer.updateMulti(
      detection.hands,
      detection.timestampMs,
      detection.aspect,
      {
        isHoldingPart: labScene.isHoldingPart,
        isAssemblyMode: currentMode === 'assembly',
      },
    );

    handTracker.setPinchVisualState(frame.isPinching, frame.twoHandZoom.active);
    cameraRing.classList.toggle('pinch', frame.isPinching && !frame.twoHandZoom.active);
    cameraRing.classList.toggle('zoom', frame.twoHandZoom.active);

    // 1. Explicit symmetric 2-hand pinch zoom (highest priority state)
    if (frame.twoHandZoom.active) {
      clearAirHover();
      if (frame.twoHandZoom.justStarted) {
        labScene.beginTwoHandZoom();
      }
      labScene.updateTwoHandZoom(
        frame.twoHandZoom.baselineDistance,
        frame.twoHandZoom.distance,
      );

      twoHandZoomHud.classList.remove('hidden');
      twoHandZoomFill.style.width = `${Math.round(frame.twoHandZoom.barLevel * 100)}%`;
      twoHandZoomPct.textContent = `${Math.round(frame.twoHandZoom.ratio * 100)}%`;

      const mx = frame.twoHandZoom.midpoint.x * window.innerWidth;
      const my = frame.twoHandZoom.midpoint.y * window.innerHeight;
      airCursor.style.left = `${mx}px`;
      airCursor.style.top = `${my}px`;
      airCursor.classList.remove('hidden', 'locked', 'pinching');
      airCursor.classList.add('zooming');
      cameraStatusText.textContent = 'Zoom 2 mãos ativo';
      return;
    }

    if (frame.twoHandZoom.justEnded) {
      labScene.endTwoHandZoom();
      twoHandZoomHud.classList.add('hidden');
      airCursor.classList.remove('zooming');
    }

    // 2. Single-hand cursor filtering (One Euro Filter 2D)
    const smoothCursor = cursorFilter.filter(frame.cursorPoint.x, frame.cursorPoint.y, tSec);
    const targetSelection = frame.anchorLocked ? frame.selectionPoint : smoothCursor;

    const cx = targetSelection.x * window.innerWidth;
    const cy = targetSelection.y * window.innerHeight;
    airCursor.style.left = `${cx}px`;
    airCursor.style.top = `${cy}px`;
    airCursor.classList.remove('hidden', 'zooming');
    airCursor.classList.toggle('locked', frame.anchorLocked && !frame.isPinching);
    airCursor.classList.toggle('pinching', frame.isPinching);

    // Friendly live state text
    const stateLabel =
      frame.state === 'dragging-part'
        ? 'A mover peça'
        : frame.state === 'rotating-model'
          ? 'A rodar modelo'
          : frame.state === 'swipe'
            ? 'A trocar modelo...'
            : 'A apontar';
    cameraStatusText.textContent = stateLabel;

    // 3. Horizontal open-hand swipe (blocked whenever holding a part)
    if (frame.swipe !== null && !labScene.isHoldingPart) {
      const delta = frame.swipe === 'next' ? 1 : -1;
      selectModel(currentModelIndex + delta, true);
      return;
    }

    // 4. Air cursor interaction with large UI buttons (pinch OR 700ms dwell)
    const uiTarget = labScene.isHoldingPart ? null : findAirInteractiveAt(cx, cy);
    if (uiTarget !== lastAirHoveredEl) {
      clearAirHover();
      if (uiTarget) {
        uiTarget.classList.add('air-hover');
        lastAirHoveredEl = uiTarget;
        airDwellStartMs = detection.timestampMs;
        audio.playHover();
      }
    }

    if (uiTarget) {
      const dwellProgress = Math.min(1, (detection.timestampMs - airDwellStartMs) / DWELL_CLICK_MS);
      airDwellRing.style.strokeDashoffset = String(DWELL_CIRCUMFERENCE * (1 - dwellProgress));

      const shouldFireDwell =
        dwellProgress >= 1 && airDwellFiredForEl !== uiTarget && !frame.isPinching;
      if (frame.pinchJustStarted || shouldFireDwell) {
        audio.unlock();
        audio.playUiClick();
        airDwellFiredForEl = uiTarget;
        airDwellRing.style.strokeDashoffset = String(DWELL_CIRCUMFERENCE);
        uiTarget.click();
        return;
      }
    }

    // 5. Explode by hand (ONLY in Explore mode, never while holding a part or in LEGO Assembly)
    if (handExplodeEnabled && currentMode === 'explore' && !frame.isPinching && !labScene.isHoldingPart) {
      const smoothExplode = explodeFilter.filter(frame.explodeFactor, tSec);
      labScene.setExplodeFactor(smoothExplode);
      audio.playExplodeTick(smoothExplode);
    }

    // 6. Drive 3D scene pointer/grab/rotate (strictly NO passive zoom)
    const isOverUi = Boolean(
      uiTarget ||
        document.elementFromPoint(cx, cy)?.closest('.part-drawer, .dock, .hud-top, .assembly-hud, .zoom-rail'),
    );
    if (!isOverUi || frame.isPinching || labScene.isHoldingPart) {
      labScene.updateHandHover(targetSelection);
      const outcome = labScene.handleHandInteraction({
        cursorPoint: smoothCursor,
        selectionPoint: targetSelection,
        isPinching: frame.isPinching,
        pinchJustStarted: frame.pinchJustStarted,
        pinchJustEnded: frame.pinchJustEnded,
      });
      if (outcome.action === 'select' || outcome.action === 'grab') audio.playSelect();
      if (outcome.action === 'deselect') audio.playDeselect();
    } else {
      labScene.clearHandHover();
    }
  },
});

/* ----------------------------------------------------------------------------
 * GLB / GLTF Import & Drag-and-Drop
 * -------------------------------------------------------------------------- */

async function importCustomFile(file: File): Promise<void> {
  if (!/\.(glb|gltf)$/i.test(file.name)) {
    showToast('Formato inválido. Escolha um ficheiro .glb ou .gltf.', 3200);
    return;
  }
  showToast(`A importar "${file.name}"...`, 4000);
  try {
    const model = await loadGlbFileAsLabModel(file);
    const existingIdx = catalog.findIndex((c) => c.summary.isCustom);
    let activeLoaded: BuiltLabModel | null = model;
    const customEntry: CatalogItem = {
      id: model.summary.id,
      summary: model.summary,
      factory: () => {
        if (activeLoaded) {
          const m = activeLoaded;
          activeLoaded = null;
          return m;
        }
        throw new Error('REIMPORT_REQUIRED');
      },
    };

    if (existingIdx >= 0) catalog.splice(existingIdx, 1);
    customModelInstance = model;
    catalog.push(customEntry);
    currentModelIndex = catalog.length - 1;
    currentParts = model.parts.map((p) => p.spec);
    activeDrawerPart = null;

    modelDiscipline.textContent = model.summary.discipline;
    modelTitle.textContent = model.summary.name;
    modelSubtitle.textContent = model.summary.subtitle;
    btnToggleAnim.classList.add('hidden');
    labScene.setAnimationEnabled(false);
    labScene.loadModel(model);
    renderModelSwitcher();
    audio.playSelect();
    showToast(`Importado: ${model.summary.name} (${model.parts.length} peças)`, 3000);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'erro desconhecido';
    showToast(`Erro ao carregar GLB: ${msg}`, 4000);
  }
}

/* ----------------------------------------------------------------------------
 * Wire Controls
 * -------------------------------------------------------------------------- */

function wireControls(): void {
  const unlockOnce = () => audio.unlock();
  window.addEventListener('pointerdown', unlockOnce, { once: true });
  window.addEventListener('keydown', unlockOnce, { once: true });

  btnCamera.addEventListener('click', async () => {
    audio.unlock();
    audio.playUiClick();
    if (handTracker.isRunning) {
      handTracker.stop();
      cameraWidget.classList.add('hidden');
      airCursor.classList.add('hidden');
      twoHandZoomHud.classList.add('hidden');
      btnHandExplode.classList.add('hidden');
      return;
    }
    cameraWidget.classList.remove('hidden');
    const ok = await handTracker.start();
    if (!ok) {
      btnHandExplode.classList.add('hidden');
    }
  });

  // Explicit air-friendly camera zoom controls
  btnZoomIn.addEventListener('click', () => {
    audio.playUiClick();
    labScene.zoomByStep(-1.15);
  });
  btnZoomOut.addEventListener('click', () => {
    audio.playUiClick();
    labScene.zoomByStep(1.15);
  });
  btnResetView.addEventListener('click', () => {
    audio.playUiClick();
    labScene.resetView();
  });

  // pt-PT Voice narrator toggle
  btnVoice.addEventListener('click', () => {
    audio.unlock();
    voiceEnabled = !voiceEnabled;
    btnVoice.classList.toggle('active', voiceEnabled);
    btnVoiceLabel.textContent = voiceEnabled ? 'Voz: ON' : 'Voz: OFF';
    if (!voiceEnabled) {
      cancelSpeech();
    } else if (activeDrawerPart) {
      speakPartSummary(activeDrawerPart, true);
    } else {
      showToast('Narrador pt-PT ativado — agarre uma peça para ouvir!', 2400);
    }
  });

  btnSpeakPart.addEventListener('click', () => {
    if (activeDrawerPart) speakPartSummary(activeDrawerPart, true);
  });

  btnAudio.addEventListener('click', () => {
    audio.unlock();
    const nextMuted = !audio.isMuted();
    audio.setMuted(nextMuted);
    iconAudioOn.classList.toggle('hidden', nextMuted);
    iconAudioOff.classList.toggle('hidden', !nextMuted);
    if (!nextMuted) audio.playUiClick();
  });

  btnModeExplore.addEventListener('click', () => {
    audio.playUiClick();
    setMode('explore');
  });
  btnModeAssembly.addEventListener('click', () => {
    audio.playUiClick();
    setMode('assembly');
  });

  // Assembly LEGO sub-modes & helpers
  btnSubStep.addEventListener('click', () => {
    audio.playUiClick();
    currentSubMode = 'step-by-step';
    labScene.setAssemblySubMode('step-by-step');
  });
  btnSubFree.addEventListener('click', () => {
    audio.playUiClick();
    currentSubMode = 'free';
    labScene.setAssemblySubMode('free');
  });
  btnAssemblyHint.addEventListener('click', () => {
    audio.playHint();
    const hinted = labScene.showAssemblyHint();
    if (hinted) {
      showToast(`Dica: ${hinted.assemblyHint ?? hinted.name}`, 3200);
    }
  });
  btnAssemblyAuto.addEventListener('click', () => {
    audio.unlock();
    const snapped = labScene.snapCurrentStepPiece();
    if (!snapped) {
      showToast('Todas as peças já estão encaixadas!', 1800);
    }
  });
  btnAssemblyRestart.addEventListener('click', () => {
    audio.playUiClick();
    assemblyComplete.classList.add('hidden');
    labScene.restartAssembly();
  });

  explodeSlider.addEventListener('input', () => {
    audio.unlock();
    const val = Number(explodeSlider.value) / 100;
    if (handExplodeEnabled && handTracker.isRunning) {
      handExplodeEnabled = false;
      btnHandExplode.classList.remove('active');
    }
    labScene.setExplodeFactor(val);
    audio.playExplodeTick(val);
  });

  btnHandExplode.addEventListener('click', () => {
    audio.playUiClick();
    handExplodeEnabled = !handExplodeEnabled;
    btnHandExplode.classList.toggle('active', handExplodeEnabled);
    showToast(
      handExplodeEnabled
        ? 'Explosão pela Mão ativa — abra/feche a palma'
        : 'Explosão pela Mão em pausa — use o slider',
      2200,
    );
  });

  btnToggleAnim.addEventListener('click', () => {
    audio.playUiClick();
    animEnabled = !animEnabled;
    btnToggleAnim.classList.toggle('active', animEnabled);
    labScene.setAnimationEnabled(animEnabled);
  });

  btnGestureHelp.addEventListener('click', () => {
    audio.playUiClick();
    gestureGuide.classList.toggle('hidden');
  });

  btnCloseDrawer.addEventListener('click', () => {
    audio.playDeselect();
    cancelSpeech();
    activeDrawerPart = null;
    lastSpokenPartId = null;
    renderPartDrawer(null);
    labScene.setPanelOffset(false);
    if (currentMode === 'explore') labScene.selectPartById(null);
  });

  const stepPart = (delta: number) => {
    if (currentParts.length === 0) return;
    const idx = currentParts.findIndex((p) => p.id === activeDrawerPart?.id);
    const nextIdx = ((idx + delta) % currentParts.length + currentParts.length) % currentParts.length;
    audio.playSelect();
    labScene.selectPartById(currentParts[nextIdx].id);
  };
  btnPrevPart.addEventListener('click', () => stepPart(-1));
  btnNextPart.addEventListener('click', () => stepPart(1));

  btnCompleteReplay.addEventListener('click', () => {
    audio.playUiClick();
    assemblyComplete.classList.add('hidden');
    labScene.restartAssembly();
  });
  btnCompleteExplore.addEventListener('click', () => {
    audio.playUiClick();
    setMode('explore');
  });

  glbFileInput.addEventListener('change', () => {
    const file = glbFileInput.files?.[0];
    if (file) {
      void importCustomFile(file);
      glbFileInput.value = '';
    }
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (file) void importCustomFile(file);
  });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'ArrowRight') selectModel(currentModelIndex + 1, true);
    if (e.key === 'ArrowLeft') selectModel(currentModelIndex - 1, true);
    if (e.key === 'Escape') {
      cancelSpeech();
      activeDrawerPart = null;
      renderPartDrawer(null);
      labScene.setPanelOffset(false);
      labScene.selectPartById(null);
    }
    if (e.key === 'r' || e.key === 'R') labScene.resetView();
    if (e.key === '+' || e.key === '=') labScene.zoomByStep(-1.15);
    if (e.key === '-' || e.key === '_') labScene.zoomByStep(1.15);
  });

  window.addEventListener('beforeunload', () => {
    cancelSpeech();
    handTracker.dispose();
    labScene.dispose();
    audio.dispose();
  });
}

function initApp(): void {
  wireControls();
  const firstItem = catalog[0];
  const initialModel = firstItem.factory();
  currentParts = initialModel.parts.map((p) => p.spec);
  modelDiscipline.textContent = firstItem.summary.discipline;
  modelTitle.textContent = firstItem.summary.name;
  modelSubtitle.textContent = firstItem.summary.subtitle;
  btnToggleAnimLabel.textContent = firstItem.summary.animationLabel ?? 'Animação';
  labScene.loadModel(initialModel);
  labScene.setAssemblySubMode(currentSubMode);
  renderModelSwitcher();
}

initApp();
