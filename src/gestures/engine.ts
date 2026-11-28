import type { ActiveAction, GestureFrame, InteractionMode, TrackedHand, TrackingSnapshot, Vec2 } from '../types';

const SETTLE_MS = 80;
const DEADZONE = 0.0018;
const LOSS_FREEZE_MS = 250;
const DWELL_DURATION_MS = 1000;
const DWELL_COOLDOWN_MS = 1100;
const DWELL_MAX_SPEED = 0.18; // normalized screen units / sec

function unwrapAngleDelta(prev: number, curr: number): number {
  let d = curr - prev;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class GestureEngine {
  // Single-hand rotate clutch state
  private rotateHandId: number | null = null;
  private rotateStartMs = 0;
  private rotateLastPos: Vec2 | null = null;
  private rotateLostSinceMs: number | null = null;

  // Two-hand pinch state
  private twoHandIds: [number, number] | null = null;
  private twoHandStartMs = 0;
  private twoHandInitialDist = 0.2;
  private twoHandPrevDist = 0.2;
  private twoHandPrevMid: Vec2 | null = null;
  private twoHandPrevAngle = 0;
  private twoHandLostSinceMs: number | null = null;

  // Two-hand fist explode state
  private explodeIds: [number, number] | null = null;
  private explodePrevDist = 0.2;

  // Inspect grab state
  private inspectGrabHandId: number | null = null;
  private inspectGrabStartMs = 0;
  private inspectGrabLastPos: Vec2 | null = null;

  // Open-palm dwell state
  private dwellKind: 'mode' | 'reset' | null = null;
  private dwellStartMs = 0;
  private dwellCooldownUntilMs = 0;

  reset(): void {
    this.rotateHandId = null;
    this.rotateLastPos = null;
    this.rotateLostSinceMs = null;
    this.twoHandIds = null;
    this.twoHandPrevMid = null;
    this.twoHandLostSinceMs = null;
    this.explodeIds = null;
    this.inspectGrabHandId = null;
    this.inspectGrabLastPos = null;
    this.dwellKind = null;
  }

  update(
    snapshot: TrackingSnapshot,
    mode: InteractionMode,
    currentExplodeFactor: number,
    hasHoveredPart: boolean,
  ): GestureFrame {
    const now = snapshot.timestamp;
    const present = snapshot.hands.filter((h) => h.present);
    const byId = new Map<number, TrackedHand>(present.map((h) => [h.id, h]));

    const frame: GestureFrame = {
      action: 'idle',
      rotateDelta: null,
      rotateSpeed: 0,
      clutchStarted: false,
      clutchReleased: false,
      settling: false,
      twoHand: null,
      explodeDelta: null,
      pointer: null,
      inspectGrabbing: false,
      inspectGrabDelta: null,
      dwell: null,
      cycleModeTriggered: false,
      resetTriggered: false,
      connector: null,
    };

    const pinchingHands = present.filter((h) => h.pinching).sort((a, b) => a.x - b.x);
    const fistHands = present.filter((h) => h.pose === 'fist').sort((a, b) => a.x - b.x);
    const openHands = present.filter((h) => h.pose === 'open' && !h.pinching);
    const pointingHands = present.filter((h) => h.pose === 'point' && !h.pinching);

    // ------------------------------------------------------------------
    // 1. Two-hand FIST -> EXPLODE
    // ------------------------------------------------------------------
    if (fistHands.length >= 2) {
      this.clearRotate(frame);
      this.clearTwoHand();
      this.clearInspectGrab();
      this.dwellKind = null;

      const a = fistHands[0];
      const b = fistHands[1];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);

      if (!this.explodeIds || this.explodeIds[0] !== a.id || this.explodeIds[1] !== b.id) {
        this.explodeIds = [a.id, b.id];
        this.explodePrevDist = dist;
      } else {
        const delta = dist - this.explodePrevDist;
        this.explodePrevDist = dist;
        if (Math.abs(delta) > DEADZONE) {
          frame.explodeDelta = delta * 2.2;
        }
      }

      const pct = Math.round(Math.max(0, Math.min(1, currentExplodeFactor)) * 100);
      frame.action = 'explode';
      frame.connector = {
        a: { x: a.x, y: a.y },
        b: { x: b.x, y: b.y },
        label: `EXPLODE ${pct}%`,
      };
      return frame;
    } else {
      this.explodeIds = null;
    }

    // ------------------------------------------------------------------
    // 2. Two-hand PINCH -> SCALE + PAN + ROLL
    // ------------------------------------------------------------------
    if (pinchingHands.length >= 2) {
      this.clearRotate(frame);
      this.clearInspectGrab();
      this.dwellKind = null;

      const a = pinchingHands[0];
      const b = pinchingHands[1];
      const dist = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 0.03);
      const mid: Vec2 = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      const angle = Math.atan2(b.y - a.y, b.x - a.x);

      if (!this.twoHandIds || this.twoHandIds[0] !== a.id || this.twoHandIds[1] !== b.id) {
        this.twoHandIds = [a.id, b.id];
        this.twoHandStartMs = now;
        this.twoHandInitialDist = dist;
        this.twoHandPrevDist = dist;
        this.twoHandPrevMid = mid;
        this.twoHandPrevAngle = angle;
        this.twoHandLostSinceMs = null;
        frame.clutchStarted = true;
      } else {
        this.twoHandLostSinceMs = null;
        const settling = now - this.twoHandStartMs < SETTLE_MS;
        frame.settling = settling;
        if (!settling && this.twoHandPrevMid) {
          const scaleFactor = dist / this.twoHandPrevDist;
          const dx = mid.x - this.twoHandPrevMid.x;
          const dy = mid.y - this.twoHandPrevMid.y;
          const rollDelta = unwrapAngleDelta(this.twoHandPrevAngle, angle);
          frame.twoHand = {
            scaleFactor: Math.abs(scaleFactor - 1) > 0.002 ? scaleFactor : 1,
            panDelta: {
              x: Math.abs(dx) > DEADZONE ? dx : 0,
              y: Math.abs(dy) > DEADZONE ? dy : 0,
            },
            rollDelta: Math.abs(rollDelta) > 0.003 ? rollDelta : 0,
            totalScaleRatio: dist / this.twoHandInitialDist,
          };
        }
        this.twoHandPrevDist = dist;
        this.twoHandPrevMid = mid;
        this.twoHandPrevAngle = angle;
      }

      const ratio = dist / this.twoHandInitialDist;
      frame.action = 'scale';
      frame.connector = {
        a: { x: a.x, y: a.y },
        b: { x: b.x, y: b.y },
        label: `${ratio.toFixed(2)}×`,
      };
      return frame;
    } else if (this.twoHandIds) {
      // Hold frozen briefly if a hand blipped out
      const stillAlive = this.twoHandIds.every((id) => byId.has(id) && byId.get(id)!.pinching);
      if (!stillAlive) {
        if (this.twoHandLostSinceMs === null) {
          this.twoHandLostSinceMs = now;
        }
        if (now - this.twoHandLostSinceMs >= LOSS_FREEZE_MS || present.length < 2) {
          this.clearTwoHand();
        } else {
          frame.action = 'scale';
          return frame;
        }
      }
    }

    // ------------------------------------------------------------------
    // 3. Mode-specific pointing (SECTION laser / INSPECT cursor & grab)
    // ------------------------------------------------------------------
    // In SECTION mode, right-hand (or any single pointing hand) controls section plane
    // while another pinching hand can rotate simultaneously!
    if (mode === 'SECTION') {
      const toolHand =
        pointingHands.find((h) => h.side === 'right') ??
        pointingHands[0] ??
        null;
      if (toolHand) {
        frame.pointer = { x: toolHand.x, y: toolHand.y };
        frame.action = 'section';
        this.dwellKind = null;
      }
    } else if (mode === 'INSPECT') {
      // Check active grab first
      if (this.inspectGrabHandId !== null) {
        const gh = byId.get(this.inspectGrabHandId);
        if (gh && gh.pinching) {
          const settling = now - this.inspectGrabStartMs < SETTLE_MS;
          frame.settling = settling;
          frame.inspectGrabbing = true;
          frame.action = 'inspect_grab';
          frame.pointer = { x: gh.x, y: gh.y };
          if (!settling && this.inspectGrabLastPos) {
            const dx = gh.x - this.inspectGrabLastPos.x;
            const dy = gh.y - this.inspectGrabLastPos.y;
            if (Math.hypot(dx, dy) > DEADZONE) {
              frame.inspectGrabDelta = { x: dx, y: dy };
            }
          }
          this.inspectGrabLastPos = { x: gh.x, y: gh.y };
          this.dwellKind = null;
          return frame;
        } else {
          this.clearInspectGrab();
        }
      }

      // Start grab if pinching while a part is hovered
      if (pinchingHands.length === 1 && hasHoveredPart) {
        const gh = pinchingHands[0];
        this.clearRotate(frame);
        this.inspectGrabHandId = gh.id;
        this.inspectGrabStartMs = now;
        this.inspectGrabLastPos = { x: gh.x, y: gh.y };
        frame.inspectGrabbing = true;
        frame.action = 'inspect_grab';
        frame.pointer = { x: gh.x, y: gh.y };
        frame.clutchStarted = true;
        this.dwellKind = null;
        return frame;
      }

      // Hover raycast with pointing hand (or open hand if no pinch)
      const hoverHand = pointingHands[0] ?? (pinchingHands.length === 0 ? openHands[0] : null);
      if (hoverHand && hoverHand.pose === 'point') {
        frame.pointer = { x: hoverHand.x, y: hoverHand.y };
        frame.action = 'inspect_hover';
        this.dwellKind = null;
      }
    } else {
      this.clearInspectGrab();
      if (pointingHands.length >= 1 && pinchingHands.length === 0) {
        frame.pointer = { x: pointingHands[0].x, y: pointingHands[0].y };
      }
    }

    // ------------------------------------------------------------------
    // 4. Single-hand PINCH -> ROTATE (Trackball with settle + rollback)
    // ------------------------------------------------------------------
    if (pinchingHands.length === 1) {
      const h = pinchingHands[0];
      this.dwellKind = null;

      if (this.rotateHandId !== h.id) {
        // Fresh clutch engage (never resume from a different hand id)
        this.rotateHandId = h.id;
        this.rotateStartMs = now;
        this.rotateLastPos = { x: h.x, y: h.y };
        this.rotateLostSinceMs = null;
        frame.clutchStarted = true;
        frame.settling = true;
      } else {
        this.rotateLostSinceMs = null;
        const settling = now - this.rotateStartMs < SETTLE_MS;
        frame.settling = settling;
        if (!settling && this.rotateLastPos) {
          const dx = h.x - this.rotateLastPos.x;
          const dy = h.y - this.rotateLastPos.y;
          const mag = Math.hypot(dx, dy);
          if (mag > DEADZONE) {
            frame.rotateDelta = { x: dx, y: dy };
            frame.rotateSpeed = Math.hypot(h.vx, h.vy);
          }
        }
        this.rotateLastPos = { x: h.x, y: h.y };
      }

      if (frame.action === 'idle') {
        frame.action = 'rotate';
      }
      return frame;
    } else if (this.rotateHandId !== null) {
      // Hand either unpinched or momentarily lost tracking
      const tracked = byId.get(this.rotateHandId);
      if (tracked && !tracked.pinching) {
        // Deliberate release -> rollback ~80ms + impart inertia
        this.clearRotate(frame, true);
      } else if (!tracked) {
        // Tracking loss while clutched -> freeze up to 250ms then release cleanly (no inertia jump)
        if (this.rotateLostSinceMs === null) {
          this.rotateLostSinceMs = now;
        }
        if (now - this.rotateLostSinceMs >= LOSS_FREEZE_MS) {
          this.clearRotate(frame, false);
        } else {
          frame.action = 'rotate';
          return frame;
        }
      }
    }

    // ------------------------------------------------------------------
    // 5. Open-palm DWELL (1s still -> cycle mode / 2 palms -> reset)
    // ------------------------------------------------------------------
    if (now >= this.dwellCooldownUntilMs && pinchingHands.length === 0 && pointingHands.length === 0) {
      if (present.length === 2 && openHands.length === 2) {
        const still = openHands.every((h) => Math.hypot(h.vx, h.vy) < DWELL_MAX_SPEED);
        if (still) {
          if (this.dwellKind !== 'reset') {
            this.dwellKind = 'reset';
            this.dwellStartMs = now;
          }
          const progress = Math.min(1, (now - this.dwellStartMs) / DWELL_DURATION_MS);
          const anchor: Vec2 = {
            x: (openHands[0].x + openHands[1].x) * 0.5,
            y: (openHands[0].y + openHands[1].y) * 0.5,
          };
          frame.action = 'dwell';
          frame.dwell = { kind: 'reset', progress, anchor };
          if (progress >= 1) {
            frame.resetTriggered = true;
            this.dwellKind = null;
            this.dwellCooldownUntilMs = now + DWELL_COOLDOWN_MS;
          }
          return frame;
        } else {
          this.dwellKind = null;
        }
      } else if (present.length === 1 && openHands.length === 1) {
        const h = openHands[0];
        const still = Math.hypot(h.vx, h.vy) < DWELL_MAX_SPEED;
        if (still) {
          if (this.dwellKind !== 'mode') {
            this.dwellKind = 'mode';
            this.dwellStartMs = now;
          }
          const progress = Math.min(1, (now - this.dwellStartMs) / DWELL_DURATION_MS);
          frame.action = 'dwell';
          frame.dwell = { kind: 'mode', progress, anchor: { x: h.x, y: h.y } };
          if (progress >= 1) {
            frame.cycleModeTriggered = true;
            this.dwellKind = null;
            this.dwellCooldownUntilMs = now + DWELL_COOLDOWN_MS;
          }
          return frame;
        } else {
          this.dwellKind = null;
        }
      } else {
        this.dwellKind = null;
      }
    } else {
      this.dwellKind = null;
    }

    return frame;
  }

  private clearRotate(frame: GestureFrame, deliberateRelease = false): void {
    if (this.rotateHandId !== null) {
      if (deliberateRelease) {
        frame.clutchReleased = true;
      }
      this.rotateHandId = null;
      this.rotateLastPos = null;
      this.rotateLostSinceMs = null;
    }
  }

  private clearTwoHand(): void {
    this.twoHandIds = null;
    this.twoHandPrevMid = null;
    this.twoHandLostSinceMs = null;
  }

  private clearInspectGrab(): void {
    this.inspectGrabHandId = null;
    this.inspectGrabLastPos = null;
  }
}

export function actionLabel(action: ActiveAction, mode: InteractionMode): string {
  switch (action) {
    case 'rotate':
      return `${mode} · ROTATE`;
    case 'scale':
      return `${mode} · SCALE / PAN`;
    case 'explode':
      return `${mode} · EXPLODE`;
    case 'section':
      return 'SECTION · SCANNING';
    case 'inspect_hover':
      return 'INSPECT · HOVER';
    case 'inspect_grab':
      return 'INSPECT · EXTRACT PART';
    case 'dwell':
      return `${mode} · HOLD…`;
    default:
      return `${mode} · READY`;
  }
}
