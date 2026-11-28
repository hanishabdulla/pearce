import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve('node_modules/@mediapipe/tasks-vision/wasm');
const dest = resolve('public/mediapipe/wasm');

if (existsSync(src)) {
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
  console.log('[postinstall] Copied MediaPipe WASM assets to public/mediapipe/wasm');
} else {
  console.warn('[postinstall] MediaPipe WASM folder not found at', src);
}
