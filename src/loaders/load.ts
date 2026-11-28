import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { parseCadBuffer, type CadFormat } from './cad';
import { splitMeshIntoIslands } from './islands';
import type { ModelCatalogItem, ModelFormat } from '../types';

export const MODEL_CATALOG: ModelCatalogItem[] = [
  {
    id: 'mechanical-assembly-step',
    name: 'MECHANICAL ASSEMBLY',
    format: 'STEP',
    url: '/models/MechanicalAssembly.step',
    credit: 'STEP AP214 · OPENCASCADE',
  },
  {
    id: '2cylinder-engine',
    name: '2-CYLINDER ENGINE',
    format: 'GLB',
    url: '/models/2CylinderEngine.glb',
    credit: 'KHRONOS · CC-BY 4.0',
  },
  {
    id: 'ball-bearing-iges',
    name: 'BALL BEARING',
    format: 'IGES',
    url: '/models/BallBearing.iges',
    credit: 'IGES CAD · OPENCASCADE',
  },
  {
    id: 'link-rods-step',
    name: 'LINK RODS',
    format: 'STEP',
    url: '/models/LinkRods.step',
    credit: 'STEP CAD · OPENCASCADE',
  },
  {
    id: 'gearbox-assy',
    name: 'GEARBOX ASSEMBLY',
    format: 'GLB',
    url: '/models/GearboxAssy.glb',
    credit: 'KHRONOS · CC-BY 4.0',
  },
  {
    id: 'apollo-lm',
    name: 'APOLLO LUNAR MODULE',
    format: 'GLB',
    url: '/models/ApolloLunarModule.glb',
    credit: 'NASA 3D RESOURCES',
  },
  {
    id: 'ingenuity',
    name: 'INGENUITY HELICOPTER',
    format: 'GLB',
    url: '/models/IngenuityHelicopter.glb',
    credit: 'NASA 3D RESOURCES',
  },
];

export interface LoadedModelResult {
  root: THREE.Group;
  name: string;
  format: ModelFormat;
  triangleCount: number;
  brepFaceCount: number;
  /** Physical millimeters per normalized scene unit (for STEP/IGES/BREP real units) */
  mmPerUnit: number;
  hasRealUnits: boolean;
  /** Raw assembly envelope dimensions in mm (if hasRealUnits) */
  envelopeMm: [number, number, number];
}

function normalizeModel(
  raw: THREE.Object3D,
  name: string,
  format: ModelFormat,
  hasRealUnits: boolean,
  brepFaceCount = 0,
): LoadedModelResult {
  raw.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(raw);
  const center = box.getCenter(new THREE.Vector3());
  const rawSize = box.getSize(new THREE.Vector3());
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 1e-4);

  const wrapper = new THREE.Group();
  wrapper.name = name;

  const scale = 1.0 / radius;
  raw.position.sub(center).multiplyScalar(scale);
  raw.scale.multiplyScalar(scale);
  wrapper.add(raw);
  wrapper.updateMatrixWorld(true);

  let triangleCount = 0;
  wrapper.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const g = (obj as THREE.Mesh).geometry;
      if (g.index) {
        triangleCount += Math.round(g.index.count / 3);
      } else if (g.attributes.position) {
        triangleCount += Math.round(g.attributes.position.count / 3);
      }
    }
  });

  // For real CAD files (OCCT outputs millimeters), 1 normalized unit == `radius` mm.
  const mmPerUnit = hasRealUnits ? radius : 100;
  const envelopeMm: [number, number, number] = hasRealUnits
    ? [rawSize.x, rawSize.y, rawSize.z]
    : [rawSize.x * scale * 100, rawSize.y * scale * 100, rawSize.z * scale * 100];

  return {
    root: wrapper,
    name,
    format,
    triangleCount,
    brepFaceCount,
    mmPerUnit,
    hasRealUnits,
    envelopeMm,
  };
}

function createGLTFLoader(manager?: THREE.LoadingManager): GLTFLoader {
  const loader = new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

function extToCadFormat(ext: string): CadFormat | null {
  if (ext === 'step' || ext === 'stp') return 'step';
  if (ext === 'iges' || ext === 'igs') return 'iges';
  if (ext === 'brep' || ext === 'brp') return 'brep';
  return null;
}

function cadFormatToLabel(fmt: CadFormat): ModelFormat {
  if (fmt === 'step') return 'STEP';
  if (fmt === 'iges') return 'IGES';
  return 'BREP';
}

export async function loadModelFromUrl(url: string, name: string): Promise<LoadedModelResult> {
  const ext = url.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  const cadFmt = extToCadFormat(ext);

  if (cadFmt) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`);
    const buf = await resp.arrayBuffer();
    const { group, brepFaceCount } = await parseCadBuffer(cadFmt, buf, name);
    return normalizeModel(group, name, cadFormatToLabel(cadFmt), true, brepFaceCount);
  }

  const loader = createGLTFLoader();
  const gltf = await loader.loadAsync(url);
  return normalizeModel(gltf.scene, name, ext === 'gltf' ? 'GLTF' : 'GLB', false, 0);
}

export async function loadModelsFromFiles(files: FileList | File[]): Promise<LoadedModelResult> {
  const list = Array.from(files);
  if (list.length === 0) {
    throw new Error('No files provided.');
  }

  const primary =
    list.find((f) => /\.(step|stp|iges|igs|brep|brp|glb|gltf|stl|obj)$/i.test(f.name)) ?? list[0];
  const ext = primary.name.split('.').pop()?.toLowerCase() ?? '';
  const displayName = primary.name.replace(/\.[^.]+$/, '').toUpperCase();

  // Real industrial CAD formats via local OpenCASCADE WASM
  const cadFmt = extToCadFormat(ext);
  if (cadFmt) {
    const buf = await primary.arrayBuffer();
    const { group, brepFaceCount } = await parseCadBuffer(cadFmt, buf, displayName);
    return normalizeModel(group, displayName, cadFormatToLabel(cadFmt), true, brepFaceCount);
  }

  if (ext === 'glb') {
    const buf = await primary.arrayBuffer();
    const loader = createGLTFLoader();
    const gltf = await loader.parseAsync(buf, '');
    return normalizeModel(gltf.scene, displayName, 'GLB', false, 0);
  }

  if (ext === 'gltf') {
    const blobUrls = new Map<string, string>();
    for (const f of list) {
      const url = URL.createObjectURL(f);
      blobUrls.set(f.name, url);
      blobUrls.set(f.name.toLowerCase(), url);
    }

    const manager = new THREE.LoadingManager();
    manager.setURLModifier((reqUrl) => {
      const clean = decodeURIComponent(reqUrl.split('/').pop() ?? reqUrl);
      return blobUrls.get(clean) ?? blobUrls.get(clean.toLowerCase()) ?? reqUrl;
    });

    try {
      const loader = createGLTFLoader(manager);
      const gltf = await loader.loadAsync(blobUrls.get(primary.name)!);
      return normalizeModel(gltf.scene, displayName, 'GLTF', false, 0);
    } finally {
      for (const u of blobUrls.values()) {
        URL.revokeObjectURL(u);
      }
    }
  }

  if (ext === 'stl') {
    const buf = await primary.arrayBuffer();
    const stlLoader = new STLLoader();
    const rawGeom = stlLoader.parse(buf);
    const creased = toCreasedNormals(rawGeom, Math.PI / 6);
    rawGeom.dispose();
    const mesh = new THREE.Mesh(creased);
    mesh.name = displayName;
    const split = splitMeshIntoIslands(mesh, displayName);
    if (split) {
      return normalizeModel(split, displayName, 'STL', true, 0);
    }
    const group = new THREE.Group();
    group.add(mesh);
    return normalizeModel(group, displayName, 'STL', true, 0);
  }

  if (ext === 'obj') {
    const text = await primary.text();
    const objLoader = new OBJLoader();
    const obj = objLoader.parse(text);
    return normalizeModel(obj, displayName, 'OBJ', false, 0);
  }

  throw new Error(
    `Unsupported format .${ext} (use .step, .stp, .iges, .igs, .brep, .glb, .gltf, .stl, or .obj)`,
  );
}
