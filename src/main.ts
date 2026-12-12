import './styles.css';
import { registerSW } from 'virtual:pwa-register';
import { HrPreviewChart } from './ui/hrChart';
import type {
  MergeResult,
  MergeWorkerRequest,
  MergeWorkerResponse,
  PlausibilityWarning,
} from './worker/types';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// DOM References
const tcxDropzone = document.getElementById('tcx-dropzone') as HTMLDivElement;
const tcxFileInput = document.getElementById('tcx-file-input') as HTMLInputElement;
const tcxFileMeta = document.getElementById('tcx-file-meta') as HTMLDivElement;

const tabHrFile = document.getElementById('tab-hr-file') as HTMLButtonElement;
const tabHrPaste = document.getElementById('tab-hr-paste') as HTMLButtonElement;
const hrDropzone = document.getElementById('hr-dropzone') as HTMLDivElement;
const hrFileInput = document.getElementById('hr-file-input') as HTMLInputElement;
const hrFileMeta = document.getElementById('hr-file-meta') as HTMLDivElement;
const hrPastePanel = document.getElementById('hr-paste-panel') as HTMLDivElement;
const hrJsonTextarea = document.getElementById('hr-json-textarea') as HTMLTextAreaElement;
const hrPasteMeta = document.getElementById('hr-paste-meta') as HTMLDivElement;

const optOverwriteHr = document.getElementById('opt-overwrite-hr') as HTMLInputElement;
const optUpdateLaps = document.getElementById('opt-update-laps') as HTMLInputElement;

const mergeBtn = document.getElementById('merge-btn') as HTMLButtonElement;
const mergeBtnSpinner = document.getElementById('merge-btn-spinner') as HTMLSpanElement;
const mergeBtnLabel = document.getElementById('merge-btn-label') as HTMLSpanElement;

const alertsContainer = document.getElementById('alerts-container') as HTMLDivElement;
const resultsSection = document.getElementById('results-section') as HTMLDivElement;

const kpiAnchors = document.getElementById('kpi-anchors') as HTMLElement;
const kpiMethod = document.getElementById('kpi-method') as HTMLElement;
const kpiInterpolated = document.getElementById('kpi-interpolated') as HTMLElement;
const kpiTotalTp = document.getElementById('kpi-total-tp') as HTMLElement;
const kpiHrRange = document.getElementById('kpi-hr-range') as HTMLElement;
const kpiClamped = document.getElementById('kpi-clamped') as HTMLElement;
const kpiDuration = document.getElementById('kpi-duration') as HTMLElement;
const kpiStructure = document.getElementById('kpi-structure') as HTMLElement;

const chartReadout = document.getElementById('chart-hover-readout') as HTMLDivElement;
const chartCanvas = document.getElementById('hr-preview-canvas') as HTMLCanvasElement;

const exportFilenameHint = document.getElementById('export-filename-hint') as HTMLParagraphElement;
const downloadTcxBtn = document.getElementById('download-tcx-btn') as HTMLButtonElement;
const downloadGpxBtn = document.getElementById('download-gpx-btn') as HTMLButtonElement;

const offlineBadge = document.getElementById('offline-badge') as HTMLSpanElement;
const offlineBadgeText = document.getElementById('offline-badge-text') as HTMLSpanElement;
const installPwaBtn = document.getElementById('install-pwa-btn') as HTMLButtonElement;

// Application State
let tcxContent: string | null = null;
let tcxOriginalFilename = 'activity.tcx';
let hrMode: 'file' | 'paste' = 'file';
let hrFileContent: string | null = null;
let lastMergeResult: MergeResult | null = null;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

const previewChart = new HrPreviewChart(chartCanvas, chartReadout);

// Dedicated Web Worker for non-blocking XML parsing & Cubic Spline calculation
const mergeWorker = new Worker(new URL('./worker/mergeWorker.ts', import.meta.url), {
  type: 'module',
});

// PWA Service Worker Registration & Offline Indicator
function initPwa(): void {
  const updateOnlineIndicator = () => {
    const dot = offlineBadge.querySelector('.dot');
    if (navigator.onLine) {
      dot?.classList.remove('dot-amber');
      dot?.classList.add('dot-emerald');
      offlineBadgeText.textContent = 'Offline-Ready (PWA aktiv)';
    } else {
      dot?.classList.remove('dot-emerald');
      dot?.classList.add('dot-amber');
      offlineBadgeText.textContent = 'Offline-Modus aktiv';
    }
  };

  registerSW({
    immediate: true,
    onOfflineReady() {
      updateOnlineIndicator();
    },
    onRegisteredSW() {
      updateOnlineIndicator();
    },
  });

  window.addEventListener('online', updateOnlineIndicator);
  window.addEventListener('offline', updateOnlineIndicator);

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    installPwaBtn.classList.remove('hidden');
  });

  installPwaBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    await deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installPwaBtn.classList.add('hidden');
  });
}

function getActiveHrContent(): string | null {
  if (hrMode === 'file') {
    return hrFileContent;
  }
  const pasted = hrJsonTextarea.value.trim();
  return pasted.length > 0 ? pasted : null;
}

function updateMergeButtonState(): void {
  const ready = Boolean(tcxContent && getActiveHrContent());
  mergeBtn.disabled = !ready;
}

function setProcessingState(isProcessing: boolean): void {
  mergeBtn.disabled = isProcessing;
  mergeBtnSpinner.classList.toggle('hidden', !isProcessing);
  mergeBtnLabel.textContent = isProcessing
    ? 'Verarbeite im Web Worker…'
    : 'Zusammenführen & Interpolieren';
}

function clearAlerts(): void {
  alertsContainer.innerHTML = '';
}

function renderAlert(level: 'error' | 'warning' | 'info', message: string): void {
  const div = document.createElement('div');
  div.className = `alert alert-${level}`;
  const icon = level === 'error' ? '⛔' : level === 'warning' ? '⚠️' : 'ℹ️';
  div.textContent = `${icon} ${message}`;
  alertsContainer.appendChild(div);
}

function renderWarnings(warnings: PlausibilityWarning[]): void {
  clearAlerts();
  for (const w of warnings) {
    renderAlert(w.level, w.message);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

async function handleTcxFile(file: File): Promise<void> {
  clearAlerts();
  try {
    const text = await file.text();
    tcxContent = text;
    tcxOriginalFilename = file.name;
    tcxDropzone.classList.add('has-file');
    tcxFileMeta.textContent = `✓ ${file.name} (${formatBytes(file.size)})`;
    tcxFileMeta.classList.remove('hidden');
  } catch (err) {
    tcxContent = null;
    renderAlert('error', `Fehler beim Lesen der TCX-Datei: ${String(err)}`);
  }
  updateMergeButtonState();
}

async function handleHrFile(file: File): Promise<void> {
  clearAlerts();
  try {
    const text = await file.text();
    hrFileContent = text;
    hrDropzone.classList.add('has-file');
    hrFileMeta.textContent = `✓ ${file.name} (${formatBytes(file.size)})`;
    hrFileMeta.classList.remove('hidden');
  } catch (err) {
    hrFileContent = null;
    renderAlert('error', `Fehler beim Lesen der JSON-Datei: ${String(err)}`);
  }
  updateMergeButtonState();
}

function bindDropzone(
  zone: HTMLElement,
  input: HTMLInputElement,
  onFileSelected: (file: File) => Promise<void>
): void {
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });

  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) {
      void onFileSelected(file);
    }
  });

  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('drag-over');
  });

  zone.addEventListener('dragleave', () => {
    zone.classList.remove('drag-over');
  });

  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void onFileSelected(file);
    }
  });
}

function switchHrMode(mode: 'file' | 'paste'): void {
  hrMode = mode;
  const isFile = mode === 'file';
  tabHrFile.classList.toggle('active', isFile);
  tabHrFile.setAttribute('aria-selected', String(isFile));
  tabHrPaste.classList.toggle('active', !isFile);
  tabHrPaste.setAttribute('aria-selected', String(!isFile));

  hrDropzone.classList.toggle('hidden', !isFile);
  hrPastePanel.classList.toggle('hidden', isFile);
  updateMergeButtonState();
}

function getBaseFilenameWithoutExt(filename: string): string {
  return filename.replace(/\.tcx$/i, '');
}

function triggerBlobDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function renderMergeResult(result: MergeResult): void {
  lastMergeResult = result;
  renderWarnings(result.warnings);

  const { stats } = result;
  kpiAnchors.textContent = `${stats.matchedAnchorCount} / ${stats.totalWatchSamplesInJson}`;
  kpiMethod.textContent =
    stats.interpolationMethod === 'cubic-spline'
      ? 'Methode: Natural Cubic Spline'
      : stats.interpolationMethod === 'linear-fallback'
        ? 'Methode: Lineare Interpolation'
        : 'Methode: Konstanter Wert';

  kpiInterpolated.textContent = stats.interpolatedCount.toLocaleString('de-DE');
  kpiTotalTp.textContent = `von ${stats.totalTrackpoints.toLocaleString('de-DE')} Trackpoints`;

  kpiHrRange.textContent = `${stats.minHr} / ${stats.avgHr} / ${stats.maxHr} bpm`;
  kpiClamped.textContent =
    stats.clampedPointsCount > 0
      ? `${stats.clampedPointsCount} Punkte geclampt`
      : 'Keine Ausreißer geclampt';

  kpiDuration.textContent = formatDuration(stats.durationSeconds);
  kpiStructure.textContent = `${stats.sport} • ${stats.lapCount} Lap(s) • ${stats.hasGpsData ? 'GPS aktiv' : 'Indoor / Kein GPS'}`;

  const baseName = getBaseFilenameWithoutExt(tcxOriginalFilename);
  exportFilenameHint.textContent = `Dateiname: updated_${baseName}.tcx${stats.hasGpsData ? ` | updated_${baseName}.gpx` : ''}`;

  downloadGpxBtn.disabled = !stats.hasGpsData || !result.gpxXml;
  downloadGpxBtn.title = stats.hasGpsData
    ? 'Als GPX 1.1 mit Garmin TrackPointExtension herunterladen'
    : 'GPX-Export benötigt GPS-Koordinaten in der TCX-Datei';

  resultsSection.classList.remove('hidden');
  previewChart.setData(result.chartPoints);
}

// Worker Message Listener
mergeWorker.onmessage = (event: MessageEvent<MergeWorkerResponse>) => {
  setProcessingState(false);
  updateMergeButtonState();

  const response = event.data;
  if (response.type === 'MERGE_ERROR') {
    resultsSection.classList.add('hidden');
    clearAlerts();
    renderAlert('error', response.error);
    return;
  }

  if (response.type === 'MERGE_SUCCESS') {
    renderMergeResult(response.result);
  }
};

mergeWorker.onerror = (event) => {
  setProcessingState(false);
  updateMergeButtonState();
  clearAlerts();
  renderAlert('error', `Web Worker Laufzeitfehler: ${event.message}`);
};

// Event Bindings
bindDropzone(tcxDropzone, tcxFileInput, handleTcxFile);
bindDropzone(hrDropzone, hrFileInput, handleHrFile);

tabHrFile.addEventListener('click', () => switchHrMode('file'));
tabHrPaste.addEventListener('click', () => switchHrMode('paste'));

hrJsonTextarea.addEventListener('input', () => {
  const val = hrJsonTextarea.value.trim();
  if (val.length > 0) {
    hrPasteMeta.textContent = `✓ ${formatBytes(new Blob([val]).size)} JSON-Text eingefügt`;
    hrPasteMeta.classList.remove('hidden');
  } else {
    hrPasteMeta.classList.add('hidden');
  }
  updateMergeButtonState();
});

mergeBtn.addEventListener('click', () => {
  const activeHr = getActiveHrContent();
  if (!tcxContent || !activeHr) return;

  clearAlerts();
  setProcessingState(true);

  const request: MergeWorkerRequest = {
    type: 'MERGE_REQUEST',
    tcxContent,
    hrJsonContent: activeHr,
    options: {
      overwriteExistingHr: optOverwriteHr.checked,
      updateLapSummaries: optUpdateLaps.checked,
    },
  };

  mergeWorker.postMessage(request);
});

downloadTcxBtn.addEventListener('click', () => {
  if (!lastMergeResult) return;
  const baseName = getBaseFilenameWithoutExt(tcxOriginalFilename);
  triggerBlobDownload(
    lastMergeResult.tcxXml,
    `updated_${baseName}.tcx`,
    'application/vnd.garmin.tcx+xml'
  );
});

downloadGpxBtn.addEventListener('click', () => {
  if (!lastMergeResult || !lastMergeResult.gpxXml) return;
  const baseName = getBaseFilenameWithoutExt(tcxOriginalFilename);
  triggerBlobDownload(lastMergeResult.gpxXml, `updated_${baseName}.gpx`, 'application/gpx+xml');
});

initPwa();
