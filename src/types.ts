export type PoseKind = 'open' | 'pinch' | 'fist' | 'point';

export type InteractionMode = 'VIEW' | 'SECTION' | 'INSPECT';

export type RenderMode = 'solid' | 'cad' | 'xray' | 'paper';

export type ModelFormat = 'STEP' | 'IGES' | 'BREP' | 'GLB' | 'GLTF' | 'STL' | 'OBJ';

export interface Vec2 {
  x: number;
  y: number;
}

export interface EdgeProximity {
  left: number;   // 0..1
  right: number;  // 0..1
  top: number;    // 0..1
  bottom: number; // 0..1
}

export interface RawHandSample {
  id: number;
  /** Mirrored, interaction-box-remapped screen position [0..1] of pinch midpoint */
  x: number;
  y: number;
  /** Raw mirrored palm center [0..1] */
  palmX: number;
  palmY: number;
  /** Normalized pinch distance: dist(4, 8) / dist(5, 17) */
  pinchRatio: number;
  /** Raw instantaneous pose from world landmarks */
  rawPose: PoseKind;
  /** Edge proximity warnings for this hand */
  edges: EdgeProximity;
}

export interface TrackedHand {
  id: number;
  /** Filtered screen coords [0..1] */
  x: number;
  y: number;
  /** Smoothed velocity in screen units / sec */
  vx: number;
  vy: number;
  /** Continuous normalized pinch ratio (lower = closer to pinch) */
  pinchRatio: number;
  /** Debounced / hysteresis-stabilized pose */
  pose: PoseKind;
  /** True while pinch clutch is locked */
  pinching: boolean;
  /** 0..1 visibility alpha for smooth fade in / out */
  alpha: number;
  /** Whether the hand is currently tracked vs fading out */
  present: boolean;
  /** Screen side assignment (left/right by screen X, never MediaPipe handedness) */
  side: 'left' | 'right';
}

export interface TrackingSnapshot {
  timestamp: number;
  hands: TrackedHand[];
  activeCount: number;
  edges: EdgeProximity;
}

export type ActiveAction =
  | 'idle'
  | 'rotate'
  | 'scale'
  | 'explode'
  | 'section'
  | 'inspect_hover'
  | 'inspect_grab'
  | 'dwell';

export interface GestureFrame {
  action: ActiveAction;
  /** 1-hand trackball rotation delta in normalized screen coords */
  rotateDelta: Vec2 | null;
  rotateSpeed: number;
  /** Triggered when a pinch engages (capture rollback checkpoint) */
  clutchStarted: boolean;
  /** Triggered when a pinch releases (rollback ~80ms + impart inertia) */
  clutchReleased: boolean;
  /** True during the ~80ms post-pinch settle window */
  settling: boolean;
  /** 2-hand pinch transform deltas */
  twoHand: {
    scaleFactor: number; // multiplicative ratio for this frame
    panDelta: Vec2;      // normalized screen delta
    rollDelta: number;   // radians
    totalScaleRatio: number;
  } | null;
  /** 2-hand fist explode target delta */
  explodeDelta: number | null;
  /** Active pointer in normalized screen coords (for SECTION or INSPECT) */
  pointer: Vec2 | null;
  /** In INSPECT mode, true when user is pinching to grab/drag the hovered part */
  inspectGrabbing: boolean;
  inspectGrabDelta: Vec2 | null;
  /** Open-palm dwell progress 0..1 */
  dwell: {
    kind: 'mode' | 'reset';
    progress: number;
    anchor: Vec2;
  } | null;
  /** Discrete one-shot events triggered this frame */
  cycleModeTriggered: boolean;
  resetTriggered: boolean;
  /** Connector visualization between two engaged hands */
  connector: {
    a: Vec2;
    b: Vec2;
    label: string;
  } | null;
}

export interface ModelCatalogItem {
  id: string;
  name: string;
  format: ModelFormat;
  url: string;
  credit: string;
}

export interface PartCallout {
  name: string;
  dimensions: string;
  anchorScreen: Vec2;
  grabbed: boolean;
}

export interface PartSummary {
  id: number;
  name: string;
  visible: boolean;
  dimensions: string;
}
