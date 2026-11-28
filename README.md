# pearce

Minimalist black-and-white spatial 3D CAD viewer & inspector manipulated with webcam hand gestures — with zero camera feed, face, or hand skeleton shown on screen.

## Features

- **Real Industrial CAD Engine in-browser (100% offline)**: Runs OpenCASCADE (`occt-import-js` WASM in a background Web Worker) to load native **`.STEP` / `.STP`**, **`.IGES` / `.IGS`**, and **`.BREP`** solid assemblies with preserved B-Rep hierarchy, true millimeter dimensions, and automatic disconnected-solid island splitting.
- **Zero-camera monochrome UX**: webcam runs invisibly offscreen (`MediaPipe HandLandmarker` locally on-device); only abstract geometric glyphs, hairline connectors, and edge warnings appear.
- **7 bundled CAD & 3D assemblies** (plus drag-and-drop for `.step`, `.stp`, `.iges`, `.igs`, `.brep`, `.glb`, `.gltf`, `.stl`, `.obj`):
  - Mechanical Assembly (`STEP AP214` — 18 named CAD solids, real mm units)
  - 2-Cylinder Engine (`GLB` — Khronos · CC-BY 4.0)
  - Ball Bearing (`IGES` — OpenCASCADE)
  - Link Rods (`STEP` — OpenCASCADE)
  - Gearbox Assembly (`GLB` — Khronos · CC-BY 4.0)
  - Apollo Lunar Module (`GLB` — NASA 3D Resources)
  - Ingenuity Mars Helicopter (`GLB` — NASA 3D Resources)
- **4 monochrome render modes**: `SOLID`, `CAD`, `X-RAY` (Fresnel hologram), `PAPER` (inverted ink drawing).
- **3 interaction modes + Assembly Part Tree (`P`)**: `VIEW` (rotate, scale, pan, roll, explode), `SECTION` (live cross-section plane in real mm with hatched cut faces), and `INSPECT` (raycast hover, ghost assembly, true millimeter callouts, pinch to pull parts out, isolate with `I`).

## Run

```bash
npm install
npm run dev
```

Open `http://localhost:5173` and click **ENABLE HAND TRACKING** (or press `Space`).
