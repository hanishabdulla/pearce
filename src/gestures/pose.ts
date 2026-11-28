import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { EdgeProximity, PoseKind, RawHandSample } from '../types';

export const PINCH_ENGAGE_RATIO = 0.27;
export const PINCH_RELEASE_RATIO = 0.42;

// Interaction box within camera image mapped to full viewport [0..1]
const BOX_X_MIN = 0.14;
const BOX_X_MAX = 0.86;
const BOX_Y_MIN = 0.10;
const BOX_Y_MAX = 0.90;

const EDGE_MARGIN = 0.08;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function dist3(a: NormalizedLandmark, b: NormalizedLandmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.hypot(dx, dy, dz);
}

function remap(v: number, min: number, max: number): number {
  return clamp01((v - min) / (max - min));
}

/**
 * Classifies per-hand pose from scale-invariant worldLandmarks.
 * Landmarks indices:
 *   0: wrist
 *   4: thumb tip
 *   5/6/8: index MCP/PIP/TIP
 *   9/10/12: middle MCP/PIP/TIP
 *   13/14/16: ring MCP/PIP/TIP
 *   17/18/20: pinky MCP/PIP/TIP
 */
export function classifyHandSample(
  id: number,
  imageLandmarks: NormalizedLandmark[],
  worldLandmarks: NormalizedLandmark[],
  wasPinching: boolean,
): RawHandSample {
  const w = worldLandmarks.length === 21 ? worldLandmarks : imageLandmarks;
  const wrist = w[0];
  const palmWidth = Math.max(dist3(w[5], w[17]), 1e-4);

  const pinchDist = dist3(w[4], w[8]);
  const pinchRatio = pinchDist / palmWidth;

  const isExtended = (tipIdx: number, pipIdx: number, mcpIdx: number): boolean => {
    const tipToWrist = dist3(w[tipIdx], wrist);
    const pipToWrist = dist3(w[pipIdx], wrist);
    const mcpToWrist = dist3(w[mcpIdx], wrist);
    return tipToWrist > pipToWrist * 1.07 && tipToWrist > mcpToWrist * 1.18;
  };

  const isCurled = (tipIdx: number, pipIdx: number): boolean => {
    const tipToWrist = dist3(w[tipIdx], wrist);
    const pipToWrist = dist3(w[pipIdx], wrist);
    return tipToWrist < pipToWrist * 1.04;
  };

  const indexExt = isExtended(8, 6, 5);
  const middleExt = isExtended(12, 10, 9);
  const ringExt = isExtended(16, 14, 13);
  const pinkyExt = isExtended(20, 18, 17);

  const indexCurled = isCurled(8, 6);
  const middleCurled = isCurled(12, 10);
  const ringCurled = isCurled(16, 14);
  const pinkyCurled = isCurled(20, 18);

  const pinchThreshold = wasPinching ? PINCH_RELEASE_RATIO : PINCH_ENGAGE_RATIO;

  let rawPose: PoseKind = 'open';
  if (indexCurled && middleCurled && ringCurled && pinkyCurled) {
    rawPose = 'fist';
  } else if (pinchRatio < pinchThreshold) {
    rawPose = 'pinch';
  } else if (indexExt && middleCurled && ringCurled && pinkyCurled) {
    rawPose = 'point';
  } else if (
    (indexExt ? 1 : 0) + (middleExt ? 1 : 0) + (ringExt ? 1 : 0) + (pinkyExt ? 1 : 0) >= 3
  ) {
    rawPose = 'open';
  } else {
    // Ambiguous mid-transition: lean toward pinch if close, else open
    rawPose = pinchRatio < PINCH_RELEASE_RATIO ? 'pinch' : 'open';
  }

  // Mirror X so moving hand right moves cursor right
  const thumbImg = imageLandmarks[4];
  const indexImg = imageLandmarks[8];
  const palmImg = imageLandmarks[9];

  // For point pose, anchor cursor near index tip; otherwise thumb-index pinch midpoint (steadier)
  const rawAnchorX = rawPose === 'point' ? 1 - indexImg.x : 1 - (thumbImg.x + indexImg.x) * 0.5;
  const rawAnchorY = rawPose === 'point' ? indexImg.y : (thumbImg.y + indexImg.y) * 0.5;

  const x = remap(rawAnchorX, BOX_X_MIN, BOX_X_MAX);
  const y = remap(rawAnchorY, BOX_Y_MIN, BOX_Y_MAX);
  const palmX = remap(1 - palmImg.x, BOX_X_MIN, BOX_X_MAX);
  const palmY = remap(palmImg.y, BOX_Y_MIN, BOX_Y_MAX);

  // Edge proximity on mirrored full camera frame
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (let i = 0; i < imageLandmarks.length; i++) {
    const mx = 1 - imageLandmarks[i].x;
    const my = imageLandmarks[i].y;
    if (mx < minX) minX = mx;
    if (mx > maxX) maxX = mx;
    if (my < minY) minY = my;
    if (my > maxY) maxY = my;
  }

  const edges: EdgeProximity = {
    left: clamp01((EDGE_MARGIN - minX) / EDGE_MARGIN),
    right: clamp01((maxX - (1 - EDGE_MARGIN)) / EDGE_MARGIN),
    top: clamp01((EDGE_MARGIN - minY) / EDGE_MARGIN),
    bottom: clamp01((maxY - (1 - EDGE_MARGIN)) / EDGE_MARGIN),
  };

  return {
    id,
    x,
    y,
    palmX,
    palmY,
    pinchRatio,
    rawPose,
    edges,
  };
}
