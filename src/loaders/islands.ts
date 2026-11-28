import * as THREE from 'three';

const MAX_ISLAND_SPLIT_TRIS = 65_000;
const MAX_ISLANDS = 48;

/**
 * Splits a single compound mesh (common in IGES, STEP compounds, and STLs)
 * into separate Three.js meshes by topological vertex connectivity (Union-Find).
 * Enables true per-part Explode and Inspect extraction even on single-mesh CAD files.
 */
export function splitMeshIntoIslands(mesh: THREE.Mesh, baseName: string): THREE.Group | null {
  const geom = mesh.geometry;
  const posAttr = geom.attributes.position as THREE.BufferAttribute | undefined;
  if (!posAttr) return null;

  const indexAttr = geom.index;
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  if (triCount < 8 || triCount > MAX_ISLAND_SPLIT_TRIS) return null;

  // Quantize vertex positions to weld coincident vertices across B-Rep face boundaries
  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb) return null;
  const diag = bb.getSize(new THREE.Vector3()).length();
  const invEps = diag > 0 ? 1e4 / diag : 1e4;

  const vertCount = posAttr.count;
  const canonicalOfVert = new Int32Array(vertCount);
  const keyToCanonical = new Map<string, number>();
  let uniqueCount = 0;

  for (let i = 0; i < vertCount; i++) {
    const qx = Math.round(posAttr.getX(i) * invEps);
    const qy = Math.round(posAttr.getY(i) * invEps);
    const qz = Math.round(posAttr.getZ(i) * invEps);
    const key = `${qx},${qy},${qz}`;
    let cid = keyToCanonical.get(key);
    if (cid === undefined) {
      cid = uniqueCount++;
      keyToCanonical.set(key, cid);
    }
    canonicalOfVert[i] = cid;
  }

  // Disjoint Set Union over canonical vertices
  const parent = new Int32Array(uniqueCount);
  for (let i = 0; i < uniqueCount; i++) parent[i] = i;

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };

  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
    const c0 = canonicalOfVert[i0];
    const c1 = canonicalOfVert[i1];
    const c2 = canonicalOfVert[i2];
    union(c0, c1);
    union(c1, c2);
  }

  // Group triangles by connected component root
  const buckets = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const root = find(canonicalOfVert[i0]);
    let arr = buckets.get(root);
    if (!arr) {
      arr = [];
      buckets.set(root, arr);
    }
    arr.push(t);
  }

  if (buckets.size <= 1 || buckets.size > MAX_ISLANDS) {
    return null;
  }

  // Sort islands largest-first so naming is stable and meaningful
  const sorted = Array.from(buckets.values()).sort((a, b) => b.length - a.length);
  const normAttr = geom.attributes.normal as THREE.BufferAttribute | undefined;

  const group = new THREE.Group();
  group.name = baseName;

  sorted.forEach((tris, idx) => {
    const positions = new Float32Array(tris.length * 9);
    const normals = normAttr ? new Float32Array(tris.length * 9) : null;

    let ptr = 0;
    for (let k = 0; k < tris.length; k++) {
      const t = tris[k];
      for (let corner = 0; corner < 3; corner++) {
        const vi = indexAttr ? indexAttr.getX(t * 3 + corner) : t * 3 + corner;
        positions[ptr] = posAttr.getX(vi);
        positions[ptr + 1] = posAttr.getY(vi);
        positions[ptr + 2] = posAttr.getZ(vi);
        if (normals && normAttr) {
          normals[ptr] = normAttr.getX(vi);
          normals[ptr + 1] = normAttr.getY(vi);
          normals[ptr + 2] = normAttr.getZ(vi);
        }
        ptr += 3;
      }
    }

    const subGeom = new THREE.BufferGeometry();
    subGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (normals) {
      subGeom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      subGeom.computeVertexNormals();
    }

    const subMesh = new THREE.Mesh(subGeom);
    subMesh.name = `SOLID ${String(idx + 1).padStart(2, '0')}`;
    group.add(subMesh);
  });

  geom.dispose();
  return group;
}
