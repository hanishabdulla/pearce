import * as THREE from 'three';

export type ConvertMode = 'extrude' | 'revolve' | 'relief';
export type InputStyle = 'auto' | 'outline' | 'silhouette';
export type OrientationPreset = 'upright' | 'flat' | 'side';

export interface Diagram2DParams {
  mode: ConvertMode;
  inputStyle: InputStyle;
  /** Threshold bias [-0.35 .. +0.35] around Otsu auto threshold */
  thresholdBias: number;
  /** Extrusion thickness ratio relative to part width [0.04 .. 0.65] */
  thicknessRatio: number;
  /** Contour simplification / corner smoothness [0 .. 1] */
  smoothing: number;
  /** Whether to bevel machined CAD edges */
  bevel: boolean;
  /** Scale relative to existing assembly [0.15 .. 1.2] */
  assemblyScale: number;
  orientation: OrientationPreset;
  /** Drop tiny disconnected text/dimension specks */
  denoise: boolean;
}

export interface ContourLoop {
  points: Array<[number, number]>; // normalized [-0.5..0.5]
  area: number;
  isHole: boolean;
}

export interface DiagramAnalysis {
  width: number;
  height: number;
  detectedStyle: 'outline' | 'silhouette';
  recommendedMode: ConvertMode;
  symmetryScore: number;
  solidMask: Uint8Array;
  gray: Uint8Array;
  contours: ContourLoop[];
  solidCount: number;
  holeCount: number;
}

export const DEFAULT_DIAGRAM_PARAMS: Diagram2DParams = {
  mode: 'extrude',
  inputStyle: 'auto',
  thresholdBias: 0,
  thicknessRatio: 0.16,
  smoothing: 0.38,
  bevel: true,
  assemblyScale: 0.55,
  orientation: 'upright',
  denoise: true,
};

const MAX_PROC_DIM = 360;

// ------------------------------------------------------------------
// Image Decoding & Preprocessing
// ------------------------------------------------------------------
export async function decodeImageFile(file: File): Promise<{
  gray: Uint8Array;
  width: number;
  height: number;
  name: string;
}> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadHtmlImage(url);
    return rasterizeImage(img, file.name.replace(/\.[^.]+$/, '').toUpperCase());
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image file'));
    img.src = src;
  });
}

function rasterizeImage(
  img: HTMLImageElement | HTMLCanvasElement,
  name: string,
): { gray: Uint8Array; width: number; height: number; name: string } {
  const iw = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  const ih = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  const scale = Math.min(1, MAX_PROC_DIM / Math.max(iw, ih, 1));
  const w = Math.max(32, Math.round(iw * scale));
  const h = Math.max(32, Math.round(ih * scale));

  // Add a 6px clean border padding so shapes touching image edges still close cleanly
  const pad = 6;
  const cw = w + pad * 2;
  const ch = h + pad * 2;

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  // Sample corner color first to match border background
  const probe = document.createElement('canvas');
  probe.width = w;
  probe.height = h;
  const pctx = probe.getContext('2d', { willReadFrequently: true })!;
  pctx.drawImage(img, 0, 0, w, h);
  const pd = pctx.getImageData(0, 0, w, h).data;

  // Estimate border background brightness
  let borderSum = 0;
  let borderCnt = 0;
  for (let x = 0; x < w; x++) {
    for (const y of [0, h - 1]) {
      const idx = (y * w + x) * 4;
      const a = pd[idx + 3] / 255;
      const lum = (0.299 * pd[idx] + 0.587 * pd[idx + 1] + 0.114 * pd[idx + 2]) * a + 255 * (1 - a);
      borderSum += lum;
      borderCnt++;
    }
  }
  const bgLum = borderCnt > 0 ? Math.round(borderSum / borderCnt) : 255;
  ctx.fillStyle = `rgb(${bgLum},${bgLum},${bgLum})`;
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, pad, pad, w, h);

  const data = ctx.getImageData(0, 0, cw, ch).data;
  const gray = new Uint8Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) {
    const a = data[i * 4 + 3] / 255;
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) * a + bgLum * (1 - a);
    gray[i] = Math.max(0, Math.min(255, Math.round(lum)));
  }

  return { gray, width: cw, height: ch, name };
}

// ------------------------------------------------------------------
// Otsu Threshold + Morphological Closing + Topology Solid Recovery
// ------------------------------------------------------------------
function otsuThreshold(gray: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let best = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      best = t;
    }
  }
  return best;
}

function dilate(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let on = 0;
      for (let yy = y0; yy <= y1 && !on; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (src[row + xx]) {
            on = 1;
            break;
          }
        }
      }
      out[y * w + x] = on;
    }
  }
  return out;
}

function erode(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let all = 1;
      for (let yy = y0; yy <= y1 && all; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (!src[row + xx]) {
            all = 0;
            break;
          }
        }
      }
      out[y * w + x] = all;
    }
  }
  return out;
}

function floodFillBorder(blocked: Uint8Array, w: number, h: number): Uint8Array {
  const ext = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const push = (idx: number) => {
    if (!blocked[idx] && !ext[idx]) {
      ext[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + (w - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) push(idx - 1);
    if (x < w - 1) push(idx + 1);
    if (y > 0) push(idx - w);
    if (y < h - 1) push(idx + w);
  }
  return ext;
}

/**
 * Connected components on a binary mask (4-connected).
 * Returns label array (0 = background, 1..N = component IDs) and pixel counts.
 */
function labelComponents(mask: Uint8Array, w: number, h: number): {
  labels: Int32Array;
  counts: number[];
} {
  const labels = new Int32Array(w * h);
  const counts: number[] = [0];
  const queue = new Int32Array(w * h);
  let nextLabel = 1;

  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || labels[i] !== 0) continue;
    const lbl = nextLabel++;
    let head = 0;
    let tail = 0;
    labels[i] = lbl;
    queue[tail++] = i;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x > 0 && mask[idx - 1] && !labels[idx - 1]) {
        labels[idx - 1] = lbl;
        queue[tail++] = idx - 1;
      }
      if (x < w - 1 && mask[idx + 1] && !labels[idx + 1]) {
        labels[idx + 1] = lbl;
        queue[tail++] = idx + 1;
      }
      if (y > 0 && mask[idx - w] && !labels[idx - w]) {
        labels[idx - w] = lbl;
        queue[tail++] = idx - w;
      }
      if (y < h - 1 && mask[idx + w] && !labels[idx + w]) {
        labels[idx + w] = lbl;
        queue[tail++] = idx + w;
      }
    }
    counts.push(tail);
  }
  return { labels, counts };
}

/**
 * Recovers solid material AND interior holes from a 2D CAD line drawing:
 * - Exterior air touches border (depth 0)
 * - Outer perimeter ink wall separates Exterior from Solid Bodies (depth 1)
 * - Closed circles/slots inside Solid Bodies do not touch Exterior -> Through-Holes (depth 2)
 */
function recoverOutlineSolidMask(inkRaw: Uint8Array, w: number, h: number, denoise: boolean): Uint8Array {
  // Close tiny 1-2px JPEG gaps in CAD lines
  const wall = erode(dilate(inkRaw, w, h, 2), w, h, 1);

  // Drop tiny floating dimension/text specks in exterior if denoise is enabled
  let cleanWall = wall;
  if (denoise) {
    const { labels, counts } = labelComponents(wall, w, h);
    let maxCount = 0;
    for (let i = 1; i < counts.length; i++) if (counts[i] > maxCount) maxCount = counts[i];
    const minKeep = Math.max(24, maxCount * 0.015);
    cleanWall = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const l = labels[i];
      if (l > 0 && counts[l] >= minKeep) cleanWall[i] = 1;
    }
  }

  const ext = floodFillBorder(cleanWall, w, h);

  // Enclosed air regions: !cleanWall && !ext
  const enclosedAir = new Uint8Array(w * h);
  let enclosedCount = 0;
  for (let i = 0; i < w * h; i++) {
    if (!cleanWall[i] && !ext[i]) {
      enclosedAir[i] = 1;
      enclosedCount++;
    }
  }

  // If drawing wasn't closed at all, fall back to thickened ink silhouette
  if (enclosedCount < w * h * 0.005) {
    return dilate(cleanWall, w, h, 1);
  }

  const { labels: regLabels, counts: regCounts } = labelComponents(enclosedAir, w, h);
  const numRegs = regCounts.length - 1;

  // Build adjacency: for each ink pixel, find which non-ink regions (0 = EXT, 1..N = enclosed) are within radius 3
  const touchesExt = new Uint8Array(numRegs + 1);
  const adj: Array<Set<number>> = Array.from({ length: numRegs + 1 }, () => new Set<number>());

  const scanR = 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!cleanWall[idx]) continue;
      let sawExt = false;
      const nearby = new Set<number>();
      const y0 = Math.max(0, y - scanR);
      const y1 = Math.min(h - 1, y + scanR);
      const x0 = Math.max(0, x - scanR);
      const x1 = Math.min(w - 1, x + scanR);
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const j = row + xx;
          if (ext[j]) sawExt = true;
          else if (regLabels[j] > 0) nearby.add(regLabels[j]);
        }
      }
      if (sawExt) {
        for (const r of nearby) touchesExt[r] = 1;
      }
      if (nearby.size >= 2) {
        const arr = Array.from(nearby);
        for (let a = 0; a < arr.length; a++) {
          for (let b = a + 1; b < arr.length; b++) {
            adj[arr[a]].add(arr[b]);
            adj[arr[b]].add(arr[a]);
          }
        }
      }
    }
  }

  // BFS depth from exterior (depth 1 = solid body, depth 2 = through-hole, depth 3 = solid island...)
  const depth = new Int32Array(numRegs + 1).fill(-1);
  const q: number[] = [];
  for (let r = 1; r <= numRegs; r++) {
    if (touchesExt[r]) {
      depth[r] = 1;
      q.push(r);
    }
  }
  while (q.length > 0) {
    const cur = q.shift()!;
    for (const nxt of adj[cur]) {
      if (depth[nxt] === -1) {
        depth[nxt] = depth[cur] + 1;
        q.push(nxt);
      }
    }
  }

  // Build final solid mask: odd depth regions (1, 3, ...) + wall pixels that belong to solid boundaries
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = regLabels[i];
    if (r > 0) {
      // Unreached regions default to solid if large, hole if small inside something
      const d = depth[r] === -1 ? 1 : depth[r];
      if (d % 2 === 1) solid[i] = 1;
    } else if (cleanWall[i]) {
      // Keep wall pixel if it borders a solid region or isn't purely inside a hole
      solid[i] = 1;
    }
  }

  // Remove thin wall remnants that sit strictly out in exterior air (e.g. dimension arrows/leaders)
  if (denoise) {
    const opened = dilate(erode(solid, w, h, 2), w, h, 2);
    // Keep opened solid if it didn't wipe out everything
    let kept = 0;
    for (let i = 0; i < opened.length; i++) if (opened[i]) kept++;
    if (kept > w * h * 0.004) {
      return opened;
    }
  }
  return solid;
}

// ------------------------------------------------------------------
// Marching Squares Sub-Pixel Contour Tracing + Smart Simplification
// ------------------------------------------------------------------
function traceContours(mask: Uint8Array, w: number, h: number): Array<Array<[number, number]>> {
  // Collect directed boundary segments using Marching Squares cell lookup
  // Cell corners: tl(x,y), tr(x+1,y), br(x+1,y+1), bl(x,y+1)
  // Edge midpoints: top(x+0.5,y), right(x+1,y+0.5), bottom(x+0.5,y+1), left(x,y+0.5)
  const segments = new Map<string, [number, number]>();
  const key = (x: number, y: number) => `${Math.round(x * 2)},${Math.round(y * 2)}`;

  const addSeg = (ax: number, ay: number, bx: number, by: number) => {
    segments.set(key(ax, ay), [bx, by]);
  };

  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const tl = mask[y * w + x] ? 8 : 0;
      const tr = mask[y * w + x + 1] ? 4 : 0;
      const br = mask[(y + 1) * w + x + 1] ? 2 : 0;
      const bl = mask[(y + 1) * w + x] ? 1 : 0;
      const c = tl | tr | br | bl;
      if (c === 0 || c === 15) continue;

      const top: [number, number] = [x + 0.5, y];
      const right: [number, number] = [x + 1, y + 0.5];
      const bottom: [number, number] = [x + 0.5, y + 1];
      const left: [number, number] = [x, y + 0.5];

      // Consistent CCW orientation around solid pixels
      switch (c) {
        case 1: addSeg(left[0], left[1], bottom[0], bottom[1]); break;
        case 2: addSeg(bottom[0], bottom[1], right[0], right[1]); break;
        case 3: addSeg(left[0], left[1], right[0], right[1]); break;
        case 4: addSeg(right[0], right[1], top[0], top[1]); break;
        case 5:
          addSeg(left[0], left[1], top[0], top[1]);
          addSeg(right[0], right[1], bottom[0], bottom[1]);
          break;
        case 6: addSeg(bottom[0], bottom[1], top[0], top[1]); break;
        case 7: addSeg(left[0], left[1], top[0], top[1]); break;
        case 8: addSeg(top[0], top[1], left[0], left[1]); break;
        case 9: addSeg(top[0], top[1], bottom[0], bottom[1]); break;
        case 10:
          addSeg(top[0], top[1], right[0], right[1]);
          addSeg(bottom[0], bottom[1], left[0], left[1]);
          break;
        case 11: addSeg(top[0], top[1], right[0], right[1]); break;
        case 12: addSeg(right[0], right[1], left[0], left[1]); break;
        case 13: addSeg(right[0], right[1], bottom[0], bottom[1]); break;
        case 14: addSeg(bottom[0], bottom[1], left[0], left[1]); break;
      }
    }
  }

  // Chain segments into closed loops
  const loops: Array<Array<[number, number]>> = [];
  const visited = new Set<string>();

  for (const [startKey] of segments) {
    if (visited.has(startKey)) continue;
    const loop: Array<[number, number]> = [];
    let curKey = startKey;

    while (!visited.has(curKey)) {
      visited.add(curKey);
      const [kx, ky] = curKey.split(',').map(Number);
      loop.push([kx / 2, ky / 2]);
      const nxt = segments.get(curKey);
      if (!nxt) break;
      curKey = key(nxt[0], nxt[1]);
    }

    if (loop.length >= 6) {
      loops.push(loop);
    }
  }

  return loops;
}

function signedArea(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a * 0.5;
}

function pointInPolygon(pt: [number, number], poly: Array<[number, number]>): boolean {
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function simplifyDP(pts: Array<[number, number]>, eps: number): Array<[number, number]> {
  if (pts.length <= 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let maxDist = -1;
    let maxIdx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let d: number;
      if (lenSq < 1e-9) {
        d = Math.hypot(px - ax, py - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      }
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > eps && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([a, maxIdx], [maxIdx, b]);
    }
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/**
 * Corner-preserving Chaikin smoothing: keeps crisp 90-degree CAD corners sharp
 * while smoothing curved arcs & circular bolt holes.
 */
function smoothCadLoop(pts: Array<[number, number]>, passes: number): Array<[number, number]> {
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const n = cur.length;
    if (n < 5) break;
    const next: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const curr = cur[i];
      const nxt = cur[(i + 1) % n];

      const v1x = curr[0] - prev[0];
      const v1y = curr[1] - prev[1];
      const v2x = nxt[0] - curr[0];
      const v2y = nxt[1] - curr[1];
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);

      const dot = l1 > 1e-6 && l2 > 1e-6 ? (v1x * v2x + v1y * v2y) / (l1 * l2) : 1;
      // Sharp corner (> 55 deg bend) -> preserve exact CAD corner vertex
      if (dot < 0.57) {
        next.push(curr);
      } else {
        next.push([curr[0] * 0.75 + prev[0] * 0.25, curr[1] * 0.75 + prev[1] * 0.25]);
        next.push([curr[0] * 0.75 + nxt[0] * 0.25, curr[1] * 0.75 + nxt[1] * 0.25]);
      }
    }
    cur = next;
  }
  return cur;
}

// ------------------------------------------------------------------
// Full Analysis Pipeline
// ------------------------------------------------------------------
export function analyzeDiagram(
  gray: Uint8Array,
  w: number,
  h: number,
  params: Diagram2DParams,
): DiagramAnalysis {
  // Border luminance -> determine ink polarity (dark-on-light vs white-on-dark blueprint)
  let borderSum = 0;
  for (let x = 0; x < w; x++) borderSum += gray[x] + gray[(h - 1) * w + x];
  const darkInk = borderSum / (2 * w) >= 128;

  const autoT = otsuThreshold(gray);
  const t = Math.max(15, Math.min(240, Math.round(autoT + params.thresholdBias * 255)));

  const ink = new Uint8Array(w * h);
  let inkPixels = 0;
  for (let i = 0; i < w * h; i++) {
    const isInk = darkInk ? gray[i] < t : gray[i] > t;
    if (isInk) {
      ink[i] = 1;
      inkPixels++;
    }
  }

  // Decide whether image is an outline CAD blueprint vs a filled silhouette
  let detectedStyle: 'outline' | 'silhouette';
  if (params.inputStyle === 'outline' || params.inputStyle === 'silhouette') {
    detectedStyle = params.inputStyle;
  } else {
    // Check ink fill ratio within ink's own bounding box
    let minX = w, maxX = 0, minY = h, maxY = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (ink[y * w + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const bboxArea = Math.max(1, (maxX - minX + 1) * (maxY - minY + 1));
    const fillRatio = inkPixels / bboxArea;
    detectedStyle = fillRatio < 0.34 ? 'outline' : 'silhouette';
  }

  let solidMask: Uint8Array;
  if (detectedStyle === 'outline') {
    solidMask = recoverOutlineSolidMask(ink, w, h, params.denoise);
  } else {
    solidMask = params.denoise ? dilate(erode(ink, w, h, 1), w, h, 1) : ink;
  }

  // Compute bounding box & horizontal symmetry score (to suggest REVOLVE vs EXTRUDE)
  let sMinX = w, sMaxX = 0, sMinY = h, sMaxY = 0;
  let solidPixels = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solidMask[y * w + x]) {
        if (x < sMinX) sMinX = x;
        if (x > sMaxX) sMaxX = x;
        if (y < sMinY) sMinY = y;
        if (y > sMaxY) sMaxY = y;
        solidPixels++;
      }
    }
  }

  let symMatch = 0;
  let symUnion = 0;
  if (solidPixels > 20) {
    const cx = (sMinX + sMaxX) * 0.5;
    for (let y = sMinY; y <= sMaxY; y++) {
      for (let x = sMinX; x <= sMaxX; x++) {
        const a = solidMask[y * w + x];
        const mx = Math.round(2 * cx - x);
        const b = mx >= 0 && mx < w ? solidMask[y * w + mx] : 0;
        if (a && b) symMatch++;
        if (a || b) symUnion++;
      }
    }
  }
  const symmetryScore = symUnion > 0 ? symMatch / symUnion : 0;

  // Trace contours and normalize into [-0.5 .. 0.5] centered on solid bbox
  const rawLoops = traceContours(solidMask, w, h);
  const bw = Math.max(1, sMaxX - sMinX);
  const bh = Math.max(1, sMaxY - sMinY);
  const span = Math.max(bw, bh);
  const centerX = (sMinX + sMaxX) * 0.5;
  const centerY = (sMinY + sMaxY) * 0.5;

  const epsPx = 0.7 + params.smoothing * 2.2;
  const smoothPasses = params.smoothing > 0.2 ? (params.smoothing > 0.65 ? 2 : 1) : 0;

  const normalizedLoops: Array<{ pts: Array<[number, number]>; area: number }> = [];
  for (const loop of rawLoops) {
    const simp = simplifyDP(loop, epsPx);
    if (simp.length < 3) continue;
    const smoothed = smoothCadLoop(simp, smoothPasses);
    const normPts: Array<[number, number]> = smoothed.map(([x, y]) => [
      (x - centerX) / span,
      -(y - centerY) / span, // flip Y so up is +Y
    ]);
    const area = Math.abs(signedArea(normPts));
    if (area < 0.0004) continue;
    normalizedLoops.push({ pts: normPts, area });
  }

  // Sort largest-first & determine nesting depth -> outer solids vs holes
  normalizedLoops.sort((a, b) => b.area - a.area);
  const contours: ContourLoop[] = [];
  let solidCount = 0;
  let holeCount = 0;

  for (let i = 0; i < normalizedLoops.length; i++) {
    const candidate = normalizedLoops[i];
    let depth = 0;
    for (let j = 0; j < i; j++) {
      if (pointInPolygon(candidate.pts[0], normalizedLoops[j].pts)) {
        depth++;
      }
    }
    const isHole = depth % 2 === 1;
    if (isHole) holeCount++;
    else solidCount++;
    contours.push({ points: candidate.pts, area: candidate.area, isHole });
  }

  // Recommend REVOLVE for tall, highly symmetric profiles without off-axis holes
  const aspectH = bh / bw;
  const recommendedMode: ConvertMode =
    symmetryScore > 0.88 && holeCount === 0 && aspectH > 0.9 ? 'revolve' : 'extrude';

  return {
    width: w,
    height: h,
    detectedStyle,
    recommendedMode,
    symmetryScore,
    solidMask,
    gray,
    contours,
    solidCount,
    holeCount,
  };
}

// ------------------------------------------------------------------
// 3D Geometry Synthesis (EXTRUDE / REVOLVE / RELIEF)
// ------------------------------------------------------------------
export function build3DFromDiagram(
  analysis: DiagramAnalysis,
  params: Diagram2DParams,
  name: string,
): THREE.Group {
  const group = new THREE.Group();
  group.name = name;

  if (params.mode === 'revolve') {
    const mesh = buildRevolveMesh(analysis, name);
    group.add(mesh);
  } else if (params.mode === 'relief') {
    const mesh = buildReliefMesh(analysis, params, name);
    group.add(mesh);
  } else {
    const meshes = buildExtrudeMeshes(analysis, params, name);
    for (const m of meshes) group.add(m);
  }

  // Apply chosen placement orientation
  if (params.orientation === 'flat') {
    group.rotation.x = -Math.PI / 2;
  } else if (params.orientation === 'side') {
    group.rotation.y = Math.PI / 2;
  }

  group.updateMatrixWorld(true);
  return group;
}

function buildExtrudeMeshes(
  analysis: DiagramAnalysis,
  params: Diagram2DParams,
  name: string,
): THREE.Mesh[] {
  const outers = analysis.contours.filter((c) => !c.isHole);
  const holes = analysis.contours.filter((c) => c.isHole);

  if (outers.length === 0) {
    throw new Error('No closed 2D CAD contours found — try adjusting Threshold or Input Mode.');
  }

  const shapes: THREE.Shape[] = [];
  for (const outer of outers) {
    const shape = new THREE.Shape();
    outer.points.forEach(([x, y], idx) => {
      if (idx === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
    shape.closePath();

    // Attach every hole that sits inside this outer contour
    for (const hole of holes) {
      if (pointInPolygon(hole.points[0], outer.points)) {
        const path = new THREE.Path();
        hole.points.forEach(([x, y], idx) => {
          if (idx === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
        });
        path.closePath();
        shape.holes.push(path);
      }
    }
    shapes.push(shape);
  }

  const depth = Math.max(0.03, params.thicknessRatio);
  const bevelSize = params.bevel ? Math.min(0.014, depth * 0.14) : 0;

  return shapes.map((shape, idx) => {
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: params.bevel,
      bevelThickness: bevelSize,
      bevelSize,
      bevelSegments: 2,
      curveSegments: 20,
    });
    geom.translate(0, 0, -depth * 0.5);
    geom.computeVertexNormals();
    const mesh = new THREE.Mesh(geom);
    mesh.name = shapes.length > 1 ? `${name} ${idx + 1}` : name;
    return mesh;
  });
}

function buildRevolveMesh(analysis: DiagramAnalysis, name: string): THREE.Mesh {
  const { solidMask, width: w, height: h } = analysis;

  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solidMask[y * w + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const span = Math.max(bw, bh);
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;

  const samples = 72;
  const rawRadii: number[] = [];
  const rawYs: number[] = [];

  for (let s = 0; s <= samples; s++) {
    const y = Math.round(minY + (s / samples) * (maxY - minY));
    // Measure max half-width on this scanline
    let rPx = 0;
    for (let x = minX; x <= maxX; x++) {
      if (solidMask[y * w + x]) {
        rPx = Math.max(rPx, Math.abs(x - cx));
      }
    }
    rawRadii.push(Math.max(0.004, rPx / span));
    rawYs.push(-(y - cy) / span);
  }

  // Smooth profile radii gently to remove stair-stepping
  const pts: THREE.Vector2[] = [];
  pts.push(new THREE.Vector2(0, rawYs[0]));
  for (let i = 0; i < rawRadii.length; i++) {
    const prev = rawRadii[Math.max(0, i - 1)];
    const curr = rawRadii[i];
    const next = rawRadii[Math.min(rawRadii.length - 1, i + 1)];
    const r = prev * 0.25 + curr * 0.5 + next * 0.25;
    pts.push(new THREE.Vector2(r, rawYs[i]));
  }
  pts.push(new THREE.Vector2(0, rawYs[rawYs.length - 1]));

  const geom = new THREE.LatheGeometry(pts, 64);
  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  return mesh;
}

function buildReliefMesh(
  analysis: DiagramAnalysis,
  params: Diagram2DParams,
  name: string,
): THREE.Mesh {
  const { gray, solidMask, width: w, height: h } = analysis;
  const cols = 76;
  const rows = Math.max(24, Math.round((h / w) * cols));
  const aspect = h / w;
  const depth = Math.max(0.04, params.thicknessRatio);

  const geom = new THREE.BoxGeometry(1, aspect, depth, cols, rows, 1);
  const pos = geom.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    if (z > 0) {
      const u = pos.getX(i) + 0.5; // 0..1
      const v = 0.5 - pos.getY(i) / aspect; // 0..1
      const gx = Math.max(0, Math.min(w - 1, Math.round(u * (w - 1))));
      const gy = Math.max(0, Math.min(h - 1, Math.round(v * (h - 1))));
      const idx = gy * w + gx;
      const elev = solidMask[idx] ? 0.55 + (1 - gray[idx] / 255) * 0.45 : 0;
      pos.setZ(i, -depth * 0.5 + depth * (0.18 + elev * 0.82));
    }
  }

  geom.computeVertexNormals();
  const mesh = new THREE.Mesh(geom);
  mesh.name = name;
  return mesh;
}

// ------------------------------------------------------------------
// Minimal Monochrome Vector Preview Canvas
// ------------------------------------------------------------------
export function renderDiagramPreview(
  canvas: HTMLCanvasElement,
  analysis: DiagramAnalysis,
  params: Diagram2DParams,
  isPaperTheme: boolean,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const cw = canvas.width;
  const ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);

  const bg = isPaperTheme ? '#f0f0ee' : '#080808';
  const fg = isPaperTheme ? '#0b0b0b' : '#f5f5f5';
  const dim = isPaperTheme ? 'rgba(11,11,11,0.32)' : 'rgba(245,245,245,0.28)';
  const fill = isPaperTheme ? 'rgba(11,11,11,0.09)' : 'rgba(245,245,245,0.11)';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cw, ch);

  // Subtle technical crosshair grid
  ctx.strokeStyle = isPaperTheme ? 'rgba(11,11,11,0.08)' : 'rgba(245,245,245,0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cw / 2, 0);
  ctx.lineTo(cw / 2, ch);
  ctx.moveTo(0, ch / 2);
  ctx.lineTo(cw, ch / 2);
  ctx.stroke();

  const scale = Math.min(cw, ch) * 0.78;
  const toScreen = ([nx, ny]: [number, number]): [number, number] => [
    cw / 2 + nx * scale,
    ch / 2 - ny * scale,
  ];

  // Fill outer contours
  for (const c of analysis.contours) {
    if (c.isHole || c.points.length < 3) continue;
    ctx.beginPath();
    c.points.forEach((p, idx) => {
      const [sx, sy] = toScreen(p);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Draw interior holes with dashed CAD lines
  ctx.save();
  ctx.setLineDash([4, 3]);
  for (const c of analysis.contours) {
    if (!c.isHole || c.points.length < 3) continue;
    ctx.beginPath();
    c.points.forEach((p, idx) => {
      const [sx, sy] = toScreen(p);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.closePath();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = dim;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.restore();

  // In REVOLVE mode, emphasize center axis of revolution
  if (params.mode === 'revolve') {
    ctx.save();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1;
    ctx.setLineDash([8, 4, 2, 4]);
    ctx.beginPath();
    ctx.moveTo(cw / 2, 10);
    ctx.lineTo(cw / 2, ch - 10);
    ctx.stroke();
    ctx.restore();
  }
}

// ------------------------------------------------------------------
// Built-in Sample 2D CAD Blueprints (for instant testing / live demo)
// ------------------------------------------------------------------
export function createSampleDiagram(kind: 'flange' | 'nozzle'): {
  gray: Uint8Array;
  width: number;
  height: number;
  name: string;
} {
  const c = document.createElement('canvas');
  c.width = 360;
  c.height = 360;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 360, 360);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 4;

  if (kind === 'flange') {
    // Classic 4-bolt industrial mounting flange 2D CAD drawing
    const cx = 180;
    const cy = 180;
    ctx.beginPath();
    ctx.roundRect(62, 62, 236, 236, 38);
    ctx.stroke();

    // Central shaft bore
    ctx.beginPath();
    ctx.arc(cx, cy, 52, 0, Math.PI * 2);
    ctx.stroke();

    // 4 corner bolt holes
    for (const [bx, by] of [
      [104, 104],
      [256, 104],
      [256, 256],
      [104, 256],
    ]) {
      ctx.beginPath();
      ctx.arc(bx, by, 18, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 2 weight-relief slots
    ctx.beginPath();
    ctx.roundRect(156, 82, 48, 22, 11);
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(156, 256, 48, 22, 11);
    ctx.stroke();

    return rasterizeImage(c, 'MOUNTING FLANGE');
  }

  // De Laval Rocket Thruster Nozzle 2D CAD cross-section
  ctx.beginPath();
  ctx.moveTo(132, 48);
  ctx.lineTo(228, 48);
  ctx.bezierCurveTo(228, 105, 202, 128, 202, 152);
  ctx.bezierCurveTo(202, 185, 266, 245, 282, 312);
  ctx.lineTo(78, 312);
  ctx.bezierCurveTo(94, 245, 158, 185, 158, 152);
  ctx.bezierCurveTo(158, 128, 132, 105, 132, 48);
  ctx.closePath();
  ctx.stroke();

  return rasterizeImage(c, 'THRUSTER NOZZLE');
}
