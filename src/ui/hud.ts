import { PINCH_ENGAGE_RATIO, PINCH_RELEASE_RATIO } from '../gestures/pose';
import type { GestureFrame, PartCallout, TrackedHand, TrackingSnapshot } from '../types';

/**
 * Pure monochrome abstract 2D HUD overlay.
 * NEVER renders video, face, or a hand skeleton — only minimal geometric cursors,
 * continuous pinch rings, hairline connectors, dwell rings, and CAD callouts.
 */
export class HudRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private width = 1;
  private height = 1;

  private edgeLeft: HTMLElement;
  private edgeRight: HTMLElement;
  private edgeTop: HTMLElement;
  private edgeBottom: HTMLElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D HUD canvas context unavailable');
    this.ctx = ctx;

    this.edgeLeft = document.getElementById('edge-left')!;
    this.edgeRight = document.getElementById('edge-right')!;
    this.edgeTop = document.getElementById('edge-top')!;
    this.edgeBottom = document.getElementById('edge-bottom')!;

    this.resize();
    window.addEventListener('resize', this.resize);
  }

  private resize = (): void => {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
  };

  render(
    snapshot: TrackingSnapshot,
    gesture: GestureFrame,
    callout: PartCallout | null,
    isPaperTheme: boolean,
  ): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const fg = isPaperTheme ? '11, 11, 11' : '245, 245, 245';
    const bg = isPaperTheme ? '244, 244, 242' : '6, 6, 6';

    // Update subtle edge-proximity frame warnings
    this.edgeLeft.style.opacity = String(snapshot.edges.left.toFixed(2));
    this.edgeRight.style.opacity = String(snapshot.edges.right.toFixed(2));
    this.edgeTop.style.opacity = String(snapshot.edges.top.toFixed(2));
    this.edgeBottom.style.opacity = String(snapshot.edges.bottom.toFixed(2));

    // 1. Two-hand hairline connector + live readout (scale or explode)
    if (gesture.connector) {
      const ax = gesture.connector.a.x * this.width;
      const ay = gesture.connector.a.y * this.height;
      const bx = gesture.connector.b.x * this.width;
      const by = gesture.connector.b.y * this.height;

      ctx.save();
      ctx.strokeStyle = `rgba(${fg}, 0.55)`;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);

      // Live centered metric pill
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const label = gesture.connector.label;
      const tw = ctx.measureText(label).width;
      const padX = 8;
      const pillH = 20;

      ctx.fillStyle = `rgba(${bg}, 0.88)`;
      ctx.strokeStyle = `rgba(${fg}, 0.5)`;
      ctx.lineWidth = 1;
      ctx.fillRect(mx - tw / 2 - padX, my - pillH / 2, tw + padX * 2, pillH);
      ctx.strokeRect(mx - tw / 2 - padX, my - pillH / 2, tw + padX * 2, pillH);

      ctx.fillStyle = `rgba(${fg}, 0.96)`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my + 0.5);
      ctx.restore();
    }

    // 2. Per-hand abstract geometric glyph (never a hand skeleton)
    for (const hand of snapshot.hands) {
      this.drawHandGlyph(ctx, hand, fg);
    }

    // 3. Open-palm dwell progress arc
    if (gesture.dwell && gesture.dwell.progress > 0.04) {
      const cx = gesture.dwell.anchor.x * this.width;
      const cy = gesture.dwell.anchor.y * this.height;
      const r = 24;
      const start = -Math.PI / 2;
      const end = start + Math.PI * 2 * gesture.dwell.progress;

      ctx.save();
      ctx.strokeStyle = `rgba(${fg}, 0.92)`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.stroke();

      ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = `rgba(${fg}, 0.82)`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(gesture.dwell.kind === 'reset' ? 'RESET VIEW' : 'SWITCH MODE', cx, cy + r + 8);
      ctx.restore();
    }

    // 4. INSPECT part technical leader-line callout
    if (callout) {
      this.drawPartCallout(ctx, callout, fg, bg);
    }
  }

  private drawHandGlyph(ctx: CanvasRenderingContext2D, hand: TrackedHand, fg: string): void {
    const x = hand.x * this.width;
    const y = hand.y * this.height;
    const a = hand.alpha;
    if (a <= 0.01) return;

    ctx.save();

    if (hand.pose === 'point') {
      // + Precision CAD crosshair
      const s = 11;
      const gap = 4;
      ctx.strokeStyle = `rgba(${fg}, ${(0.9 * a).toFixed(3)})`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(x - s, y);
      ctx.lineTo(x - gap, y);
      ctx.moveTo(x + gap, y);
      ctx.lineTo(x + s, y);
      ctx.moveTo(x, y - s);
      ctx.lineTo(x, y - gap);
      ctx.moveTo(x, y + gap);
      ctx.lineTo(x, y + s);
      ctx.stroke();

      ctx.fillStyle = `rgba(${fg}, ${(0.95 * a).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (hand.pose === 'fist') {
      // ■ Solid square for explode fist
      const half = 6;
      ctx.fillStyle = `rgba(${fg}, ${(0.92 * a).toFixed(3)})`;
      ctx.fillRect(x - half, y - half, half * 2, half * 2);

      ctx.strokeStyle = `rgba(${fg}, ${(0.35 * a).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.strokeRect(x - half - 5, y - half - 5, (half + 5) * 2, (half + 5) * 2);
    } else if (hand.pinching) {
      // ● Filled dot + tight lock ring when pinch clutch is engaged
      ctx.fillStyle = `rgba(${fg}, ${(0.98 * a).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, 5.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${fg}, ${(0.55 * a).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x, y, 10.5, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // ○ Open hand: outer ring radius responds continuously to pinchRatio so threshold is tangible
      const normApproach = Math.max(
        0,
        Math.min(1, (hand.pinchRatio - PINCH_ENGAGE_RATIO) / (1.05 - PINCH_ENGAGE_RATIO)),
      );
      const outerR = 8 + normApproach * 14;
      const approaching = hand.pinchRatio < PINCH_RELEASE_RATIO * 1.35;

      ctx.strokeStyle = `rgba(${fg}, ${((approaching ? 0.78 : 0.42) * a).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(x, y, outerR, 0, Math.PI * 2);
      ctx.stroke();

      // Inner threshold reference dot
      ctx.fillStyle = `rgba(${fg}, ${((approaching ? 0.85 : 0.35) * a).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawPartCallout(
    ctx: CanvasRenderingContext2D,
    callout: PartCallout,
    fg: string,
    bg: string,
  ): void {
    const ax = callout.anchorScreen.x * this.width;
    const ay = callout.anchorScreen.y * this.height;
    const dirX = ax > this.width * 0.65 ? -1 : 1;
    const kneeX = ax + dirX * 36;
    const kneeY = ay - 36;
    const endX = kneeX + dirX * 148;

    ctx.save();
    // Anchor dot
    ctx.fillStyle = `rgba(${fg}, 0.95)`;
    ctx.beginPath();
    ctx.arc(ax, ay, 3, 0, Math.PI * 2);
    ctx.fill();

    // Angled CAD leader line
    ctx.strokeStyle = `rgba(${fg}, 0.72)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(endX, kneeY);
    ctx.stroke();

    // Label block
    const textX = dirX > 0 ? kneeX + 6 : endX + 4;
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = `rgba(${bg}, 0.75)`;
    ctx.fillRect(textX - 4, kneeY - 20, 146, 17);
    ctx.fillStyle = `rgba(${fg}, 0.98)`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(callout.name, textX, kneeY - 5);

    ctx.font = '400 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = `rgba(${fg}, 0.6)`;
    ctx.textBaseline = 'top';
    const sub = callout.grabbed ? `${callout.dimensions} · EXTRACTING` : `${callout.dimensions} · PINCH TO PULL`;
    ctx.fillText(sub, textX, kneeY + 5);
    ctx.restore();
  }
}
