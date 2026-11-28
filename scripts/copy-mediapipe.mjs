import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

// 1. Copy MediaPipe WASM assets locally
const mpSrc = resolve('node_modules/@mediapipe/tasks-vision/wasm');
const mpDest = resolve('public/mediapipe/wasm');
if (existsSync(mpSrc)) {
  mkdirSync(mpDest, { recursive: true });
  cpSync(mpSrc, mpDest, { recursive: true });
  console.log('[postinstall] Copied MediaPipe WASM assets to public/mediapipe/wasm');
} else {
  console.warn('[postinstall] MediaPipe WASM folder not found at', mpSrc);
}

// 2. Copy OpenCASCADE (occt-import-js) WASM + JS locally for offline STEP/IGES/BREP CAD loading
const occtSrc = resolve('node_modules/occt-import-js/dist');
const occtDest = resolve('public/occt');
if (existsSync(occtSrc)) {
  mkdirSync(occtDest, { recursive: true });
  for (const file of ['occt-import-js.js', 'occt-import-js.wasm']) {
    const from = resolve(occtSrc, file);
    if (existsSync(from)) {
      copyFileSync(from, resolve(occtDest, file));
    }
  }
  console.log('[postinstall] Copied OpenCASCADE WASM assets to public/occt');
} else {
  console.warn('[postinstall] occt-import-js dist folder not found at', occtSrc);
}
