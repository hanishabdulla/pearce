import './style.css';
import { ModelViewer } from './scene/viewer';
import { HandTracker } from './tracking/handTracker';
import { GestureEngine, actionLabel } from './gestures/engine';
import { HudRenderer } from './ui/hud';
import { MicroSfx } from './ui/sfx';
import { MODEL_CATALOG, loadModelFromUrl, loadModelsFromFiles, type LoadedModelResult } from './loaders/load';
import {
  DEFAULT_DIAGRAM_PARAMS,
  analyzeDiagram,
  build3DFromDiagram,
  createSampleDiagram,
  decodeImageFile,
  renderDiagramPreview,
  type ConvertMode,
  type Diagram2DParams,
  type DiagramAnalysis,
  type InputStyle,
  type OrientationPreset,
} from './loaders/diagram2d';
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
const btn2D = document.getElementById('btn-2d')!;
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
const diagramFileInput = document.getElementById('diagram-file-input') as HTMLInputElement;

// Parts drawer elements
const partsDrawer = document.getElementById('parts-drawer')!;
const partsCountEl = document.getElementById('parts-count')!;
const partsListEl = document.getElementById('parts-list')!;
const partsTransformBar = document.getElementById('parts-transform-bar')!;
const btnIsolate = document.getElementById('btn-isolate')!;
const btnShowAll = document.getElementById('btn-show-all')!;
const btnPartRx = document.getElementById('btn-part-rx')!;
const btnPartRy = document.getElementById('btn-part-ry')!;
const btnPartRz = document.getElementById('btn-part-rz')!;
const btnPartSmaller = document.getElementById('btn-part-smaller')!;
const btnPartBigger = document.getElementById('btn-part-bigger')!;
const btnPartDelete = document.getElementById('btn-part-delete')!;

// 2D -> 3D Modal elements
const diagramModal = document.getElementById('diagram-modal')!;
const diagramSourceName = document.getElementById('diagram-source-name')!;
const diagramPreview = document.getElementById('diagram-preview') as HTMLCanvasElement;
const diagramStats = document.getElementById('diagram-stats')!;
const diagramRec = document.getElementById('diagram-rec')!;
const btnDiagramClose = document.getElementById('btn-diagram-close')!;
const btnDiagramUpload = document.getElementById('btn-diagram-upload')!;
const btnSampleFlange = document.getElementById('btn-sample-flange')!;
const btnSampleNozzle = document.getElementById('btn-sample-nozzle')!;
const btnDiagramAdd = document.getElementById('btn-diagram-add')!;
const btnDiagramReplace = document.getElementById('btn-diagram-replace')!;

const slThickness = document.getElementById('sl-thickness') as HTMLInputElement;
const slThreshold = document.getElementById('sl-threshold') as HTMLInputElement;
const slSmooth = document.getElementById('sl-smooth') as HTMLInputElement;
const slSize = document.getElementById('sl-size') as HTMLInputElement;
const valThickness = document.getElementById('val-thickness')!;
const valThreshold = document.getElementById('val-threshold')!;
const valSmooth = document.getElementById('val-smooth')!;
const valSize = document.getElementById('val-size')!;
const chkBevel = document.getElementById('chk-bevel') as HTMLInputElement;
const chkDenoise = document.getElementById('chk-denoise') as HTMLInputElement;

const dModePills = Array.from(document.querySelectorAll<HTMLButtonElement>('#diagram-mode-pills .pill'));
const dStylePills = Array.from(document.querySelectorAll<HTMLButtonElement>('#diagram-style-pills .pill'));
const dOrientPills = Array.from(document.querySelectorAll<HTMLButtonElement>('#diagram-orient-pills .pill'));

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

// 2D Diagram Synthesis State
let diagramSource: { gray: Uint8Array; width: number; height: number; name: string } | null = null;
let diagramAnalysis: DiagramAnalysis | null = null;
let diagramParams: Diagram2DParams = { ...DEFAULT_DIAGRAM_PARAMS };

function isImageFile(file: File): boolean {
  return /\.(jpe?g|png|webp|svg|bmp)$/i.test(file.name) || file.type.startsWith('image/');
}

// ------------------------------------------------------------------
// 2D CAD Diagram -> 3D Solid Synthesis Modal
// ------------------------------------------------------------------
function syncDiagramPills(): void {
  for (const b of dModePills) b.classList.toggle('active', b.dataset.dmode === diagramParams.mode);
  for (const b of dStylePills) b.classList.toggle('active', b.dataset.dstyle === diagramParams.inputStyle);
  for (const b of dOrientPills) b.classList.toggle('active', b.dataset.dorient === diagramParams.orientation);
  slThickness.value = String(diagramParams.thicknessRatio);
  valThickness.textContent = `${Math.round(diagramParams.thicknessRatio * 100)}%`;
  slThreshold.value = String(diagramParams.thresholdBias);
  valThreshold.textContent =
    Math.abs(diagramParams.thresholdBias) < 0.01
      ? 'AUTO'
      : `${diagramParams.thresholdBias > 0 ? '+' : ''}${Math.round(diagramParams.thresholdBias * 100)}`;
  slSmooth.value = String(diagramParams.smoothing);
  valSmooth.textContent = `${Math.round(diagramParams.smoothing * 100)}%`;
  slSize.value = String(diagramParams.assemblyScale);
  valSize.textContent = `${Math.round(diagramParams.assemblyScale * 100)}%`;
  chkBevel.checked = diagramParams.bevel;
  chkDenoise.checked = diagramParams.denoise;
}

function recomputeDiagram(applyAutoRecommendation = false): void {
  if (!diagramSource) return;
  diagramAnalysis = analyzeDiagram(
    diagramSource.gray,
    diagramSource.width,
    diagramSource.height,
    diagramParams,
  );
  if (applyAutoRecommendation) {
    diagramParams.mode = diagramAnalysis.recommendedMode;
    syncDiagramPills();
  }
  renderDiagramPreview(
    diagramPreview,
    diagramAnalysis,
    diagramParams,
    viewer.currentRenderMode === 'paper',
  );

  const symPct = Math.round(diagramAnalysis.symmetryScore * 100);
  diagramStats.textContent =
    `${diagramAnalysis.solidCount} SOLID · ${diagramAnalysis.holeCount} HOLES · ` +
    `${diagramAnalysis.detectedStyle.toUpperCase()} · SYM ${symPct}%`;
  diagramRec.textContent = `REC: ${diagramAnalysis.recommendedMode.toUpperCase()}`;
}

function openDiagramSource(src: { gray: Uint8Array; width: number; height: number; name: string }): void {
  diagramSource = src;
  diagramParams = { ...DEFAULT_DIAGRAM_PARAMS };
  diagramSourceName.textContent = src.name;
  diagramModal.classList.remove('hidden');
  syncDiagramPills();
  recomputeDiagram(true);
}

async function openDiagramFile(file: File): Promise<void> {
  try {
    const src = await decodeImageFile(file);
    openDiagramSource(src);
  } catch (err) {
    console.error(err);
    diagramStats.textContent = err instanceof Error ? err.message.toUpperCase() : 'IMAGE DECODE ERROR';
  }
}

function closeDiagramModal(): void {
  diagramModal.classList.add('hidden');
}

function commitDiagramToScene(addToExisting: boolean): void {
  if (!diagramSource || !diagramAnalysis) return;
  try {
    const group = build3DFromDiagram(diagramAnalysis, diagramParams, diagramSource.name);
    if (addToExisting) {
      const addedId = viewer.addPartToAssembly(group, diagramSource.name, diagramParams.assemblyScale);
      selectedPartId = addedId;
      // Switch to INSPECT mode & open parts drawer so user can immediately pinch-drag & orient the new piece
      setInteractionMode('INSPECT');
      if (!partsDrawer.classList.contains('open')) {
        togglePartsDrawer();
      } else {
        refreshPartsDrawer();
      }
      sfx.engage();
    } else {
      const parts = viewer.setModelFromObject(group, diagramSource.name);
      selectedPartId = null;
      modelFormatEl.textContent = '2D→3D';
      modelNameEl.textContent = diagramSource.name;
      modelMetaEl.textContent =
        `${parts} ${parts === 1 ? 'PART' : 'PARTS'} · ${diagramParams.mode.toUpperCase()} · FROM 2D CAD`;
      refreshPartsDrawer();
      sfx.modeSwitch();
    }
    closeDiagramModal();
  } catch (err) {
    console.error(err);
    diagramStats.textContent = err instanceof Error ? err.message.toUpperCase() : 'CONVERSION FAILED';
  }
}

// ------------------------------------------------------------------
// CAD Assembly Part Tree Drawer
// ------------------------------------------------------------------
function refreshPartsDrawer(): void {
  const summaries = viewer.getPartSummaries();
  partsCountEl.textContent = `ASSEMBLY · ${summaries.length} ${summaries.length === 1 ? 'SOLID' : 'SOLIDS'}`;
  partsListEl.innerHTML = '';
  partsTransformBar.classList.toggle('hidden', selectedPartId === null);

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
  const list = Array.from(files);
  if (list.length === 0) return;

  // If the drop contains a 2D image/diagram (and no .gltf companion), launch the 2D -> 3D synthesizer!
  const has3D = list.some((f) => /\.(step|stp|iges|igs|brep|brp|glb|gltf|stl|obj)$/i.test(f.name));
  const imgFile = list.find(isImageFile);
  if (!has3D && imgFile) {
    await openDiagramFile(imgFile);
    return;
  }

  const seq = ++loadSeq;
  modelFormatEl.textContent = 'CAD';
  modelNameEl.textContent = 'IMPORTING CAD MODEL…';
  modelMetaEl.textContent = 'OPENCASCADE / MESH LOADER';

  try {
    const res = await loadModelsFromFiles(list);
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
      'NO CAMERA FEED SHOWN · DROP .STEP / .IGES / .GLB / .STL OR 2D .JPG/.PNG CAD DIAGRAMS';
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
  if (!diagramModal.classList.contains('hidden') && diagramAnalysis) {
    renderDiagramPreview(diagramPreview, diagramAnalysis, diagramParams, mode === 'paper');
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

// 2D -> 3D Modal wiring
btn2D.addEventListener('click', () => {
  if (!diagramSource) {
    openDiagramSource(createSampleDiagram('flange'));
  } else {
    diagramModal.classList.remove('hidden');
    recomputeDiagram(false);
  }
});
btnDiagramClose.addEventListener('click', closeDiagramModal);
btnDiagramUpload.addEventListener('click', () => diagramFileInput.click());
diagramFileInput.addEventListener('change', () => {
  if (diagramFileInput.files && diagramFileInput.files[0]) {
    void openDiagramFile(diagramFileInput.files[0]);
    diagramFileInput.value = '';
  }
});
btnSampleFlange.addEventListener('click', () => openDiagramSource(createSampleDiagram('flange')));
btnSampleNozzle.addEventListener('click', () => openDiagramSource(createSampleDiagram('nozzle')));
btnDiagramAdd.addEventListener('click', () => commitDiagramToScene(true));
btnDiagramReplace.addEventListener('click', () => commitDiagramToScene(false));

for (const b of dModePills) {
  b.addEventListener('click', () => {
    diagramParams.mode = b.dataset.dmode as ConvertMode;
    syncDiagramPills();
    recomputeDiagram(false);
  });
}
for (const b of dStylePills) {
  b.addEventListener('click', () => {
    diagramParams.inputStyle = b.dataset.dstyle as InputStyle;
    syncDiagramPills();
    recomputeDiagram(false);
  });
}
for (const b of dOrientPills) {
  b.addEventListener('click', () => {
    diagramParams.orientation = b.dataset.dorient as OrientationPreset;
    syncDiagramPills();
  });
}
slThickness.addEventListener('input', () => {
  diagramParams.thicknessRatio = parseFloat(slThickness.value);
  valThickness.textContent = `${Math.round(diagramParams.thicknessRatio * 100)}%`;
});
slThreshold.addEventListener('input', () => {
  diagramParams.thresholdBias = parseFloat(slThreshold.value);
  valThreshold.textContent =
    Math.abs(diagramParams.thresholdBias) < 0.01
      ? 'AUTO'
      : `${diagramParams.thresholdBias > 0 ? '+' : ''}${Math.round(diagramParams.thresholdBias * 100)}`;
  recomputeDiagram(false);
});
slSmooth.addEventListener('input', () => {
  diagramParams.smoothing = parseFloat(slSmooth.value);
  valSmooth.textContent = `${Math.round(diagramParams.smoothing * 100)}%`;
  recomputeDiagram(false);
});
slSize.addEventListener('input', () => {
  diagramParams.assemblyScale = parseFloat(slSize.value);
  valSize.textContent = `${Math.round(diagramParams.assemblyScale * 100)}%`;
});
chkBevel.addEventListener('change', () => {
  diagramParams.bevel = chkBevel.checked;
});
chkDenoise.addEventListener('change', () => {
  diagramParams.denoise = chkDenoise.checked;
  recomputeDiagram(false);
});

// Parts drawer transform actions
btnIsolate.addEventListener('click', () => {
  viewer.toggleIsolateActivePart();
  refreshPartsDrawer();
});
btnShowAll.addEventListener('click', () => {
  selectedPartId = null;
  viewer.showAllParts();
  refreshPartsDrawer();
});
btnPartRx.addEventListener('click', () => viewer.rotatePinnedPart('x', Math.PI / 2));
btnPartRy.addEventListener('click', () => viewer.rotatePinnedPart('y', Math.PI / 2));
btnPartRz.addEventListener('click', () => viewer.rotatePinnedPart('z', Math.PI / 2));
btnPartSmaller.addEventListener('click', () => viewer.scalePinnedPart(0.85));
btnPartBigger.addEventListener('click', () => viewer.scalePinnedPart(1.18));
btnPartDelete.addEventListener('click', () => {
  if (viewer.removePinnedPart()) {
    selectedPartId = null;
    refreshPartsDrawer();
  }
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

// Drag & drop custom 3D CAD OR 2D JPG/PNG diagrams anywhere on viewport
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
  if (e.key === 'Escape' && !diagramModal.classList.contains('hidden')) {
    closeDiagramModal();
    return;
  }
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const k = e.key.toLowerCase();
  if (k === '1') setRenderMode('solid');
  else if (k === '2') setRenderMode('cad');
  else if (k === '3') setRenderMode('xray');
  else if (k === '4') setRenderMode('paper');
  else if (k === 'd') {
    if (!diagramSource) openDiagramSource(createSampleDiagram('flange'));
    else {
      diagramModal.classList.toggle('hidden');
      if (!diagramModal.classList.contains('hidden')) recomputeDiagram(false);
    }
  } else if (k === 'm') {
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
