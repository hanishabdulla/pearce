import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { OneEuroFilter, OneEuroVec2 } from './oneEuro';
import { classifyHandSample, PINCH_ENGAGE_RATIO, PINCH_RELEASE_RATIO } from '../gestures/pose';
import type { EdgeProximity, PoseKind, RawHandSample, TrackedHand, TrackingSnapshot } from '../types';

interface HandSlot {
  id: number;
  posFilter: OneEuroVec2;
  pinchFilter: OneEuroFilter;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinchRatio: number;
  pose: PoseKind;
  candidatePose: PoseKind;
  candidateFrames: number;
  pinching: boolean;
  pinchOnFrames: number;
  pinchOffSinceMs: number | null;
  present: boolean;
  lastSeenMs: number;
  firstSeenMs: number;
  alpha: number;
  edges: EdgeProximity;
}

const ZERO_EDGES: EdgeProximity = { left: 0, right: 0, top: 0, bottom: 0 };

const POSE_STABLE_FRAMES = 3;
const PINCH_ENGAGE_FRAMES = 2;
const PINCH_RELEASE_GRACE_MS = 120;
const FADE_IN_MS = 150;
const FADE_OUT_MS = 300;
const MAX_MATCH_DIST = 0.35;

export class HandTracker {
  private video: HTMLVideoElement;
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastVideoTime = -1;
  private vfcId: number | null = null;
  private rafId: number | null = null;
  private nextSlotId = 1;
  private slots: HandSlot[] = [];
  private lastUpdateMs = 0;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  get isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Webcam access requires localhost or HTTPS.');
    }

    // Request camera at 640x480 for lowest latency
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: 'user',
        frameRate: { ideal: 30, max: 60 },
      },
      audio: false,
    });

    this.video.srcObject = this.stream;
    await this.video.play();

    if (!this.landmarker) {
      const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
      try {
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/mediapipe/hand_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.6,
          minHandPresenceConfidence: 0.6,
          minTrackingConfidence: 0.5,
        });
      } catch {
        // Fallback to CPU delegate if WebGL delegate fails on a machine
        this.landmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/mediapipe/hand_landmarker.task',
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.6,
          minHandPresenceConfidence: 0.6,
          minTrackingConfidence: 0.5,
        });
      }
    }

    this.running = true;
    this.lastVideoTime = -1;
    this.scheduleNextFrame();
  }

  stop(): void {
    this.running = false;
    if (this.vfcId !== null && 'cancelVideoFrameCallback' in this.video) {
      (this.video as HTMLVideoElement & { cancelVideoFrameCallback(id: number): void }).cancelVideoFrameCallback(
        this.vfcId,
      );
      this.vfcId = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.slots = [];
  }

  private scheduleNextFrame(): void {
    if (!this.running) return;
    const vid = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number) => void) => number;
    };
    if (typeof vid.requestVideoFrameCallback === 'function') {
      this.vfcId = vid.requestVideoFrameCallback((now) => {
        this.vfcId = null;
        this.processVideoFrame(now);
        this.scheduleNextFrame();
      });
    } else {
      this.rafId = requestAnimationFrame((now) => {
        this.rafId = null;
        this.processVideoFrame(now);
        this.scheduleNextFrame();
      });
    }
  }

  private processVideoFrame(nowMs: number): void {
    if (!this.running || !this.landmarker || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.video.currentTime;

    const result = this.landmarker.detectForVideo(this.video, nowMs);
    const samples: RawHandSample[] = [];
    const lmList = result.landmarks ?? [];
    const worldList = result.worldLandmarks ?? [];

    for (let i = 0; i < lmList.length; i++) {
      samples.push(classifyHandSample(i, lmList[i], worldList[i] ?? lmList[i], false));
    }

    this.reconcileSlots(samples, lmList, worldList, nowMs);
  }

  private reconcileSlots(
    initialSamples: RawHandSample[],
    lmList: import('@mediapipe/tasks-vision').NormalizedLandmark[][],
    worldList: import('@mediapipe/tasks-vision').NormalizedLandmark[][],
    nowMs: number,
  ): void {
    const dtSec = this.lastUpdateMs > 0 ? Math.max((nowMs - this.lastUpdateMs) / 1000, 1 / 120) : 1 / 30;
    this.lastUpdateMs = nowMs;
    const nowSec = nowMs / 1000;

    // Greedy nearest-neighbor matching between existing slots and new detections
    const matchedSlotIds = new Set<number>();
    const matchedSampleIdx = new Set<number>();

    const pairs: Array<{ slot: HandSlot; sIdx: number; dist: number }> = [];
    for (const slot of this.slots) {
      for (let i = 0; i < initialSamples.length; i++) {
        const s = initialSamples[i];
        const dist = Math.hypot(slot.x - s.x, slot.y - s.y);
        if (dist <= MAX_MATCH_DIST) {
          pairs.push({ slot, sIdx: i, dist });
        }
      }
    }
    pairs.sort((a, b) => a.dist - b.dist);

    for (const p of pairs) {
      if (matchedSlotIds.has(p.slot.id) || matchedSampleIdx.has(p.sIdx)) continue;
      matchedSlotIds.add(p.slot.id);
      matchedSampleIdx.add(p.sIdx);

      // Re-classify with the matched slot's pinch hysteresis state
      const sample = classifyHandSample(
        p.slot.id,
        lmList[p.sIdx],
        worldList[p.sIdx] ?? lmList[p.sIdx],
        p.slot.pinching,
      );
      this.updateSlot(p.slot, sample, nowMs, nowSec, dtSec);
    }

    // Create new slots for unmatched detections
    for (let i = 0; i < initialSamples.length; i++) {
      if (matchedSampleIdx.has(i)) continue;
      const s = initialSamples[i];
      const posFilter = new OneEuroVec2(1.0, 0.035, 1.0);
      const pinchFilter = new OneEuroFilter(1.8, 0.02, 1.0);
      const fPos = posFilter.filter(s.x, s.y, nowSec);
      const fPinch = pinchFilter.filter(s.pinchRatio, nowSec);

      const newSlot: HandSlot = {
        id: this.nextSlotId++,
        posFilter,
        pinchFilter,
        x: fPos.x,
        y: fPos.y,
        vx: 0,
        vy: 0,
        pinchRatio: fPinch,
        pose: s.rawPose === 'pinch' ? 'open' : s.rawPose,
        candidatePose: s.rawPose,
        candidateFrames: 1,
        pinching: false,
        pinchOnFrames: s.pinchRatio < PINCH_ENGAGE_RATIO ? 1 : 0,
        pinchOffSinceMs: null,
        present: true,
        lastSeenMs: nowMs,
        firstSeenMs: nowMs,
        alpha: 0.05,
        edges: s.edges,
      };
      this.slots.push(newSlot);
      matchedSlotIds.add(newSlot.id);
    }

    // Mark unmatched slots as absent
    for (const slot of this.slots) {
      if (!matchedSlotIds.has(slot.id)) {
        slot.present = false;
        slot.edges = ZERO_EDGES;
        slot.vx *= 0.5;
        slot.vy *= 0.5;
      }
    }
  }

  private updateSlot(
    slot: HandSlot,
    sample: RawHandSample,
    nowMs: number,
    nowSec: number,
    dtSec: number,
  ): void {
    const prevX = slot.x;
    const prevY = slot.y;
    const filtered = slot.posFilter.filter(sample.x, sample.y, nowSec);
    slot.x = filtered.x;
    slot.y = filtered.y;
    slot.vx = (slot.x - prevX) / dtSec;
    slot.vy = (slot.y - prevY) / dtSec;

    slot.pinchRatio = slot.pinchFilter.filter(sample.pinchRatio, nowSec);
    slot.present = true;
    slot.lastSeenMs = nowMs;
    slot.edges = sample.edges;

    // Pinch clutch hysteresis: 2 frames to engage, 120ms grace to release
    if (!slot.pinching) {
      if (sample.rawPose === 'pinch' || slot.pinchRatio < PINCH_ENGAGE_RATIO) {
        slot.pinchOnFrames += 1;
        if (slot.pinchOnFrames >= PINCH_ENGAGE_FRAMES) {
          slot.pinching = true;
          slot.pinchOffSinceMs = null;
          slot.pose = 'pinch';
        }
      } else {
        slot.pinchOnFrames = 0;
      }
    } else {
      if (slot.pinchRatio > PINCH_RELEASE_RATIO && sample.rawPose !== 'pinch') {
        if (slot.pinchOffSinceMs === null) {
          slot.pinchOffSinceMs = nowMs;
        } else if (nowMs - slot.pinchOffSinceMs >= PINCH_RELEASE_GRACE_MS) {
          slot.pinching = false;
          slot.pinchOnFrames = 0;
          slot.pinchOffSinceMs = null;
        }
      } else {
        slot.pinchOffSinceMs = null;
      }
    }

    // General pose debounce (3 consecutive frames)
    if (slot.pinching) {
      slot.pose = 'pinch';
      slot.candidatePose = 'pinch';
      slot.candidateFrames = POSE_STABLE_FRAMES;
    } else if (sample.rawPose === slot.candidatePose) {
      slot.candidateFrames += 1;
      if (slot.candidateFrames >= POSE_STABLE_FRAMES) {
        slot.pose = sample.rawPose;
      }
    } else {
      slot.candidatePose = sample.rawPose;
      slot.candidateFrames = 1;
    }
  }

  /**
   * Called every render frame (60Hz) to fetch interpolated fade/visibility state.
   */
  getSnapshot(nowMs: number): TrackingSnapshot {
    const alive: HandSlot[] = [];
    const edges: EdgeProximity = { left: 0, right: 0, top: 0, bottom: 0 };

    for (const slot of this.slots) {
      if (slot.present) {
        slot.alpha = Math.min(1, (nowMs - slot.firstSeenMs) / FADE_IN_MS);
        alive.push(slot);
        edges.left = Math.max(edges.left, slot.edges.left);
        edges.right = Math.max(edges.right, slot.edges.right);
        edges.top = Math.max(edges.top, slot.edges.top);
        edges.bottom = Math.max(edges.bottom, slot.edges.bottom);
      } else {
        const elapsed = nowMs - slot.lastSeenMs;
        slot.alpha = Math.max(0, 1 - elapsed / FADE_OUT_MS);
        if (slot.alpha > 0.005) {
          alive.push(slot);
        }
      }
    }
    this.slots = alive;

    // Assign left/right strictly by screen X (never MediaPipe handedness)
    const presentSlots = alive.filter((s) => s.present).sort((a, b) => a.x - b.x);
    const sideById = new Map<number, 'left' | 'right'>();
    if (presentSlots.length === 1) {
      sideById.set(presentSlots[0].id, presentSlots[0].x < 0.5 ? 'left' : 'right');
    } else if (presentSlots.length >= 2) {
      sideById.set(presentSlots[0].id, 'left');
      sideById.set(presentSlots[1].id, 'right');
    }

    const hands: TrackedHand[] = alive.map((s) => ({
      id: s.id,
      x: s.x,
      y: s.y,
      vx: s.vx,
      vy: s.vy,
      pinchRatio: s.pinchRatio,
      pose: s.pose,
      pinching: s.pinching,
      alpha: s.alpha,
      present: s.present,
      side: sideById.get(s.id) ?? (s.x < 0.5 ? 'left' : 'right'),
    }));

    return {
      timestamp: nowMs,
      hands,
      activeCount: presentSlots.length,
      edges,
    };
  }
}
