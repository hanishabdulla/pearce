/**
 * Subtle 18–25ms WebAudio sine micro-ticks for non-visual haptic-style feedback
 * when manipulating 3D models without a visible camera feed.
 */
export class MicroSfx {
  private ctx: AudioContext | null = null;
  private enabled = true;

  get isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    if (this.enabled) {
      this.tick(680, 0.025, 0.018);
    }
    return this.enabled;
  }

  private ensureCtx(): AudioContext | null {
    if (!this.enabled) return null;
    if (!this.ctx && typeof AudioContext !== 'undefined') {
      this.ctx = new AudioContext();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private tick(freq: number, gainPeak: number, durationSec: number): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.005);
  }

  engage(): void {
    this.tick(760, 0.03, 0.02);
  }

  release(): void {
    this.tick(460, 0.022, 0.022);
  }

  modeSwitch(): void {
    this.tick(880, 0.032, 0.028);
  }

  reset(): void {
    this.tick(520, 0.028, 0.035);
  }
}
