import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ModelCatalogItem } from '../types';

export const MODEL_CATALOG: ModelCatalogItem[] = [
  {
    id: '2cylinder-engine',
    name: '2-CYLINDER ENGINE',
    subtitle: 'CAD ASSEMBLY',
    url: '/models/2CylinderEngine.glb',
    credit: 'KHRONOS · CC-BY 4.0',
  },
  {
    id: 'gearbox-assy',
    name: 'GEARBOX ASSEMBLY',
    subtitle: 'MECHANICAL CAD',
    url: '/models/GearboxAssy.glb',
    credit: 'KHRONOS · CC-BY 4.0',
  },
  {
    id: 'apollo-lm',
    name: 'APOLLO LUNAR MODULE',
    subtitle: 'NASA SPACECRAFT',
    url: '/models/ApolloLunarModule.glb',
    credit: 'NASA 3D RESOURCES',
  },
  {
    id: 'ingenuity',
    name: 'INGENUITY HELICOPTER',
    subtitle: 'NASA MARS ROTORCRAFT',
    url: '/models/IngenuityHelicopter.glb',
    credit: 'NASA 3D RESOURCES',
  },
];

export interface LoadedModelResult {
  root: THREE.Group;
  name: string;
  triangleCount: number;
}

function normalizeModel(raw: THREE.Object3D, name: string): LoadedModelResult {
  raw.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(raw);
  const center = box.getCenter(new THREE.Vector3());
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

  return { root: wrapper, name, triangleCount };
}

function createGLTFLoader(manager?: THREE.LoadingManager): GLTFLoader {
  const loader = new GLTFLoader(manager);
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

export async function loadModelFromUrl(url: string, name: string): Promise<LoadedModelResult> {
  const loader = createGLTFLoader();
  const gltf = await loader.loadAsync(url);
  return normalizeModel(gltf.scene, name);
}

export async function loadModelsFromFiles(files: FileList | File[]): Promise<LoadedModelResult> {
  const list = Array.from(files);
  if (list.length === 0) {
    throw new Error('No files provided.');
  }

  const primary =
    list.find((f) => /\.(glb|gltf|stl|obj)$/i.test(f.name)) ?? list[0];
  const ext = primary.name.split('.').pop()?.toLowerCase() ?? '';
  const displayName = primary.name.replace(/\.[^.]+$/, '').toUpperCase();

  if (ext === 'glb') {
    const buf = await primary.arrayBuffer();
    const loader = createGLTFLoader();
    const gltf = await loader.parseAsync(buf, '');
    return normalizeModel(gltf.scene, displayName);
  }

  if (ext === 'gltf') {
    // Support multi-file GLTF drops (buffers/textures via Object URL mapping)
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
      return normalizeModel(gltf.scene, displayName);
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
    const group = new THREE.Group();
    group.add(mesh);
    return normalizeModel(group, displayName);
  }

  if (ext === 'obj') {
    const text = await primary.text();
    const objLoader = new OBJLoader();
    const obj = objLoader.parse(text);
    return normalizeModel(obj, displayName);
  }

  throw new Error(`Unsupported file format: .${ext} (use .glb, .gltf, .stl, or .obj)`);
}
