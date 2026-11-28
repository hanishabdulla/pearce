# pearce

Minimalist black-and-white spatial 3D CAD viewer manipulated with webcam hand gestures — with zero camera feed, face, or hand skeleton shown on screen.

## Features

- **Zero-camera monochrome UX**: webcam runs invisibly offscreen (`MediaPipe HandLandmarker` locally on-device); only abstract geometric glyphs, hairline connectors, and edge warnings appear.
- **4 bundled real 3D models** (plus drag-and-drop for `.glb`, `.gltf`, `.stl`, `.obj`):
  - 2-Cylinder Engine (Khronos · CC-BY 4.0)
  - Gearbox Assembly (Khronos · CC-BY 4.0)
  - Apollo Lunar Module (NASA 3D Resources)
  - Ingenuity Mars Helicopter (NASA 3D Resources)
- **4 monochrome render modes**: `SOLID`, `CAD`, `X-RAY` (Fresnel hologram), `PAPER` (inverted ink drawing).
- **3 interaction modes**: `VIEW` (rotate, scale, pan, roll, explode), `SECTION` (live cross-section plane with hatched cut faces), and `INSPECT` (raycast hover, ghost assembly, pinch to pull parts out).

## Run

```bash
npm install
npm run dev
```

Open `http://localhost:5173` and click **ENABLE HAND TRACKING** (or press `Space`).
