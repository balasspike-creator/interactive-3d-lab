export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PartSpec {
  id: string;
  /** O que é */
  name: string;
  category: string;
  /** Compact category icon glyph for the educational card */
  categoryIcon?: string;
  /** Para que serve (1 a 2 frases diretas) */
  purpose: string;
  /** Onde encaixa / com o que interage */
  connection: string;
  /** Curiosidade ou dado técnico real */
  funFact: string;
  /** Legacy short description kept in sync for compatibility */
  description: string;
  /** Short natural sentence read aloud by pt-PT SpeechSynthesis */
  spokenSummary: string;
  /** Key specs displayed as compact rows in the technical sheet */
  metrics?: Array<{ label: string; value: string }>;
  assembledPosition: Vec3;
  explodedOffset: Vec3;
  boundingRadius: number;
  /** Optional relative offset for the bounding sphere center inside the part */
  boundingCenterOffset?: Vec3;
  /** Optional note shown during guided assembly */
  assemblyHint?: string;
  /** Logical 1-based step index for step-by-step LEGO assembly */
  assemblyOrder?: number;
}

export type LabMode = 'explore' | 'assembly';

export type AssemblySubMode = 'step-by-step' | 'free';

export type ModelDiscipline = 'Engenharia Mecânica' | 'Química' | 'Biologia' | 'Importado (GLB/GLTF)';

export interface ModelSummary {
  id: string;
  name: string;
  subtitle: string;
  discipline: ModelDiscipline;
  description: string;
  partCount: number;
  hasAnimation: boolean;
  animationLabel?: string;
  isCustom?: boolean;
}

export interface AssemblyStatus {
  active: boolean;
  subMode: AssemblySubMode;
  completed: boolean;
  snappedCount: number;
  totalCount: number;
  currentStepIndex: number;
  nextPartId: string | null;
  nextPartName: string | null;
  elapsedMs: number;
  progress: number;
  snappedIds: string[];
  orderedIds: string[];
}

export interface HoverPayload {
  part: PartSpec | null;
  screenX: number;
  screenY: number;
}

export type SwipeDirection = 'next' | 'prev';

export type HandInteractionState =
  | 'idle'
  | 'pointing'
  | 'dragging-part'
  | 'rotating-model'
  | 'two-hand-zoom'
  | 'swipe';

export type TrackingState =
  | 'idle'
  | 'loading'
  | 'active'
  | 'no-hand'
  | 'error'
  | 'denied';
