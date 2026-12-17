/**
 * Decoupled webcam + MediaPipe HandLandmarker controller (~28 FPS).
 * - numHands: 2 to support symmetric 2-hand pinch zoom
 * - Front camera 480x360 with { video: true } fallback
 * - CDN WASM + local public/mediapipe/wasm/ fallback
 * - GPU -> CPU delegate fallback
 * - Circular corner preview canvas with dual hand skeletons & zoom bridge line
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
  /** Mirrored landmark arrays for up to 2 detected hands */
  hands: Landmark[][];
  timestampMs: number;
  aspect: number;
}

export interface HandTrackerCallbacks {
  onLandmarks: (result: HandDetectionResult | null) => void;
  onStateChange: (state: TrackingState, message: string) => void;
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
  private timerId: number | null = null;
  private lastVideoTime = -1;
  private lastDetectMs = 0;
  private hasHandCurrently = false;
  private latestHands: Landmark[][] = [];
  private latestPinching = false;
  private latestTwoHandZoom = false;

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

  public get backendInfo(): string {
    if (!this.delegateUsed || !this.wasmSource) return 'Inativo';
    return `${this.delegateUsed} · 2 mãos · ${this.wasmSource}`;
  }

  public setPinchVisualState(isPinching: boolean, isTwoHandZoom = false): void {
    this.latestPinching = isPinching;
    this.latestTwoHandZoom = isTwoHandZoom;
  }

  public async start(): Promise<boolean> {
    if (this.running || this.starting) return this.running;
    this.starting = true;
    this.callbacks.onStateChange('loading', 'A pedir acesso à câmara...');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.starting = false;
      this.callbacks.onStateChange(
        'error',
        'A câmara não está disponível neste browser (verifique HTTPS ou localhost).',
      );
      return false;
    }

    try {
      this.stream = await this.openFrontCamera();
      this.video.srcObject = this.stream;
      await this.video.play();
    } catch (err) {
      this.starting = false;
      const errName = err instanceof DOMException ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        this.callbacks.onStateChange(
          'denied',
          'Permissão de câmara recusada. Pode continuar com rato ou ecrã tátil.',
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        this.callbacks.onStateChange(
          'error',
          'Nenhuma câmara detetada. Utilize rato/toque para explorar o laboratório.',
        );
      } else {
        this.callbacks.onStateChange(
          'error',
          `Falha ao iniciar câmara (${errName || 'erro'}). Pode continuar com rato/toque.`,
        );
      }
      return false;
    }

    if (!this.landmarker) {
      this.callbacks.onStateChange('loading', 'A carregar modelo de mãos (2 mãos)...');
      try {
        await this.initLandmarker();
      } catch (err) {
        this.stopMediaStream();
        this.starting = false;
        const msg = err instanceof Error ? err.message : 'erro ao inicializar';
        this.callbacks.onStateChange(
          'error',
          `Falha ao carregar HandLandmarker (${msg}). Verifique a ligação ou use rato/toque.`,
        );
        return false;
      }
    }

    this.running = true;
    this.starting = false;
    this.lastVideoTime = -1;
    this.hasHandCurrently = false;
    await this.acquireWakeLock();
    this.callbacks.onStateChange('no-hand', `Câmara ativa (${this.backendInfo})`);
    this.scheduleNextTick(0);
    return true;
  }

  public stop(): void {
    this.running = false;
    this.starting = false;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.stopMediaStream();
    this.releaseWakeLock();
    this.latestHands = [];
    this.hasHandCurrently = false;
    this.latestPinching = false;
    this.latestTwoHandZoom = false;
    this.clearPreview();
    this.callbacks.onLandmarks(null);
    this.callbacks.onStateChange('idle', 'Gestos desativados · Rato/toque ativo');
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

    const now = performance.now();
    const elapsed = now - this.lastDetectMs;

    if (elapsed >= DETECT_INTERVAL_MS && this.video.readyState >= 2) {
      this.lastDetectMs = now;
      if (this.video.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = this.video.currentTime;
        try {
          const result = this.landmarker.detectForVideo(this.video, now);
          const rawHands = result.landmarks ?? [];
          const aspect =
            this.video.videoHeight > 0
              ? this.video.videoWidth / this.video.videoHeight
              : 4 / 3;

          const mirroredHands: Landmark[][] = rawHands
            .filter((hand) => hand && hand.length >= 21)
            .slice(0, 2)
            .map((hand) =>
              hand.map((lm) => ({
                x: 1 - lm.x,
                y: lm.y,
                z: lm.z,
              })),
            );

          this.latestHands = mirroredHands;

          if (mirroredHands.length > 0) {
            if (!this.hasHandCurrently) {
              this.hasHandCurrently = true;
              this.callbacks.onStateChange(
                'active',
                mirroredHands.length === 2 ? '2 mãos detetadas' : 'Mão detetada',
              );
            } else {
              this.callbacks.onStateChange(
                'active',
                mirroredHands.length === 2 ? '2 mãos · zoom ativo por pinça dupla' : `Mão ativa (${this.delegateUsed})`,
              );
            }
            this.callbacks.onLandmarks({
              hands: mirroredHands,
              timestampMs: now,
              aspect,
            });
          } else {
            if (this.hasHandCurrently) {
              this.hasHandCurrently = false;
              this.callbacks.onStateChange('no-hand', `A aguardar mão (${this.delegateUsed})`);
            }
            this.callbacks.onLandmarks(null);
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

    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.filter = 'contrast(1.08) brightness(0.96)';
    ctx.drawImage(this.video, sx, sy, side, side, 0, 0, w, h);
    ctx.filter = 'none';
    ctx.restore();

    if (this.latestHands.length === 0) return;

    const mapPoint = (lm: Landmark) => {
      const origX = (1 - lm.x) * vw;
      const origY = lm.y * vh;
      const u = (origX - sx) / side;
      const v = (origY - sy) / side;
      return { x: (1 - u) * w, y: v * h };
    };

    ctx.save();
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2);
    ctx.clip();

    // Draw zoom bridge line connecting both pinch points during 2-hand zoom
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
          ? (this.latestPinching ? '#f59e0b' : 'rgba(56, 189, 248, 0.9)')
          : 'rgba(167, 139, 250, 0.88)';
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
        ctx.arc(p.x, p.y, isTip ? 4 : 1.9, 0, Math.PI * 2);
        ctx.fillStyle = isTip ? strokeColor : 'rgba(255, 255, 255, 0.85)';
        ctx.fill();
      }
    });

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
