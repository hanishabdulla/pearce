import * as THREE from 'three';

export interface AssemblyPart {
  id: number;
  name: string;
  object: THREE.Object3D;
  meshes: THREE.Mesh[];
  basePosition: THREE.Vector3;
  /** Outward radial direction in object's parent local space */
  explodeOffset: THREE.Vector3;
  /** User-dragged pull-out offset in parent local space (INSPECT mode) */
  pullOffset: THREE.Vector3;
  pullTarget: THREE.Vector3;
  /** Normalized bounding box dimensions for callout display */
  size: THREE.Vector3;
}

function collectRealMeshes(node: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  node.traverse((obj) => {
    if (
      (obj as THREE.Mesh).isMesh &&
      obj.name !== '__pearce_cap' &&
      obj.name !== '__pearce_edges'
    ) {
      out.push(obj as THREE.Mesh);
    }
  });
  return out;
}

function hasAnyRealMesh(node: THREE.Object3D): boolean {
  let found = false;
  node.traverse((obj) => {
    if (
      !found &&
      (obj as THREE.Mesh).isMesh &&
      obj.name !== '__pearce_cap' &&
      obj.name !== '__pearce_edges'
    ) {
      found = true;
    }
  });
  return found;
}

function cleanPartName(raw: string, index: number): string {
  const trimmed = raw.trim().replace(/^_+/, '').replace(/[_-]+/g, ' ');
  if (!trimmed || trimmed.toLowerCase() === 'mesh' || trimmed.toLowerCase() === 'object') {
    return `PART ${String(index + 1).padStart(2, '0')}`;
  }
  return trimmed.slice(0, 28).toUpperCase();
}

export class AssemblyExploder {
  parts: AssemblyPart[] = [];
  meshToPart = new Map<THREE.Mesh, AssemblyPart>();

  private currentFactor = 0;
  private targetFactor = 0;
  private velocity = 0;

  get factor(): number {
    return this.currentFactor;
  }

  get target(): number {
    return this.targetFactor;
  }

  setup(root: THREE.Object3D): AssemblyPart[] {
    this.parts = [];
    this.meshToPart.clear();
    this.currentFactor = 0;
    this.targetFactor = 0;
    this.velocity = 0;

    root.updateMatrixWorld(true);

    // Walk down single-child wrapper chains until we find a meaningful branching node
    let cursor: THREE.Object3D = root;
    for (let depth = 0; depth < 8; depth++) {
      const meaningfulChildren = cursor.children.filter(
        (c) => c.name !== '__pearce_cap' && c.name !== '__pearce_edges' && hasAnyRealMesh(c),
      );
      if (meaningfulChildren.length === 1) {
        cursor = meaningfulChildren[0];
      } else {
        break;
      }
    }

    let candidateNodes = cursor.children.filter(
      (c) => c.name !== '__pearce_cap' && c.name !== '__pearce_edges' && hasAnyRealMesh(c),
    );

    // If top-level only has 2-3 giant sub-assemblies with many children inside, descend one level for richer explode
    if (candidateNodes.length > 0 && candidateNodes.length <= 3) {
      const expanded: THREE.Object3D[] = [];
      for (const n of candidateNodes) {
        const sub = n.children.filter(
          (c) => c.name !== '__pearce_cap' && c.name !== '__pearce_edges' && hasAnyRealMesh(c),
        );
        if (sub.length >= 2) {
          expanded.push(...sub);
        } else {
          expanded.push(n);
        }
      }
      if (expanded.length > candidateNodes.length) {
        candidateNodes = expanded;
      }
    }

    // Fallback: collect all meshes directly
    if (candidateNodes.length <= 1) {
      const allMeshes = collectRealMeshes(root);
      candidateNodes = allMeshes;
    }

    // Compute overall assembly bounding box in world space
    const rootBox = new THREE.Box3().setFromObject(root);
    const rootCenter = rootBox.getCenter(new THREE.Vector3());
    const rootSize = rootBox.getSize(new THREE.Vector3());
    const rootRadius = Math.max(rootSize.length() * 0.5, 0.01);

    const invParent = new THREE.Matrix4();
    const worldDir = new THREE.Vector3();
    const localDir = new THREE.Vector3();

    candidateNodes.forEach((node, idx) => {
      const meshes = collectRealMeshes(node);
      if (meshes.length === 0) return;

      const box = new THREE.Box3();
      for (const m of meshes) {
        box.expandByObject(m);
      }
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());

      // Radial direction from assembly center outward
      worldDir.subVectors(center, rootCenter);
      const dist = worldDir.length();
      if (dist < 1e-4) {
        // Spread concentric center parts along deterministic golden-angle directions
        const theta = idx * 2.39996323;
        worldDir.set(Math.cos(theta) * 0.4, (idx % 2 === 0 ? 1 : -1) * 0.35, Math.sin(theta) * 0.4);
      } else {
        const weight = 0.45 + (dist / rootRadius) * 0.95;
        worldDir.normalize().multiplyScalar(weight * rootRadius * 0.85);
      }

      // Transform world explode displacement into node's parent local space
      if (node.parent) {
        node.parent.updateMatrixWorld(true);
        invParent.copy(node.parent.matrixWorld).invert();
        localDir.copy(worldDir).transformDirection(invParent);
        // Scale displacement by inverse parent world scale
        const parentScale = new THREE.Vector3();
        node.parent.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), parentScale);
        const avgScale = Math.max((Math.abs(parentScale.x) + Math.abs(parentScale.y) + Math.abs(parentScale.z)) / 3, 1e-4);
        localDir.multiplyScalar(worldDir.length() / avgScale);
      } else {
        localDir.copy(worldDir);
      }

      const part: AssemblyPart = {
        id: idx,
        name: cleanPartName(node.name || meshes[0].name, idx),
        object: node,
        meshes,
        basePosition: node.position.clone(),
        explodeOffset: localDir.clone(),
        pullOffset: new THREE.Vector3(),
        pullTarget: new THREE.Vector3(),
        size,
      };

      this.parts.push(part);
      for (const m of meshes) {
        this.meshToPart.set(m, part);
      }
    });

    return this.parts;
  }

  setTarget(factor: number): void {
    const clamped = Math.max(0, Math.min(1, factor));
    this.targetFactor = clamped < 0.04 ? 0 : clamped;
  }

  addDelta(delta: number): void {
    this.setTarget(this.targetFactor + delta);
  }

  toggle(): void {
    this.setTarget(this.targetFactor > 0.2 ? 0 : 0.72);
  }

  /**
   * Translates a grabbed part by a world-space delta vector.
   */
  dragPartWorld(part: AssemblyPart, worldDelta: THREE.Vector3): void {
    const parent = part.object.parent;
    if (!parent) {
      part.pullTarget.add(worldDelta);
      return;
    }
    parent.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert();
    // Apply upper-left 3x3 linear part of inverse parent matrix (handles rotation + scale)
    const localDelta = worldDelta.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(inv));
    part.pullTarget.add(localDelta);
  }

  resetAll(): void {
    this.targetFactor = 0;
    for (const part of this.parts) {
      part.pullTarget.set(0, 0, 0);
    }
  }

  /**
   * Dynamically registers a newly synthesized 3D piece into the current assembly
   * so it participates in Explode, Inspect raycasting, and hand pull-out.
   */
  addPart(node: THREE.Object3D, name: string): AssemblyPart {
    node.updateMatrixWorld(true);
    const meshes = collectRealMeshes(node);
    const box = new THREE.Box3();
    for (const m of meshes) box.expandByObject(m);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());

    const nextId = this.parts.reduce((m, p) => Math.max(m, p.id), -1) + 1;
    const explodeOffset = center.length() > 0.05 ? center.clone().normalize().multiplyScalar(0.55) : new THREE.Vector3(0.55, 0.2, 0);

    const part: AssemblyPart = {
      id: nextId,
      name: cleanPartName(name, nextId),
      object: node,
      meshes,
      basePosition: node.position.clone(),
      explodeOffset,
      pullOffset: new THREE.Vector3(),
      pullTarget: new THREE.Vector3(),
      size,
    };

    this.parts.push(part);
    for (const m of meshes) {
      this.meshToPart.set(m, part);
    }
    return part;
  }

  removePart(partId: number): AssemblyPart | null {
    const idx = this.parts.findIndex((p) => p.id === partId);
    if (idx === -1) return null;
    const [removed] = this.parts.splice(idx, 1);
    for (const m of removed.meshes) {
      this.meshToPart.delete(m);
    }
    return removed;
  }

  update(dt: number): void {
    // Critically damped spring for explode factor
    const stiffness = 120;
    const damping = 2 * Math.sqrt(stiffness);
    const force = (this.targetFactor - this.currentFactor) * stiffness - this.velocity * damping;
    this.velocity += force * dt;
    this.currentFactor += this.velocity * dt;
    if (Math.abs(this.targetFactor - this.currentFactor) < 0.0005 && Math.abs(this.velocity) < 0.0005) {
      this.currentFactor = this.targetFactor;
      this.velocity = 0;
    }

    const pullAlpha = 1 - Math.exp(-16 * dt);
    for (const part of this.parts) {
      part.pullOffset.lerp(part.pullTarget, pullAlpha);
      part.object.position
        .copy(part.basePosition)
        .addScaledVector(part.explodeOffset, this.currentFactor)
        .add(part.pullOffset);
    }
  }
}
