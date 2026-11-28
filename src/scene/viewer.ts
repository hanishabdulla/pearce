import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MonochromeMaterials, type StyledMeshRecord } from './materials';
import { AssemblyExploder, type AssemblyPart } from './explode';
import { SectionController } from './section';
import type { GestureFrame, InteractionMode, PartCallout, PartSummary, RenderMode, Vec2 } from '../types';

interface QuatSample {
  timeMs: number;
  quat: THREE.Quaternion;
  angAxis: THREE.Vector3;
  angVel: number;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 5.0;
const ROLLBACK_MS = 80;
const HISTORY_MS = 180;
const ROTATE_GAIN = 4.6; // radians per screen width
const SPEED_BOOST = 0.45;

export class ModelViewer {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private pmrem: THREE.PMREMGenerator;

  private materials: MonochromeMaterials;
  private exploder = new AssemblyExploder();
  private section = new SectionController();

  private pivot = new THREE.Group();
  private modelContainer = new THREE.Group();
  private currentRoot: THREE.Object3D | null = null;
  private styledRecords: StyledMeshRecord[] = [];
  private floorGrid: THREE.ShaderMaterial;

  // Transform state (pure quaternion — zero Euler gimbal lock)
  private targetQuat = new THREE.Quaternion();
  private targetPos = new THREE.Vector3(0, 0, 0);
  private targetScaleLog = 0; // log(scale)
  private currentScale = 1;

  // Angular velocity inertia & 150ms rollback history
  private inertiaAxis = new THREE.Vector3(0, 1, 0);
  private inertiaVel = 0; // rad / sec
  private quatHistory: QuatSample[] = [];
  private lastInteractMs = 0;
  private resetting = false;

  // Mode & inspection state
  private renderMode: RenderMode = 'solid';
  private interactionMode: InteractionMode = 'VIEW';
  private raycaster = new THREE.Raycaster();
  private hoveredPart: AssemblyPart | null = null;
  private grabbedPart: AssemblyPart | null = null;
  private pinnedPartId: number | null = null;
  private isolatedPartId: number | null = null;
  private mmPerUnit = 100;
  private hasRealUnits = false;

  // Mouse / pointer fallback state
  private mouseDragging = false;
  private mousePanning = false;
  private mouseGrabbingPart = false;
  private lastMouse: Vec2 = { x: 0, y: 0 };

  // Scratch vectors to avoid per-frame allocations
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.localClippingEnabled = true;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x040404);

    // 28° FOV product-shot camera
    this.camera = new THREE.PerspectiveCamera(28, window.innerWidth / window.innerHeight, 0.05, 100);
    this.camera.position.set(0, 0.35, 5.2);
    this.camera.lookAt(0, 0, 0);

    // Sculptural studio reflections via RoomEnvironment PMREM (background stays pure black)
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    const envTex = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = envTex;
    this.scene.environmentIntensity = 0.72;

    // Strong top-left key light + crisp cool-white back rim light
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.8);
    keyLight.position.set(-3.5, 4.5, 4.0);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 1.45);
    rimLight.position.set(3.8, 2.2, -4.5);
    this.scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xffffff, 0.45);
    fillLight.position.set(2.5, -2.0, 2.5);
    this.scene.add(fillLight);

    this.materials = new MonochromeMaterials(this.section.plane);
    this.materials.syncClipPlane(this.section.plane, false);

    // Whisper-faint radial-fading floor grid for spatial grounding
    this.floorGrid = this.createFloorGrid();
    const gridPlane = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), this.floorGrid);
    gridPlane.rotation.x = -Math.PI / 2;
    gridPlane.position.y = -1.25;
    gridPlane.raycast = () => {};
    this.scene.add(gridPlane);

    this.pivot.add(this.modelContainer);
    this.scene.add(this.pivot);
    this.scene.add(this.section.frameGroup);

    // Set a tasteful 3/4 initial presentation angle
    this.setDefaultOrientation();
    this.pivot.quaternion.copy(this.targetQuat);

    this.bindPointerFallback();
    window.addEventListener('resize', this.handleResize);
  }

  get currentRenderMode(): RenderMode {
    return this.renderMode;
  }

  get currentInteractionMode(): InteractionMode {
    return this.interactionMode;
  }

  get explodeFactor(): number {
    return this.exploder.factor;
  }

  get partCount(): number {
    return this.exploder.parts.length;
  }

  get sectionOffset(): number {
    return this.section.offset;
  }

  get sectionOffsetMm(): number {
    return this.section.offset * this.mmPerUnit;
  }

  get usesRealUnits(): boolean {
    return this.hasRealUnits;
  }

  get isIsolated(): boolean {
    return this.isolatedPartId !== null;
  }

  get hasHoveredPart(): boolean {
    return this.hoveredPart !== null;
  }

  private setDefaultOrientation(): void {
    const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -0.52);
    const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.24);
    this.targetQuat.copy(qPitch).multiply(qYaw).normalize();
  }

  private createFloorGrid(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xffffff) },
        uOpacity: { value: 0.085 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vWorldXZ;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldXZ = wp.xz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vWorldXZ;
        void main() {
          vec2 coord = vWorldXZ * 2.5;
          vec2 grid = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
          float line = 1.0 - min(min(grid.x, grid.y), 1.0);
          float dist = length(vWorldXZ);
          float fade = smoothstep(5.5, 0.8, dist);
          float a = line * fade * uOpacity;
          if (a < 0.002) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
      transparent: true,
      depthWrite: false,
    });
  }

  setModel(root: THREE.Object3D, mmPerUnit = 100, hasRealUnits = false): number {
    // Clean up previous model and any user-added 2D->3D parts
    if (this.modelContainer.children.length > 0) {
      this.modelContainer.clear();
      this.materials.disposeRecords(this.styledRecords);
      this.styledRecords = [];
    }

    this.hoveredPart = null;
    this.grabbedPart = null;
    this.pinnedPartId = null;
    this.isolatedPartId = null;
    this.mmPerUnit = mmPerUnit;
    this.hasRealUnits = hasRealUnits;

    this.currentRoot = root;
    this.modelContainer.add(root);
    this.styledRecords = this.materials.instrumentObject(root, this.renderMode);
    this.exploder.setup(root);

    this.resetView(true);
    this.refreshMaterialHighlights();
    return this.exploder.parts.length;
  }

  setModelFromObject(root: THREE.Object3D, name: string): number {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const scale = 1.0 / Math.max(sphere.radius, 1e-4);

    const wrapper = new THREE.Group();
    wrapper.name = name;
    root.position.sub(center).multiplyScalar(scale);
    root.scale.multiplyScalar(scale);
    wrapper.add(root);
    return this.setModel(wrapper, 100, false);
  }

  getPartSummaries(): PartSummary[] {
    return this.exploder.parts.map((p) => ({
      id: p.id,
      name: p.name,
      visible: p.object.visible,
      dimensions: this.formatDims(p.size),
    }));
  }

  togglePartVisibility(partId: number): void {
    const part = this.exploder.parts.find((p) => p.id === partId);
    if (!part) return;
    part.object.visible = !part.object.visible;
    this.isolatedPartId = null;
    this.refreshMaterialHighlights();
  }

  setPinnedPart(partId: number | null): void {
    this.pinnedPartId = partId;
    this.refreshMaterialHighlights();
  }

  toggleIsolateActivePart(): boolean {
    if (this.isolatedPartId !== null) {
      this.showAllParts();
      return false;
    }
    const active =
      this.grabbedPart ??
      this.hoveredPart ??
      (this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null
        : null);
    if (!active) return false;
    this.isolatedPartId = active.id;
    for (const p of this.exploder.parts) {
      p.object.visible = p.id === active.id;
    }
    this.refreshMaterialHighlights();
    return true;
  }

  showAllParts(): void {
    this.isolatedPartId = null;
    this.pinnedPartId = null;
    for (const p of this.exploder.parts) {
      p.object.visible = true;
    }
    this.refreshMaterialHighlights();
  }

  /**
   * Appends a newly generated 3D piece (e.g. from a 2D CAD diagram) directly into the
   * current assembly, styled in the active monochrome render mode and ready to pinch-drag.
   */
  addPartToAssembly(partRoot: THREE.Object3D, name: string, targetScale = 0.55): number {
    partRoot.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(partRoot);
    const rawCenter = rawBox.getCenter(new THREE.Vector3());
    const rawSphere = rawBox.getBoundingSphere(new THREE.Sphere());
    const scale = targetScale / Math.max(rawSphere.radius, 1e-4);

    const wrapper = new THREE.Group();
    wrapper.name = name;
    partRoot.position.sub(rawCenter).multiplyScalar(scale);
    partRoot.scale.multiplyScalar(scale);
    wrapper.add(partRoot);

    // Place cleanly alongside the existing assembly so it's immediately visible to grab & fit
    const existingCount = this.exploder.parts.length;
    const offsetAngle = (existingCount % 6) * 0.55;
    wrapper.position.set(
      0.85 * Math.cos(offsetAngle),
      0.15 * Math.sin(offsetAngle),
      0.25 * Math.sin(offsetAngle),
    );

    this.modelContainer.add(wrapper);
    const newRecords = this.materials.instrumentObject(wrapper, this.renderMode);
    this.styledRecords.push(...newRecords);

    const added = this.exploder.addPart(wrapper, name);
    this.pinnedPartId = added.id;
    this.isolatedPartId = null;
    this.lastInteractMs = performance.now();
    this.refreshMaterialHighlights();
    return added.id;
  }

  rotatePinnedPart(axis: 'x' | 'y' | 'z', radians: number): void {
    const part =
      this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId)
        : null;
    if (!part) return;
    part.object.rotation[axis] += radians;
    this.lastInteractMs = performance.now();
  }

  scalePinnedPart(factor: number): void {
    const part =
      this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId)
        : null;
    if (!part) return;
    const next = Math.max(0.15, Math.min(4, part.object.scale.x * factor));
    part.object.scale.setScalar(next);
    this.lastInteractMs = performance.now();
  }

  removePinnedPart(): boolean {
    if (this.pinnedPartId === null) return false;
    const removed = this.exploder.removePart(this.pinnedPartId);
    if (!removed) return false;

    const removedMeshes = new Set(removed.meshes);
    const keep: StyledMeshRecord[] = [];
    const drop: StyledMeshRecord[] = [];
    for (const rec of this.styledRecords) {
      if (removedMeshes.has(rec.mesh)) drop.push(rec);
      else keep.push(rec);
    }
    this.styledRecords = keep;
    this.materials.disposeRecords(drop);
    removed.object.parent?.remove(removed.object);
    this.pinnedPartId = null;
    this.hoveredPart = null;
    this.grabbedPart = null;
    this.refreshMaterialHighlights();
    return true;
  }

  private formatDims(size: THREE.Vector3): string {
    const sx = size.x * this.mmPerUnit;
    const sy = size.y * this.mmPerUnit;
    const sz = size.z * this.mmPerUnit;
    const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
    const unit = this.hasRealUnits ? 'MM' : 'U';
    return `${fmt(sx)}×${fmt(sy)}×${fmt(sz)} ${unit}`;
  }

  setRenderMode(mode: RenderMode): void {
    this.renderMode = mode;
    const isPaper = mode === 'paper';
    this.scene.background = new THREE.Color(isPaper ? 0xf4f4f2 : 0x040404);
    this.floorGrid.uniforms.uColor.value.setHex(isPaper ? 0x0b0b0b : 0xffffff);
    this.floorGrid.uniforms.uOpacity.value = isPaper ? 0.095 : 0.075;
    this.section.setPaperTheme(isPaper);
    document.body.classList.toggle('theme-paper', isPaper);
    this.refreshMaterialHighlights();
  }

  setInteractionMode(mode: InteractionMode): void {
    this.interactionMode = mode;
    const secActive = mode === 'SECTION';
    this.section.setActive(secActive);
    this.materials.syncClipPlane(this.section.plane, secActive);
    if (mode !== 'INSPECT') {
      this.hoveredPart = null;
      this.grabbedPart = null;
    }
    this.refreshMaterialHighlights();
  }

  cycleInteractionMode(): InteractionMode {
    const order: InteractionMode[] = ['VIEW', 'SECTION', 'INSPECT'];
    const next = order[(order.indexOf(this.interactionMode) + 1) % order.length];
    this.setInteractionMode(next);
    return next;
  }

  toggleExplode(): void {
    this.exploder.toggle();
    this.lastInteractMs = performance.now();
  }

  resetView(immediate = false): void {
    this.setDefaultOrientation();
    this.targetPos.set(0, 0, 0);
    this.targetScaleLog = 0;
    this.inertiaVel = 0;
    this.quatHistory = [];
    this.exploder.resetAll();
    this.section.reset();
    this.hoveredPart = null;
    this.grabbedPart = null;
    this.pinnedPartId = null;
    this.isolatedPartId = null;
    for (const p of this.exploder.parts) {
      p.object.visible = true;
    }
    this.refreshMaterialHighlights();

    if (immediate) {
      this.pivot.quaternion.copy(this.targetQuat);
      this.pivot.position.copy(this.targetPos);
      this.currentScale = 1;
      this.pivot.scale.setScalar(1);
      this.resetting = false;
    } else {
      this.resetting = true;
    }
  }

  applyGestureFrame(g: GestureFrame, nowMs: number, dt: number): void {
    if (g.action !== 'idle') {
      this.lastInteractMs = nowMs;
      this.resetting = false;
    }

    // 1. Clutch engage -> stop inertia & start history window
    if (g.clutchStarted) {
      this.inertiaVel = 0;
      this.quatHistory = [
        {
          timeMs: nowMs,
          quat: this.targetQuat.clone(),
          angAxis: new THREE.Vector3(0, 1, 0),
          angVel: 0,
        },
      ];
    }

    // 2. Single-hand trackball rotation (quaternion, zero gimbal lock)
    if (g.rotateDelta && !g.settling) {
      const dx = g.rotateDelta.x;
      const dy = g.rotateDelta.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1e-5) {
        const axis = this.tmpVecA.set(dy, dx, 0).normalize().applyQuaternion(this.camera.quaternion);
        const angle = ROTATE_GAIN * dist * (1 + SPEED_BOOST * Math.min(g.rotateSpeed, 2.5));
        this.tmpQuat.setFromAxisAngle(axis, angle);
        this.targetQuat.premultiply(this.tmpQuat).normalize();
        this.pivot.quaternion.copy(this.targetQuat);

        const angVel = Math.min(angle / Math.max(dt, 1 / 120), 8.0);
        this.quatHistory.push({
          timeMs: nowMs,
          quat: this.targetQuat.clone(),
          angAxis: axis.clone(),
          angVel,
        });
        // Prune old history beyond HISTORY_MS
        while (this.quatHistory.length > 2 && nowMs - this.quatHistory[0].timeMs > HISTORY_MS) {
          this.quatHistory.shift();
        }
      }
    }

    // 3. Clutch release -> rollback ~80ms to cancel finger-opening jerk + carry angular inertia
    if (g.clutchReleased) {
      const targetTime = nowMs - ROLLBACK_MS;
      let chosen: QuatSample | null = null;
      for (let i = this.quatHistory.length - 1; i >= 0; i--) {
        if (this.quatHistory[i].timeMs <= targetTime) {
          chosen = this.quatHistory[i];
          break;
        }
      }
      if (chosen) {
        this.targetQuat.copy(chosen.quat);
        this.pivot.quaternion.copy(chosen.quat);
        if (chosen.angVel > 0.25) {
          this.inertiaAxis.copy(chosen.angAxis);
          this.inertiaVel = Math.min(chosen.angVel * 0.72, 5.5);
        }
      }
      this.quatHistory = [];
    }

    // 4. Two-hand pinch -> scale (log space) + pan + roll
    if (g.twoHand) {
      this.inertiaVel = 0;
      const nextLog = this.targetScaleLog + Math.log(g.twoHand.scaleFactor);
      this.targetScaleLog = Math.max(Math.log(MIN_SCALE), Math.min(Math.log(MAX_SCALE), nextLog));

      // Pan in camera plane
      const panScale = 2.6;
      const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
      this.targetPos.addScaledVector(right, g.twoHand.panDelta.x * panScale);
      this.targetPos.addScaledVector(up, -g.twoHand.panDelta.y * panScale);
      this.targetPos.x = Math.max(-1.8, Math.min(1.8, this.targetPos.x));
      this.targetPos.y = Math.max(-1.2, Math.min(1.2, this.targetPos.y));

      // Roll about camera forward axis
      if (Math.abs(g.twoHand.rollDelta) > 1e-4) {
        const fwd = this.tmpVecA.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
        this.tmpQuat.setFromAxisAngle(fwd, -g.twoHand.rollDelta);
        this.targetQuat.premultiply(this.tmpQuat).normalize();
        this.pivot.quaternion.copy(this.targetQuat);
      }
    }

    // 5. Two-hand fists -> explode assembly
    if (g.explodeDelta !== null) {
      this.exploder.addDelta(g.explodeDelta);
    }

    // 6. SECTION mode -> absolute height laser slice
    if (this.interactionMode === 'SECTION' && g.pointer) {
      this.section.setNormalizedHeight(g.pointer.y);
    }

    // 7. INSPECT mode -> raycast hover & pinch pull-out extraction
    if (this.interactionMode === 'INSPECT') {
      if (g.inspectGrabbing) {
        if (!this.grabbedPart && this.hoveredPart) {
          this.grabbedPart = this.hoveredPart;
        }
        if (this.grabbedPart && g.inspectGrabDelta) {
          this.dragPartByScreenDelta(this.grabbedPart, g.inspectGrabDelta.x, g.inspectGrabDelta.y);
        }
      } else {
        this.grabbedPart = null;
        if (g.pointer) {
          this.pickPartAt(g.pointer.x, g.pointer.y);
        } else {
          if (this.hoveredPart !== null) {
            this.hoveredPart = null;
            this.refreshMaterialHighlights();
          }
        }
      }
    }
  }

  private dragPartByScreenDelta(part: AssemblyPart, dx: number, dy: number): void {
    // Convert screen delta to world space at the camera-to-origin depth
    const dist = this.camera.position.distanceTo(this.pivot.position);
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const viewHeight = 2 * Math.tan(vFov / 2) * dist;
    const viewWidth = viewHeight * this.camera.aspect;

    const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const worldDelta = new THREE.Vector3()
      .addScaledVector(right, dx * viewWidth)
      .addScaledVector(up, -dy * viewHeight);
    this.exploder.dragPartWorld(part, worldDelta);
  }

  private pickPartAt(normX: number, normY: number): void {
    if (!this.currentRoot) return;
    const ndc = new THREE.Vector2(normX * 2 - 1, -(normY * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObject(this.modelContainer, true);

    let hitPart: AssemblyPart | null = null;
    for (const hit of hits) {
      if ((hit.object as THREE.Mesh).isMesh && hit.object.visible) {
        const p = this.exploder.meshToPart.get(hit.object as THREE.Mesh);
        if (p && p.object.visible) {
          hitPart = p;
          break;
        }
      }
    }

    if (hitPart !== this.hoveredPart) {
      this.hoveredPart = hitPart;
      this.refreshMaterialHighlights();
    }
  }

  private refreshMaterialHighlights(): void {
    const pinned =
      this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null
        : null;
    const focus = this.grabbedPart ?? this.hoveredPart ?? pinned;
    const set = focus && this.isolatedPartId === null ? new Set(focus.meshes) : null;
    this.materials.applyRenderMode(
      this.styledRecords,
      this.renderMode,
      set,
      this.section.isActive,
    );
  }

  /**
   * Computes projected screen callout for the hovered/grabbed part in INSPECT mode.
   */
  getActivePartCallout(): PartCallout | null {
    const pinned =
      this.pinnedPartId !== null
        ? this.exploder.parts.find((p) => p.id === this.pinnedPartId) ?? null
        : null;
    const part = this.grabbedPart ?? this.hoveredPart ?? pinned;
    if (!part || !part.object.visible) return null;

    const box = new THREE.Box3();
    for (const m of part.meshes) {
      box.expandByObject(m);
    }
    const center = box.getCenter(new THREE.Vector3());
    const projected = center.project(this.camera);
    if (projected.z > 1) return null;

    const sx = (projected.x + 1) * 0.5;
    const sy = (1 - projected.y) * 0.5;
    const dims = this.formatDims(part.size);

    return {
      name: part.name,
      dimensions: dims,
      anchorScreen: { x: sx, y: sy },
      grabbed: this.grabbedPart === part,
    };
  }

  render(nowMs: number, dt: number, activeHands: number): void {
    // 1. Decay angular inertia
    if (this.inertiaVel > 0.002 && !this.mouseDragging && !this.resetting) {
      this.tmpQuat.setFromAxisAngle(this.inertiaAxis, this.inertiaVel * dt);
      this.targetQuat.premultiply(this.tmpQuat).normalize();
      this.pivot.quaternion.copy(this.targetQuat);
      this.inertiaVel *= Math.exp(-4.0 * dt);
    } else if (this.inertiaVel <= 0.002) {
      this.inertiaVel = 0;
    }

    // 2. Smooth reset spring or gentle idle turntable after 5s with no hands
    if (this.resetting) {
      const a = 1 - Math.exp(-8 * dt);
      this.pivot.quaternion.slerp(this.targetQuat, a);
      if (this.pivot.quaternion.angleTo(this.targetQuat) < 0.003) {
        this.pivot.quaternion.copy(this.targetQuat);
        this.resetting = false;
      }
    } else if (activeHands === 0 && !this.mouseDragging && nowMs - this.lastInteractMs > 5000) {
      this.tmpQuat.setFromAxisAngle(this.tmpVecA.set(0, 1, 0), 0.16 * dt);
      this.targetQuat.premultiply(this.tmpQuat).normalize();
      this.pivot.quaternion.copy(this.targetQuat);
    }

    // 3. Smooth position and log-space scale
    const posAlpha = 1 - Math.exp(-14 * dt);
    this.pivot.position.lerp(this.targetPos, posAlpha);
    const desiredScale = Math.exp(this.targetScaleLog);
    this.currentScale += (desiredScale - this.currentScale) * posAlpha;
    this.pivot.scale.setScalar(this.currentScale);

    // 4. Update explode spring + section plane
    this.exploder.update(dt);
    this.section.update(dt);
    if (this.section.isActive) {
      this.materials.syncClipPlane(this.section.plane, true);
    }

    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------------
  // Mouse / trackpad fallback (non-negotiable for live demos & testing)
  // ------------------------------------------------------------------
  private bindPointerFallback(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      this.canvas.setPointerCapture(e.pointerId);
      this.lastInteractMs = performance.now();
      this.resetting = false;
      this.inertiaVel = 0;
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      this.lastMouse = { x: nx, y: ny };

      if (this.interactionMode === 'INSPECT' && e.button === 0 && !e.shiftKey) {
        this.pickPartAt(nx, ny);
        if (this.hoveredPart) {
          this.grabbedPart = this.hoveredPart;
          this.mouseGrabbingPart = true;
          this.refreshMaterialHighlights();
          return;
        }
      }

      this.mouseDragging = true;
      this.mousePanning = e.button === 2 || e.shiftKey;
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      const dx = nx - this.lastMouse.x;
      const dy = ny - this.lastMouse.y;
      this.lastMouse = { x: nx, y: ny };

      if (this.mouseGrabbingPart && this.grabbedPart) {
        this.lastInteractMs = performance.now();
        this.dragPartByScreenDelta(this.grabbedPart, dx, dy);
        return;
      }

      if (this.mouseDragging) {
        this.lastInteractMs = performance.now();
        if (this.mousePanning) {
          const right = this.tmpVecA.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
          const up = this.tmpVecB.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
          this.targetPos.addScaledVector(right, dx * 2.6);
          this.targetPos.addScaledVector(up, -dy * 2.6);
        } else {
          const dist = Math.hypot(dx, dy);
          if (dist > 1e-5) {
            const axis = this.tmpVecA.set(dy, dx, 0).normalize().applyQuaternion(this.camera.quaternion);
            this.tmpQuat.setFromAxisAngle(axis, dist * 4.2);
            this.targetQuat.premultiply(this.tmpQuat).normalize();
            this.pivot.quaternion.copy(this.targetQuat);
          }
        }
        return;
      }

      if (this.interactionMode === 'INSPECT') {
        this.pickPartAt(nx, ny);
      } else if (this.interactionMode === 'SECTION' && e.altKey) {
        this.section.setNormalizedHeight(ny);
      }
    });

    const releasePointer = () => {
      this.mouseDragging = false;
      this.mousePanning = false;
      if (this.mouseGrabbingPart) {
        this.mouseGrabbingPart = false;
        this.grabbedPart = null;
        this.refreshMaterialHighlights();
      }
    };
    this.canvas.addEventListener('pointerup', releasePointer);
    this.canvas.addEventListener('pointercancel', releasePointer);
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.lastInteractMs = performance.now();
        if (this.interactionMode === 'SECTION' && e.shiftKey) {
          const next = 0.5 - (this.section.offset - Math.sign(e.deltaY) * 0.08) / 2.25;
          this.section.setNormalizedHeight(next);
          return;
        }
        const delta = -e.deltaY * 0.0012;
        this.targetScaleLog = Math.max(
          Math.log(MIN_SCALE),
          Math.min(Math.log(MAX_SCALE), this.targetScaleLog + delta),
        );
      },
      { passive: false },
    );
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  };
}
