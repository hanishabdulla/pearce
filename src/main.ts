import './style.css';
import { ModelViewer } from './scene/viewer';
import { HandTracker } from './tracking/handTracker';
import { GestureEngine, actionLabel } from './gestures/engine';
import { HudRenderer } from './ui/hud';
import { MicroSfx } from './ui/sfx';
import { MODEL_CATALOG, loadModelFromUrl, loadModelsFromFiles, type LoadedModelResult } from './loaders/load';
import type { ActiveAction, InteractionMode, RenderMode } from './types';

// DOM Elements
const glCanvas = document.getElementById('gl-canvas') as HTMLCanvasElement;
const hudCanvas = document.getElementById('hud-canvas') as HTMLCanvasElement;
const trackerVideo = document.getElementById('tracker-video') as HTMLVideoElement;

const modelFormatEl = document.getElementById('model-format')!;
const modelNameEl = document.getElementById('model-name')!;
const modelMetaEl = document.getElementById('model-meta')!;
const statusTextEl = document.getElementById('status-text')!;
const handsReadoutEl = document.getElementById('hands-readout')!;

const btnPrevModel = document.getElementById('btn-prev-model')!;
const btnNextModel = document.getElementById('btn-next-model')!;
const btnParts = document.getElementById('btn-parts')!;
const btnUpload = document.getElementById('btn-upload')!;
const btnCamera = document.getElementById('btn-camera')!;
const cameraDot = document.getElementById('camera-dot')!;
const cameraLabel = document.getElementById('camera-label')!;
const btnStartCta = document.getElementById('btn-start-cta')!;
const centerPrompt = document.getElementById('center-prompt')!;
const centerSub = document.getElementById('center-sub')!;
const dropOverlay = document.getElementById('drop-overlay')!;
const fileInput = document.getElementById('file-input') as HTMLInputElement;

const partsDrawer = document.getElementById('parts-drawer')!;
const partsCountEl = document.getElementById('parts-count')!;
const partsListEl = document.getElementById('parts-list')!;
const btnIsolate = document.getElementById('btn-isolate')!;
const btnShowAll = document.getElementById('btn-show-all')!;

const btnExplode = document.getElementById('btn-explode')!;
const btnReset = document.getElementById('btn-reset')!;
const btnAudio = document.getElementById('btn-audio')!;

const renderButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#render-modes .pill'));
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#interaction-modes .pill'));
const legendItems = Array.from(document.querySelectorAll<HTMLElement>('#gesture-legend .legend-item'));

// Core Subsystems
const viewer = new ModelViewer(glCanvas);
const tracker = new HandTracker(trackerVideo);
const gestures = new GestureEngine();
const hud = new HudRenderer(hudCanvas);
const sfx = new MicroSfx();

let catalogIndex = 0;
let trackingBusy = false;
let selectedPartId: number | null = null;
let loadSeq = 0;

// ------------------------------------------------------------------
// CAD Assembly Part Tree Drawer
// ------------------------------------------------------------------
function refreshPartsDrawer(): void {
  const summaries = viewer.getPartSummaries();
  partsCountEl.textContent = `ASSEMBLY · ${summaries.length} ${summaries.length === 1 ? 'SOLID' : 'SOLIDS'}`;
  partsListEl.innerHTML = '';

  for (const part of summaries) {
    const li = document.createElement('li');
    li.className = 'part-row';
    if (!part.visible) li.classList.add('hidden-part');
    if (selectedPartId === part.id) li.classList.add('selected');

    const visBtn = document.createElement('button');
    visBtn.className = 'part-vis-btn';
    visBtn.textContent = part.visible ? '●' : '○';
    visBtn.title = part.visible ? 'Hide solid' : 'Show solid';
    visBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewer.togglePartVisibility(part.id);
      refreshPartsDrawer();
    });

    const nameSpan = document.createElement('span');
    nameSpan.className = 'part-row-name';
    nameSpan.textContent = part.name;

    const dimSpan = document.createElement('span');
    dimSpan.className = 'part-row-dim';
    dimSpan.textContent = part.dimensions;

    li.append(visBtn, nameSpan, dimSpan);
    li.addEventListener('click', () => {
      selectedPartId = selectedPartId === part.id ? null : part.id;
      viewer.setPinnedPart(selectedPartId);
      refreshPartsDrawer();
    });

    partsListEl.appendChild(li);
  }
}

function togglePartsDrawer(): void {
  const open = partsDrawer.classList.toggle('open');
  btnParts.classList.toggle('active', open);
  if (open) refreshPartsDrawer();
}

// ------------------------------------------------------------------
// Model Loading (STEP / IGES / BREP via local OpenCASCADE + GLB / STL / OBJ)
// ------------------------------------------------------------------
function applyLoadedModel(res: LoadedModelResult, credit: string): void {
  const parts = viewer.setModel(res.root, res.mmPerUnit, res.hasRealUnits);
  selectedPartId = null;

  modelFormatEl.textContent = res.format;
  modelNameEl.textContent = res.name;

  const metaPieces: string[] = [`${parts} ${parts === 1 ? 'PART' : 'PARTS'}`];
  if (res.brepFaceCount > 0) {
    metaPieces.push(`${res.brepFaceCount} B-REP FACES`);
  } else {
    metaPieces.push(`${(res.triangleCount / 1000).toFixed(1)}K TRIS`);
  }
  if (res.hasRealUnits) {
    const [x, y, z] = res.envelopeMm;
    const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
    metaPieces.push(`${fmt(x)}×${fmt(y)}×${fmt(z)} MM`);
  }
  metaPieces.push(credit);
  modelMetaEl.textContent = metaPieces.join(' · ');

  refreshPartsDrawer();
}

async function loadCatalogModel(index: number): Promise<void> {
  const seq = ++loadSeq;
  catalogIndex = (index + MODEL_CATALOG.length) % MODEL_CATALOG.length;
  const item = MODEL_CATALOG[catalogIndex];
  modelFormatEl.textContent = item.format;
  modelNameEl.textContent = `TESSELLATING ${item.name}…`;
  modelMetaEl.textContent = item.format === 'STEP' || item.format === 'IGES' ? 'OPENCASCADE WASM' : '';

  try {
    const res = await loadModelFromUrl(item.url, item.name);
    if (seq !== loadSeq) return;
    applyLoadedModel(res, item.credit);
  } catch (err) {
    if (seq !== loadSeq) return;
    console.error(err);
    modelNameEl.textContent = `FAILED: ${item.name}`;
    modelMetaEl.textContent = err instanceof Error ? err.message : 'LOAD ERROR';
  }
}

async function handleDroppedFiles(files: FileList | File[]): Promise<void> {
  if (!files || files.length === 0) return;
  const seq = ++loadSeq;
  modelFormatEl.textContent = 'CAD';
  modelNameEl.textContent = 'IMPORTING CAD MODEL…';
  modelMetaEl.textContent = 'OPENCASCADE / MESH LOADER';

  try {
    const res = await loadModelsFromFiles(files);
    if (seq !== loadSeq) return;
    applyLoadedModel(res, 'LOCAL FILE');
  } catch (err) {
    if (seq !== loadSeq) return;
    console.error(err);
    modelNameEl.textContent = 'IMPORT FAILED';
    modelMetaEl.textContent = err instanceof Error ? err.message : 'UNSUPPORTED FORMAT';
  }
}

// ------------------------------------------------------------------
// Camera / Hand Tracking Toggle (Zero camera feed shown)
// ------------------------------------------------------------------
function updateCameraUi(state: 'off' | 'loading' | 'live' | 'error', errorMsg?: string): void {
  cameraDot.classList.remove('live', 'loading');
  if (state === 'live') {
    cameraDot.classList.add('live');
    cameraLabel.textContent = 'TRACKING LIVE';
    btnStartCta.textContent = 'RAISE A HAND';
    btnStartCta.classList.add('passive');
    centerSub.textContent = 'PINCH TO ROTATE · TWO PINCHES TO SCALE · TWO FISTS TO EXPLODE · OPEN PALM 1S FOR MODES';
  } else if (state === 'loading') {
    cameraDot.classList.add('loading');
    cameraLabel.textContent = 'INITIALIZING…';
    btnStartCta.textContent = 'LOADING HAND TRACKER…';
    btnStartCta.classList.add('passive');
  } else if (state === 'error') {
    cameraLabel.textContent = 'CAMERA BLOCKED';
    btnStartCta.textContent = 'RETRY HAND TRACKING';
    btnStartCta.classList.remove('passive');
    centerSub.textContent = errorMsg ?? 'ALLOW WEBCAM ACCESS OR USE MOUSE / KEYS AS FALLBACK';
    centerPrompt.classList.remove('hidden');
  } else {
    cameraLabel.textContent = 'TRACKING OFF';
    btnStartCta.textContent = 'ENABLE HAND TRACKING';
    btnStartCta.classList.remove('passive');
    centerSub.textContent =
      'NO CAMERA FEED SHOWN · LOCAL OPENCASCADE CAD ENGINE · DROP .STEP / .IGES / .BREP / .GLB / .STL / .OBJ';
    centerPrompt.classList.remove('hidden');
  }
}

async function toggleTracking(): Promise<void> {
  if (trackingBusy) return;
  if (tracker.isRunning) {
    tracker.stop();
    gestures.reset();
    updateCameraUi('off');
    return;
  }

  trackingBusy = true;
  updateCameraUi('loading');
  try {
    await tracker.start();
    updateCameraUi('live');
    sfx.engage();
  } catch (err) {
    console.error('Hand tracking failed:', err);
    const msg = err instanceof Error ? err.message : 'WEBCAM UNAVAILABLE';
    updateCameraUi('error', `${msg.toUpperCase()} · MOUSE & KEYBOARD ACTIVE`);
  } finally {
    trackingBusy = false;
  }
}

// ------------------------------------------------------------------
// Mode / Render Sync
// ------------------------------------------------------------------
function setRenderMode(mode: RenderMode): void {
  viewer.setRenderMode(mode);
  for (const btn of renderButtons) {
    btn.classList.toggle('active', btn.dataset.render === mode);
  }
}

function setInteractionMode(mode: InteractionMode): void {
  viewer.setInteractionMode(mode);
  for (const btn of modeButtons) {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  }
}

function highlightLegend(action: ActiveAction): void {
  let key = '';
  if (action === 'rotate') key = 'rotate';
  else if (action === 'scale') key = 'scale';
  else if (action === 'explode') key = 'explode';
  else if (action === 'section' || action === 'inspect_hover' || action === 'inspect_grab') key = 'point';
  else if (action === 'dwell') key = 'dwell';

  for (const el of legendItems) {
    el.classList.toggle('active', el.dataset.action === key);
  }
}

// ------------------------------------------------------------------
// UI Event Wiring
// ------------------------------------------------------------------
btnPrevModel.addEventListener('click', () => void loadCatalogModel(catalogIndex - 1));
btnNextModel.addEventListener('click', () => void loadCatalogModel(catalogIndex + 1));
btnParts.addEventListener('click', () => togglePartsDrawer());
btnCamera.addEventListener('click', () => void toggleTracking());
btnStartCta.addEventListener('click', () => {
  if (!tracker.isRunning) void toggleTracking();
});

btnIsolate.addEventListener('click', () => {
  viewer.toggleIsolateActivePart();
  refreshPartsDrawer();
});

btnShowAll.addEventListener('click', () => {
  selectedPartId = null;
  viewer.showAllParts();
  refreshPartsDrawer();
});

btnUpload.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files && fileInput.files.length > 0) {
    void handleDroppedFiles(fileInput.files);
    fileInput.value = '';
  }
});

btnExplode.addEventListener('click', () => {
  viewer.toggleExplode();
  sfx.engage();
});

btnReset.addEventListener('click', () => {
  selectedPartId = null;
  viewer.resetView(false);
  refreshPartsDrawer();
  sfx.reset();
});

btnAudio.classList.add('active');
btnAudio.addEventListener('click', () => {
  const on = sfx.toggle();
  btnAudio.classList.toggle('active', on);
});

for (const btn of renderButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.render as RenderMode;
    setRenderMode(mode);
  });
}

for (const btn of modeButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode as InteractionMode;
    setInteractionMode(mode);
    sfx.modeSwitch();
  });
}

// Drag & drop custom CAD / 3D models anywhere on viewport
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropOverlay.classList.add('visible');
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.classList.remove('visible');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.remove('visible');
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    void handleDroppedFiles(e.dataTransfer.files);
  }
});

// Keyboard shortcuts (complete demo fallback)
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const k = e.key.toLowerCase();
  if (k === '1') setRenderMode('solid');
  else if (k === '2') setRenderMode('cad');
  else if (k === '3') setRenderMode('xray');
  else if (k === '4') setRenderMode('paper');
  else if (k === 'm') {
    const next = viewer.cycleInteractionMode();
    setInteractionMode(next);
    sfx.modeSwitch();
  } else if (k === 'p') {
    togglePartsDrawer();
  } else if (k === 'i') {
    viewer.toggleIsolateActivePart();
    refreshPartsDrawer();
  } else if (k === 'e') {
    viewer.toggleExplode();
    sfx.engage();
  } else if (k === 'r') {
    selectedPartId = null;
    viewer.resetView(false);
    refreshPartsDrawer();
    sfx.reset();
  } else if (k === 'a') {
    const on = sfx.toggle();
    btnAudio.classList.toggle('active', on);
  } else if (e.key === 'ArrowRight') {
    void loadCatalogModel(catalogIndex + 1);
  } else if (e.key === 'ArrowLeft') {
    void loadCatalogModel(catalogIndex - 1);
  } else if (e.code === 'Space') {
    e.preventDefault();
    void toggleTracking();
  }
});

// ------------------------------------------------------------------
// Main 60fps Render & Interaction Loop (decoupled from 30Hz tracker)
// ------------------------------------------------------------------
let prevTime = performance.now();

function tick(now: number): void {
  requestAnimationFrame(tick);
  const dt = Math.min((now - prevTime) / 1000, 0.05);
  prevTime = now;

  const snapshot = tracker.getSnapshot(now);
  const gFrame = gestures.update(
    snapshot,
    viewer.currentInteractionMode,
    viewer.explodeFactor,
    viewer.hasHoveredPart,
  );

  // Discrete sound & mode triggers
  if (gFrame.clutchStarted) sfx.engage();
  if (gFrame.clutchReleased) sfx.release();
  if (gFrame.cycleModeTriggered) {
    const next = viewer.cycleInteractionMode();
    setInteractionMode(next);
    sfx.modeSwitch();
  }
  if (gFrame.resetTriggered) {
    selectedPartId = null;
    viewer.resetView(false);
    refreshPartsDrawer();
    sfx.reset();
  }

  viewer.applyGestureFrame(gFrame, now, dt);
  viewer.render(now, dt, snapshot.activeCount);

  const showCallout = viewer.currentInteractionMode === 'INSPECT' || selectedPartId !== null;
  const callout = showCallout ? viewer.getActivePartCallout() : null;
  hud.render(snapshot, gFrame, callout, viewer.currentRenderMode === 'paper');

  // Update minimal HUD readouts
  handsReadoutEl.textContent = `HANDS ${snapshot.activeCount}`;
  highlightLegend(gFrame.action);

  if (viewer.currentInteractionMode === 'SECTION') {
    const val = viewer.sectionOffsetMm.toFixed(1);
    const sign = viewer.sectionOffsetMm >= 0 ? '+' : '';
    const unit = viewer.usesRealUnits ? 'MM' : 'U';
    statusTextEl.textContent = `SECTION · Y ${sign}${val} ${unit}`;
  } else if (callout) {
    statusTextEl.textContent = `INSPECT · ${callout.name}`;
  } else if (viewer.explodeFactor > 0.02 && gFrame.action === 'idle') {
    statusTextEl.textContent = `${viewer.currentInteractionMode} · EXPLODE ${Math.round(viewer.explodeFactor * 100)}%`;
  } else {
    statusTextEl.textContent = actionLabel(gFrame.action, viewer.currentInteractionMode);
  }

  // Hide center prompt as soon as hands are visible
  if (tracker.isRunning) {
    centerPrompt.classList.toggle('hidden', snapshot.activeCount > 0);
  }
}

// Boot on the real STEP AP214 Mechanical Assembly
void loadCatalogModel(0);
requestAnimationFrame(tick);
