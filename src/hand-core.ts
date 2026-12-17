/**
 * Decoupled webcam + MediaPipe HandLandmarker controller (~28 FPS).
 * - numHands: 2 with persistent preview rendering & active-area boundary overlay
 * - Async session cancellation guard (stopping while loading cleanly releases camera!)
 * - Deduplicated onStateChange events (zero 28 FPS DOM churn)
 * - Live performance diagnostics callback (FPS, latency ms, backend, WASM source)
 * - Front camera 480x360 with { video: true } fallback
 * - CDN WASM + local public/mediapipe/wasm/ fallback
 * - GPU -> CPU delegate fallback
 * - Screen Wake Lock API while camera tracking is active
 */

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { Landmark } from './hand-gestures.ts';
import type { TrackingState } from './types.ts';

const MEDIAPIPE_CDN_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0/wasm';
const MEDIAPIPE_LOCAL_WASM = './mediapipe/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const TARGET_DETECT_FPS = 28;
const DETECT_INTERVAL_MS = 1000 / TARGET_DETECT_FPS;

const HAND_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export interface HandDetectionResult {
  hands: Landmark[][];
  timestampMs: number;
  aspect: number;
}

export interface HandDiagnostics {
  fps: number;
  latencyMs: number;
  handCount: number;
  delegate: 'GPU' | 'CPU' | null;
  wasmSource: 'CDN' | 'local' | null;
}

export interface HandTrackerCallbacks {
  onLandmarks: (result: HandDetectionResult | null) => void;
  onStateChange: (state: TrackingState, message: string) => void;
  onDiagnostics?: (stats: HandDiagnostics) => void;
}

export class HandTrackerCore {
  private readonly callbacks: HandTrackerCallbacks;
  private readonly previewCanvas: HTMLCanvasElement;
  private readonly previewCtx: CanvasRenderingContext2D | null;
  private readonly video: HTMLVideoElement;

  private stream: MediaStream | null = null;
  private landmarker: HandLandmarker | null = null;
  private delegateUsed: 'GPU' | 'CPU' | null = null;
  private wasmSource: 'CDN' | 'local' | null = null;

  private running = false;
  private starting = false;
  private sessionSeq = 0;
  private timerId: number | null = null;
  private lastVideoTime = -1;
  private lastDetectMs = 0;

  private lastEmittedState: TrackingState = 'idle';
  private lastEmittedHandCount = -1;

  private latestHands: Landmark[][] = [];
  private latestPinching = false;
  private latestTwoHandZoom = false;
  private activeMargin = 0.11;
  private mirrorVideo = true;

  // Diagnostics tracking
  private frameCounter = 0;
  private statsWindowStartMs = 0;
  private latencyEmaMs = 0;

  private wakeLock: WakeLockSentinel | null = null;
  private readonly boundVisibilityHandler: () => void;

  constructor(previewCanvas: HTMLCanvasElement, callbacks: HandTrackerCallbacks) {
    this.previewCanvas = previewCanvas;
    this.previewCtx = previewCanvas.getContext('2d');
    this.callbacks = callbacks;

    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;

    this.boundVisibilityHandler = () => {
      if (document.visibilityState === 'visible' && this.running) {
        void this.acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityHandler);
  }

  public get isRunning(): boolean {
    return this.running;
  }

  public get isStarting(): boolean {
    return this.starting;
  }

  public get backendInfo(): string {
    if (!this.delegateUsed || !this.wasmSource) return 'Inativo';
    return `${this.delegateUsed} · 2 mãos · ${this.wasmSource}`;
  }

  public setPinchVisualState(isPinching: boolean, isTwoHandZoom = false): void {
    this.latestPinching = isPinching;
    this.latestTwoHandZoom = isTwoHandZoom;
  }

  public setActiveMargin(margin: number): void {
    this.activeMargin = Math.max(0, Math.min(0.28, Number.isFinite(margin) ? margin : 0.11));
  }

  public setMirror(mirror: boolean): void {
    this.mirrorVideo = mirror;
  }

  private emitState(state: TrackingState, message: string, handCount = 0): void {
    if (state === this.lastEmittedState && handCount === this.lastEmittedHandCount) return;
    this.lastEmittedState = state;
    this.lastEmittedHandCount = handCount;
    this.callbacks.onStateChange(state, message);
  }

  public async start(): Promise<boolean> {
    if (this.running || this.starting) return this.running;
    const mySession = ++this.sessionSeq;
    this.starting = true;
    this.emitState('loading', 'A pedir acesso à câmara...', 0);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.starting = false;
      this.emitState(
        'error',
        'A câmara não está disponível neste browser (verifique HTTPS ou localhost).',
        0,
      );
      return false;
    }

    let openedStream: MediaStream;
    try {
      openedStream = await this.openFrontCamera();
    } catch (err) {
      if (mySession !== this.sessionSeq) return false;
      this.starting = false;
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        this.emitState(
          'denied',
          'Permissão de câmara recusada. Pode continuar com rato ou ecrã tátil.',
          0,
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        this.emitState(
          'error',
          'Nenhuma câmara detetada. Utilize rato/toque para explorar o laboratório.',
          0,
        );
      } else {
        this.emitState(
          'error',
          `Falha ao iniciar câmara (${errName || 'erro'}). Pode continuar com rato/toque.`,
          0,
        );
      }
      return false;
    }

    // Cancelled while permission dialog was open -> close stream immediately
    if (mySession !== this.sessionSeq) {
      for (const t of openedStream.getTracks()) t.stop();
      return false;
    }

    this.stream = openedStream;
    this.video.srcObject = openedStream;
    try {
      await this.video.play();
    } catch {
      if (mySession !== this.sessionSeq) return false;
      this.stopMediaStream();
      this.starting = false;
      this.emitState('error', 'Não foi possível reproduzir o vídeo da câmara.', 0);
      return false;
    }

    if (mySession !== this.sessionSeq) {
      this.stopMediaStream();
      return false;
    }

    if (!this.landmarker) {
      this.emitState('loading', 'A carregar modelo de mãos (2 mãos)...', 0);
      try {
        await this.initLandmarker();
      } catch (err) {
        if (mySession !== this.sessionSeq) return false;
        this.stopMediaStream();
        this.starting = false;
        const msg = err instanceof Error ? err.message : 'erro ao inicializar';
        this.emitState(
          'error',
          `Falha ao carregar HandLandmarker (${msg}). Verifique a ligação ou use rato/toque.`,
          0,
        );
        return false;
      }
    }

    if (mySession !== this.sessionSeq) {
      this.stopMediaStream();
      return false;
    }

    this.running = true;
    this.starting = false;
    this.lastVideoTime = -1;
    this.frameCounter = 0;
    this.statsWindowStartMs = performance.now();
    this.latencyEmaMs = 0;
    await this.acquireWakeLock();
    this.emitState('no-hand', `Câmara ativa (${this.backendInfo})`, 0);
    this.scheduleNextTick(0);
    return true;
  }

  public stop(): void {
    this.sessionSeq++;
    this.running = false;
    this.starting = false;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.stopMediaStream();
    this.releaseWakeLock();
    this.latestHands = [];
    this.latestPinching = false;
    this.latestTwoHandZoom = false;
    this.clearPreview();
    this.callbacks.onLandmarks(null);
    this.emitState('idle', 'Gestos desativados · Rato/toque ativo', 0);
  }

  public dispose(): void {
    this.stop();
    document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        /* ignore close errors */
      }
      this.landmarker = null;
    }
  }

  private async openFrontCamera(): Promise<MediaStream> {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 480 },
          height: { ideal: 360 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      });
    } catch (err) {
      if (
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
      ) {
        throw err;
      }
      return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
  }

  private async initLandmarker(): Promise<void> {
    let vision;
    try {
      vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_CDN_WASM);
      this.wasmSource = 'CDN';
    } catch {
      vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_LOCAL_WASM);
      this.wasmSource = 'local';
    }

    const createWithDelegate = async (delegate: 'GPU' | 'CPU') => {
      return await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate,
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });
    };

    try {
      this.landmarker = await createWithDelegate('GPU');
      this.delegateUsed = 'GPU';
    } catch {
      this.landmarker = await createWithDelegate('CPU');
      this.delegateUsed = 'CPU';
    }
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.running) return;
    this.timerId = window.setTimeout(() => {
      this.tick();
    }, Math.max(4, delayMs));
  }

  private tick(): void {
    if (!this.running || !this.landmarker) return;

    // Pause inference while browser tab is hidden to save CPU/battery
    if (document.hidden) {
      this.scheduleNextTick(250);
      return;
    }

    const now = performance.now();
    const elapsed = now - this.lastDetectMs;

    if (elapsed >= DETECT_INTERVAL_MS && this.video.readyState >= 2) {
      this.lastDetectMs = now;
      if (this.video.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = this.video.currentTime;
        const detectStart = performance.now();
        try {
          const result = this.landmarker.detectForVideo(this.video, now);
          const detectMs = performance.now() - detectStart;
          this.latencyEmaMs = this.latencyEmaMs === 0
            ? detectMs
            : this.latencyEmaMs * 0.85 + detectMs * 0.15;
          this.frameCounter++;

          const rawHands = result.landmarks ?? [];
          const aspect =
            this.video.videoHeight > 0
              ? this.video.videoWidth / this.video.videoHeight
              : 4 / 3;

          const processedHands: Landmark[][] = rawHands
            .filter((hand) => hand && hand.length >= 21)
            .slice(0, 2)
            .map((hand) =>
              hand.map((lm) => ({
                x: this.mirrorVideo ? 1 - lm.x : lm.x,
                y: lm.y,
                z: lm.z,
              })),
            );

          this.latestHands = processedHands;

          if (processedHands.length > 0) {
            this.emitState(
              'active',
              processedHands.length === 2 ? '2 mãos detetadas' : 'Mão ativa',
              processedHands.length,
            );
            this.callbacks.onLandmarks({
              hands: processedHands,
              timestampMs: now,
              aspect,
            });
          } else {
            this.emitState('no-hand', `A aguardar mão (${this.delegateUsed})`, 0);
            this.callbacks.onLandmarks(null);
          }

          if (this.callbacks.onDiagnostics && now - this.statsWindowStartMs >= 500) {
            const winSec = (now - this.statsWindowStartMs) / 1000;
            const fps = Math.round(this.frameCounter / Math.max(0.1, winSec));
            this.callbacks.onDiagnostics({
              fps,
              latencyMs: Math.round(this.latencyEmaMs),
              handCount: processedHands.length,
              delegate: this.delegateUsed,
              wasmSource: this.wasmSource,
            });
            this.frameCounter = 0;
            this.statsWindowStartMs = now;
          }
        } catch (err) {
          console.warn('HandLandmarker frame error:', err);
        }
      }
      this.drawPreview();
    }

    const workMs = performance.now() - now;
    this.scheduleNextTick(DETECT_INTERVAL_MS - workMs);
  }

  private drawPreview(): void {
    const ctx = this.previewCtx;
    if (!ctx) return;

    const w = this.previewCanvas.width;
    const h = this.previewCanvas.height;
    ctx.clearRect(0, 0, w, h);

    if (this.video.readyState < 2) return;

    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    const side = Math.min(vw, vh);
    const sx = (vw - side) * 0.5;
    const sy = (vh - side) * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2);
    ctx.clip();

    if (this.mirrorVideo) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.filter = 'contrast(1.08) brightness(0.96)';
    ctx.drawImage(this.video, sx, sy, side, side, 0, 0, w, h);
    ctx.filter = 'none';
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2);
    ctx.clip();

    // Subtle dashed safe active-area box so user knows where hand reaches screen edges
    if (this.activeMargin > 0.01) {
      const mx = this.activeMargin * w;
      const my = this.activeMargin * h;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(mx, my, w - mx * 2, h - my * 2);
      ctx.setLineDash([]);
    }

    if (this.latestHands.length > 0) {
      const mapPoint = (lm: Landmark) => {
        const origX = (this.mirrorVideo ? 1 - lm.x : lm.x) * vw;
        const origY = lm.y * vh;
        const u = (origX - sx) / side;
        const v = (origY - sy) / side;
        return { x: (this.mirrorVideo ? 1 - u : u) * w, y: v * h };
      };

      if (this.latestHands.length === 2 && this.latestTwoHandZoom) {
        const pA = mapPoint(this.latestHands[0][8]);
        const pB = mapPoint(this.latestHands[1][8]);
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 3;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      this.latestHands.forEach((hand, handIdx) => {
        const strokeColor = this.latestTwoHandZoom
          ? '#34d399'
          : handIdx === 0
            ? (this.latestPinching ? '#f59e0b' : 'rgba(56, 189, 248, 0.92)')
            : 'rgba(167, 139, 250, 0.9)';
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.9;
        ctx.lineCap = 'round';

        for (const [a, b] of HAND_CONNECTIONS) {
          const pa = mapPoint(hand[a]);
          const pb = mapPoint(hand[b]);
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y);
          ctx.lineTo(pb.x, pb.y);
          ctx.stroke();
        }

        for (let i = 0; i < hand.length; i++) {
          const p = mapPoint(hand[i]);
          const isTip = i === 4 || i === 8;
          ctx.beginPath();
          ctx.arc(p.x, p.y, isTip ? 4 : 1.8, 0, Math.PI * 2);
          ctx.fillStyle = isTip ? strokeColor : 'rgba(255, 255, 255, 0.85)';
          ctx.fill();
        }
      });
    }

    ctx.restore();
  }

  private clearPreview(): void {
    const ctx = this.previewCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
  }

  private stopMediaStream(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  private async acquireWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => {
        this.wakeLock = null;
      });
    } catch {
      /* Wake lock may be unavailable */
    }
  }

  private releaseWakeLock(): void {
    if (this.wakeLock) {
      const lock = this.wakeLock;
      this.wakeLock = null;
      void lock.release().catch(() => {});
    }
  }
}
