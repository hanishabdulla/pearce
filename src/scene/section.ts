import * as THREE from 'three';

/**
 * Manages the horizontal/vertical CAD section plane and its minimal hairline frame.
 */
export class SectionController {
  readonly plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1.2);
  readonly frameGroup = new THREE.Group();

  private frameLine: THREE.LineLoop;
  private active = false;
  private targetOffset = 0.0;
  private currentOffset = 0.0;

  constructor() {
    const s = 1.22;
    const pts = [
      new THREE.Vector3(-s, 0, -s),
      new THREE.Vector3(s, 0, -s),
      new THREE.Vector3(s, 0, s),
      new THREE.Vector3(-s, 0, s),
    ];
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.55,
    });
    this.frameLine = new THREE.LineLoop(geom, mat);
    this.frameGroup.add(this.frameLine);

    // Subtle corner tick marks
    const tick = 0.14;
    const crossPts = [
      new THREE.Vector3(-s - tick, 0, 0),
      new THREE.Vector3(-s, 0, 0),
      new THREE.Vector3(s, 0, 0),
      new THREE.Vector3(s + tick, 0, 0),
    ];
    const tickGeom = new THREE.BufferGeometry().setFromPoints(crossPts);
    const tickMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.35,
    });
    this.frameGroup.add(new THREE.LineSegments(tickGeom, tickMat));
    this.frameGroup.visible = false;
  }

  get isActive(): boolean {
    return this.active;
  }

  get offset(): number {
    return this.currentOffset;
  }

  setActive(active: boolean): void {
    this.active = active;
    this.frameGroup.visible = active;
  }

  /**
   * Maps normalized screen Y [0..1] (top=0, bottom=1) to world Y slice [-1.15 .. +1.15].
   */
  setNormalizedHeight(normY: number): void {
    const clamped = Math.max(0, Math.min(1, normY));
    this.targetOffset = (0.5 - clamped) * 2.25;
  }

  setPaperTheme(isPaper: boolean): void {
    const col = isPaper ? 0x0b0b0b : 0xffffff;
    (this.frameLine.material as THREE.LineBasicMaterial).color.setHex(col);
    const ticks = this.frameGroup.children[1] as THREE.LineSegments | undefined;
    if (ticks) {
      (ticks.material as THREE.LineBasicMaterial).color.setHex(col);
    }
  }

  reset(): void {
    this.targetOffset = 0.05;
  }

  update(dt: number): void {
    const alpha = 1 - Math.exp(-14 * dt);
    this.currentOffset += (this.targetOffset - this.currentOffset) * alpha;
    // Plane equation: dot(normal, p) + constant >= 0 is kept.
    // With normal (0, -1, 0), keeping y <= currentOffset means -y + currentOffset >= 0 -> constant = currentOffset
    this.plane.normal.set(0, -1, 0);
    this.plane.constant = this.currentOffset;
    this.frameGroup.position.y = this.currentOffset;
  }
}
