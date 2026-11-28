import * as THREE from 'three';
import type { RenderMode } from '../types';

export interface StyledMeshRecord {
  mesh: THREE.Mesh;
  edges: THREE.LineSegments | null;
  capMesh: THREE.Mesh;
}

const MAX_EDGE_TRIANGLES = 180_000;

export class MonochromeMaterials {
  readonly clippingPlanes: THREE.Plane[];

  readonly solidMat: THREE.MeshStandardMaterial;
  readonly cadMat: THREE.MeshBasicMaterial;
  readonly xrayMat: THREE.ShaderMaterial;
  readonly paperMat: THREE.MeshStandardMaterial;

  readonly solidEdgeMat: THREE.LineBasicMaterial;
  readonly cadEdgeMat: THREE.LineBasicMaterial;
  readonly xrayEdgeMat: THREE.LineBasicMaterial;
  readonly paperEdgeMat: THREE.LineBasicMaterial;

  readonly ghostDarkMat: THREE.MeshStandardMaterial;
  readonly ghostPaperMat: THREE.MeshStandardMaterial;
  readonly ghostEdgeMat: THREE.LineBasicMaterial;
  readonly highlightSolidMat: THREE.MeshStandardMaterial;
  readonly highlightEdgeMat: THREE.LineBasicMaterial;

  readonly sectionCapMat: THREE.ShaderMaterial;

  constructor(clippingPlane: THREE.Plane) {
    this.clippingPlanes = [clippingPlane];

    // SOLID: machined satin monochrome aluminum
    this.solidMat = new THREE.MeshStandardMaterial({
      color: 0xd0d0d0,
      metalness: 0.58,
      roughness: 0.34,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: this.clippingPlanes,
      side: THREE.FrontSide,
    });

    // CAD: matte obsidian surfaces + razor-sharp white technical feature lines
    this.cadMat = new THREE.MeshBasicMaterial({
      color: 0x060606,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
      clippingPlanes: this.clippingPlanes,
      side: THREE.FrontSide,
    });

    // X-RAY: custom monochrome Fresnel additive hologram
    this.xrayMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xffffff) },
        uClipPlane: { value: new THREE.Vector4(0, -1, 0, 100) },
        uClipEnabled: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying vec3 vWorldPos;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          vec4 mvPos = viewMatrix * worldPos;
          vViewPos = -mvPos.xyz;
          vNormalView = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform vec4 uClipPlane;
        uniform float uClipEnabled;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying vec3 vWorldPos;
        void main() {
          if (uClipEnabled > 0.5 && dot(vWorldPos, uClipPlane.xyz) + uClipPlane.w < 0.0) {
            discard;
          }
          vec3 N = normalize(gl_FrontFacing ? vNormalView : -vNormalView);
          vec3 V = normalize(vViewPos);
          float fresnel = pow(1.0 - abs(dot(N, V)), 2.2);
          float alpha = 0.055 + fresnel * 0.62;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    // PAPER: architectural technical drawing (light ground, stark white form, ink lines)
    this.paperMat = new THREE.MeshStandardMaterial({
      color: 0xfafaf8,
      metalness: 0.05,
      roughness: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
      clippingPlanes: this.clippingPlanes,
      side: THREE.FrontSide,
    });

    this.solidEdgeMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.16,
      clippingPlanes: this.clippingPlanes,
    });

    this.cadEdgeMat = new THREE.LineBasicMaterial({
      color: 0xf5f5f5,
      transparent: true,
      opacity: 0.9,
      clippingPlanes: this.clippingPlanes,
    });

    this.xrayEdgeMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.28,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    });

    this.paperEdgeMat = new THREE.LineBasicMaterial({
      color: 0x0b0b0b,
      transparent: true,
      opacity: 0.85,
      clippingPlanes: this.clippingPlanes,
    });

    // INSPECT ghost & highlight materials
    this.ghostDarkMat = new THREE.MeshStandardMaterial({
      color: 0xb0b0b0,
      metalness: 0.2,
      roughness: 0.6,
      transparent: true,
      opacity: 0.11,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    });

    this.ghostPaperMat = new THREE.MeshStandardMaterial({
      color: 0x202020,
      metalness: 0.0,
      roughness: 0.8,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    });

    this.ghostEdgeMat = new THREE.LineBasicMaterial({
      color: 0x888888,
      transparent: true,
      opacity: 0.07,
      depthWrite: false,
      clippingPlanes: this.clippingPlanes,
    });

    this.highlightSolidMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x1e1e1e,
      metalness: 0.45,
      roughness: 0.28,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: this.clippingPlanes,
    });

    this.highlightEdgeMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
      clippingPlanes: this.clippingPlanes,
    });

    // Section BackSide cap material: crisp monochrome architectural hatch fill
    this.sectionCapMat = new THREE.ShaderMaterial({
      uniforms: {
        uBase: { value: new THREE.Color(0xeaeaea) },
        uLine: { value: new THREE.Color(0x111111) },
        uClipPlane: { value: new THREE.Vector4(0, -1, 0, 100) },
        uClipEnabled: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uBase;
        uniform vec3 uLine;
        uniform vec4 uClipPlane;
        uniform float uClipEnabled;
        varying vec3 vWorldPos;
        void main() {
          if (uClipEnabled > 0.5 && dot(vWorldPos, uClipPlane.xyz) + uClipPlane.w < 0.0) {
            discard;
          }
          float hatch = step(0.82, fract((vWorldPos.x + vWorldPos.z + vWorldPos.y) * 28.0));
          vec3 col = mix(uBase, uLine, hatch * 0.45);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.BackSide,
    });
  }

  syncClipPlane(plane: THREE.Plane, enabled: boolean): void {
    const v = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const flag = enabled ? 1.0 : 0.0;
    this.xrayMat.uniforms.uClipPlane.value.copy(v);
    this.xrayMat.uniforms.uClipEnabled.value = flag;
    this.sectionCapMat.uniforms.uClipPlane.value.copy(v);
    this.sectionCapMat.uniforms.uClipEnabled.value = flag;

    const active = enabled ? this.clippingPlanes : [];
    this.solidMat.clippingPlanes = active;
    this.cadMat.clippingPlanes = active;
    this.paperMat.clippingPlanes = active;
    this.solidEdgeMat.clippingPlanes = active;
    this.cadEdgeMat.clippingPlanes = active;
    this.xrayEdgeMat.clippingPlanes = active;
    this.paperEdgeMat.clippingPlanes = active;
    this.ghostDarkMat.clippingPlanes = active;
    this.ghostPaperMat.clippingPlanes = active;
    this.ghostEdgeMat.clippingPlanes = active;
    this.highlightSolidMat.clippingPlanes = active;
    this.highlightEdgeMat.clippingPlanes = active;
  }

  /**
   * Instruments every mesh in a loaded object with monochrome materials,
   * crease feature lines (EdgesGeometry), and BackSide section caps.
   */
  instrumentObject(root: THREE.Object3D, renderMode: RenderMode): StyledMeshRecord[] {
    const records: StyledMeshRecord[] = [];
    const meshes: THREE.Mesh[] = [];

    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        meshes.push(obj as THREE.Mesh);
      }
    });

    for (const mesh of meshes) {
      // Dispose original loaded textures/materials to enforce pure monochrome + free VRAM
      const origMat = mesh.material;
      if (Array.isArray(origMat)) {
        origMat.forEach((m) => m.dispose());
      } else if (origMat) {
        origMat.dispose();
      }

      const geom = mesh.geometry;
      if (!geom.attributes.normal) {
        geom.computeVertexNormals();
      }

      // Compute crease edges for CAD/technical lines (skip ultra-heavy meshes)
      const triCount = geom.index ? geom.index.count / 3 : (geom.attributes.position?.count ?? 0) / 3;
      let edges: THREE.LineSegments | null = null;
      if (triCount > 0 && triCount <= MAX_EDGE_TRIANGLES) {
        const edgeGeom = new THREE.EdgesGeometry(geom, 28);
        edges = new THREE.LineSegments(edgeGeom, this.solidEdgeMat);
        edges.name = '__pearce_edges';
        edges.raycast = () => {}; // never intercept part picking
        mesh.add(edges);
      }

      // BackSide section cap clone (hidden unless SECTION mode is active)
      const capMesh = new THREE.Mesh(geom, this.sectionCapMat);
      capMesh.name = '__pearce_cap';
      capMesh.visible = false;
      capMesh.raycast = () => {};
      mesh.add(capMesh);

      records.push({ mesh, edges, capMesh });
    }

    this.applyRenderMode(records, renderMode, null, false);
    return records;
  }

  applyRenderMode(
    records: StyledMeshRecord[],
    mode: RenderMode,
    highlightedMeshes: Set<THREE.Mesh> | null,
    sectionActive: boolean,
  ): void {
    const isPaper = mode === 'paper';
    this.sectionCapMat.uniforms.uBase.value.setHex(isPaper ? 0x161616 : 0xeaeaea);
    this.sectionCapMat.uniforms.uLine.value.setHex(isPaper ? 0xf2f2f0 : 0x101010);
    this.highlightEdgeMat.color.setHex(isPaper ? 0x000000 : 0xffffff);
    this.highlightSolidMat.color.setHex(isPaper ? 0x1a1a1a : 0xffffff);
    this.highlightSolidMat.emissive.setHex(isPaper ? 0x000000 : 0x222222);

    const hasFocus = highlightedMeshes !== null && highlightedMeshes.size > 0;

    for (const rec of records) {
      rec.capMesh.visible = sectionActive && mode !== 'xray';

      if (hasFocus) {
        const isFocused = highlightedMeshes.has(rec.mesh);
        if (isFocused) {
          rec.mesh.material = mode === 'cad' ? this.cadMat : this.highlightSolidMat;
          if (rec.edges) {
            rec.edges.visible = true;
            rec.edges.material = this.highlightEdgeMat;
          }
        } else {
          rec.mesh.material = isPaper ? this.ghostPaperMat : this.ghostDarkMat;
          if (rec.edges) {
            rec.edges.visible = true;
            rec.edges.material = this.ghostEdgeMat;
          }
        }
        continue;
      }

      switch (mode) {
        case 'solid':
          rec.mesh.material = this.solidMat;
          if (rec.edges) {
            rec.edges.visible = true;
            rec.edges.material = this.solidEdgeMat;
          }
          break;
        case 'cad':
          rec.mesh.material = this.cadMat;
          if (rec.edges) {
            rec.edges.visible = true;
            rec.edges.material = this.cadEdgeMat;
          }
          break;
        case 'xray':
          rec.mesh.material = this.xrayMat;
          if (rec.edges) {
            rec.edges.visible = true;
            rec.edges.material = this.xrayEdgeMat;
          }
          break;
        case 'paper':
          rec.mesh.material = this.paperMat;
          if (rec.edges) {
            rec.edges.visible = true;
            rec.edges.material = this.paperEdgeMat;
          }
          break;
      }
    }
  }

  disposeRecords(records: StyledMeshRecord[]): void {
    for (const rec of records) {
      rec.mesh.geometry.dispose();
      if (rec.edges) {
        rec.edges.geometry.dispose();
      }
    }
  }
}
