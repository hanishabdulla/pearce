import * as THREE from 'three';
import { splitMeshIntoIslands } from './islands';

export type CadFormat = 'step' | 'iges' | 'brep';

interface OcctNode {
  name: string;
  meshes: number[];
  children: OcctNode[];
}

interface OcctMesh {
  name: string;
  color?: [number, number, number];
  brep_faces?: Array<{ first: number; last: number; color?: [number, number, number] | null }>;
  attributes: {
    position: { array: number[] };
    normal?: { array: number[] };
  };
  index: { array: number[] };
}

interface OcctResult {
  success: boolean;
  root: OcctNode;
  meshes: OcctMesh[];
}

let worker: Worker | null = null;
let nextReqId = 1;
const pending = new Map<
  number,
  { resolve: (res: OcctResult) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker('/occt/worker.js');
    worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: OcctResult; error?: string }>) => {
      const entry = pending.get(ev.data.id);
      if (!entry) return;
      pending.delete(ev.data.id);
      if (ev.data.ok && ev.data.result) {
        entry.resolve(ev.data.result);
      } else {
        entry.reject(new Error(ev.data.error ?? 'OpenCASCADE import failed'));
      }
    };
    worker.onerror = (err) => {
      for (const p of pending.values()) {
        p.reject(new Error(err.message || 'OpenCASCADE worker error'));
      }
      pending.clear();
    };
  }
  return worker;
}

function runOcct(format: CadFormat, buffer: ArrayBuffer): Promise<OcctResult> {
  const id = nextReqId++;
  const w = getWorker();
  const params = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.0018,
    angularDeflection: 0.32,
  };
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    // Transfer a copy so caller buffer stays safe if needed
    const copy = buffer.slice(0);
    w.postMessage({ id, format, buffer: copy, params }, [copy]);
  });
}

function buildGeometry(om: OcctMesh): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  const pos = new Float32Array(om.attributes.position.array);
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));

  if (om.attributes.normal && om.attributes.normal.array.length === pos.length) {
    geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(om.attributes.normal.array), 3));
  }

  const idx = om.index.array;
  const maxIdx = pos.length / 3;
  geom.setIndex(
    maxIdx > 65535
      ? new THREE.BufferAttribute(new Uint32Array(idx), 1)
      : new THREE.BufferAttribute(new Uint16Array(idx), 1),
  );

  if (!geom.attributes.normal) {
    geom.computeVertexNormals();
  }
  return geom;
}

export interface CadImportOutput {
  group: THREE.Group;
  brepFaceCount: number;
}

/**
 * Imports a real industrial STEP / IGES / BREP CAD file via local OpenCASCADE WASM,
 * preserving the full assembly hierarchy and true millimeter coordinates.
 */
export async function parseCadBuffer(
  format: CadFormat,
  buffer: ArrayBuffer,
  name: string,
): Promise<CadImportOutput> {
  const res = await runOcct(format, buffer);
  if (!res.success || !res.meshes || res.meshes.length === 0) {
    throw new Error(`OpenCASCADE could not tessellate ${name}`);
  }

  let brepFaceCount = 0;
  const builtMeshes: THREE.Mesh[] = res.meshes.map((om, idx) => {
    brepFaceCount += om.brep_faces?.length ?? 0;
    const geom = buildGeometry(om);
    const mesh = new THREE.Mesh(geom);
    mesh.name = om.name?.trim() || `SOLID ${String(idx + 1).padStart(2, '0')}`;
    return mesh;
  });

  // If the CAD file is a single compound solid (common in IGES / multi-body STEP),
  // split physically disconnected solids into separate parts for Explode & Inspect.
  if (builtMeshes.length === 1) {
    const split = splitMeshIntoIslands(builtMeshes[0], name);
    if (split) {
      return { group: split, brepFaceCount };
    }
  }

  // Reconstruct the exact STEP/IGES assembly hierarchy from res.root
  const used = new Set<number>();
  const buildNode = (node: OcctNode): THREE.Group => {
    const grp = new THREE.Group();
    if (node.name) grp.name = node.name.trim();

    for (const mIdx of node.meshes ?? []) {
      const m = builtMeshes[mIdx];
      if (!m) continue;
      if (used.has(mIdx)) {
        // Instanced/shared mesh in STEP assembly -> clone geometry share
        const clone = new THREE.Mesh(m.geometry);
        clone.name = m.name;
        grp.add(clone);
      } else {
        used.add(mIdx);
        grp.add(m);
      }
    }

    for (const child of node.children ?? []) {
      grp.add(buildNode(child));
    }
    return grp;
  };

  const rootGroup = res.root ? buildNode(res.root) : new THREE.Group();
  rootGroup.name = name;

  // Ensure any unreferenced meshes are still attached
  for (let i = 0; i < builtMeshes.length; i++) {
    if (!used.has(i)) {
      rootGroup.add(builtMeshes[i]);
    }
  }

  return { group: rootGroup, brepFaceCount };
}
