import type { ChartPoint } from '../worker/types';

export class HrPreviewChart {
  private readonly canvas: HTMLCanvasElement;
  private readonly readoutEl: HTMLElement;
  private points: ChartPoint[] = [];
  private hoverIndex: number | null = null;
  private readonly resizeObserver: ResizeObserver;

  private readonly padLeft = 48;
  private readonly padRight = 18;
  private readonly padTop = 18;
  private readonly padBottom = 30;

  constructor(canvas: HTMLCanvasElement, readoutEl: HTMLElement) {
    this.canvas = canvas;
    this.readoutEl = readoutEl;

    this.resizeObserver = new ResizeObserver(() => this.draw());
    if (this.canvas.parentElement) {
      this.resizeObserver.observe(this.canvas.parentElement);
    }

    this.bindPointerEvents();
  }

  public destroy(): void {
    this.resizeObserver.disconnect();
  }

  public setData(points: ChartPoint[]): void {
    this.points = points;
    this.hoverIndex = null;
    this.updateDefaultReadout();
    this.draw();
  }

  private updateDefaultReadout(): void {
    if (this.points.length === 0) {
      this.readoutEl.textContent = 'Keine Datenpunkte vorhanden.';
      return;
    }
    const anchorCount = this.points.filter((p) => p.isAnchor).length;
    this.readoutEl.textContent = `Vorschau bereit: ${this.points.length.toLocaleString('de-DE')} Trackpoints (${anchorCount} Watch-Stützpunkte) — Maus/Finger über den Graphen bewegen für Details.`;
  }

  private bindPointerEvents(): void {
    const handleMove = (clientX: number) => {
      if (this.points.length === 0) return;
      const rect = this.canvas.getBoundingClientRect();
      const plotWidth = rect.width - this.padLeft - this.padRight;
      if (plotWidth <= 0) return;

      const relX = Math.max(0, Math.min(plotWidth, clientX - rect.left - this.padLeft));
      const ratio = relX / plotWidth;
      const startTime = this.points[0].timeMs;
      const endTime = this.points[this.points.length - 1].timeMs;
      const targetTime = startTime + ratio * (endTime - startTime);

      const nearestIdx = this.findNearestIndex(targetTime);
      if (nearestIdx !== this.hoverIndex) {
        this.hoverIndex = nearestIdx;
        this.updateHoverReadout(this.points[nearestIdx]);
        this.draw();
      }
    };

    this.canvas.addEventListener('mousemove', (e) => handleMove(e.clientX));
    this.canvas.addEventListener('mouseleave', () => {
      this.hoverIndex = null;
      this.updateDefaultReadout();
      this.draw();
    });

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length > 0) {
          handleMove(e.touches[0].clientX);
        }
      },
      { passive: true }
    );
  }

  private findNearestIndex(targetTimeMs: number): number {
    let low = 0;
    let high = this.points.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.points[mid].timeMs < targetTimeMs) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    if (low > 0) {
      const prevDiff = Math.abs(this.points[low - 1].timeMs - targetTimeMs);
      const currDiff = Math.abs(this.points[low].timeMs - targetTimeMs);
      if (prevDiff < currDiff) return low - 1;
    }
    return low;
  }

  private updateHoverReadout(point: ChartPoint): void {
    const timeStr = new Date(point.timeMs).toISOString().slice(11, 19) + ' UTC';
    const sourceLabel = point.isAnchor ? 'Watch-Messpunkt (2-Min)' : 'Cubic Spline interpoliert';
    const distPart =
      point.distanceMeters !== null
        ? ` | Distanz: ${(point.distanceMeters / 1000).toFixed(2)} km`
        : '';
    const altPart =
      point.altitudeMeters !== null ? ` | Höhe: ${Math.round(point.altitudeMeters)} m` : '';

    this.readoutEl.textContent = `Zeit: ${timeStr} | Puls: ${point.bpm} BPM (${sourceLabel})${distPart}${altPart}`;
  }

  public draw(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;

    const width = parent.clientWidth;
    const height = parent.clientHeight;
    if (width === 0 || height === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);

    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    if (this.points.length === 0) return;

    const plotLeft = this.padLeft;
    const plotRight = width - this.padRight;
    const plotTop = this.padTop;
    const plotBottom = height - this.padBottom;
    const plotWidth = Math.max(1, plotRight - plotLeft);
    const plotHeight = Math.max(1, plotBottom - plotTop);

    let minBpm = Infinity;
    let maxBpm = -Infinity;
    for (const p of this.points) {
      if (p.bpm < minBpm) minBpm = p.bpm;
      if (p.bpm > maxBpm) maxBpm = p.bpm;
    }

    const yMin = Math.max(30, Math.floor((minBpm - 8) / 10) * 10);
    const yMax = Math.min(235, Math.ceil((maxBpm + 8) / 10) * 10);
    const yRange = Math.max(10, yMax - yMin);

    const startTime = this.points[0].timeMs;
    const endTime = this.points[this.points.length - 1].timeMs;
    const timeRange = Math.max(1, endTime - startTime);

    const toX = (t: number) => plotLeft + ((t - startTime) / timeRange) * plotWidth;
    const toY = (bpm: number) => plotBottom - ((bpm - yMin) / yRange) * plotHeight;

    // Horizontal gridlines & Y-axis labels
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const gridSteps = 4;
    for (let i = 0; i <= gridSteps; i++) {
      const bpmVal = Math.round(yMin + (yRange * i) / gridSteps);
      const y = toY(bpmVal);
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();
      ctx.fillText(`${bpmVal}`, plotLeft - 8, y);
    }

    // X-axis time ticks
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xTicks = Math.min(5, Math.max(2, Math.floor(plotWidth / 120)));
    for (let i = 0; i <= xTicks; i++) {
      const t = startTime + (timeRange * i) / xTicks;
      const x = toX(t);
      const label = new Date(t).toISOString().slice(11, 16);
      ctx.fillText(label, x, plotBottom + 8);
    }

    // Downsample line path if huge activity (> 3000 points) for smooth 60fps rendering
    const stride = Math.max(1, Math.floor(this.points.length / 3000));

    // Area gradient fill under spline curve
    const gradient = ctx.createLinearGradient(0, plotTop, 0, plotBottom);
    gradient.addColorStop(0, 'rgba(16, 185, 129, 0.28)');
    gradient.addColorStop(1, 'rgba(16, 185, 129, 0.01)');

    ctx.beginPath();
    ctx.moveTo(toX(this.points[0].timeMs), plotBottom);
    for (let i = 0; i < this.points.length; i += stride) {
      ctx.lineTo(toX(this.points[i].timeMs), toY(this.points[i].bpm));
    }
    const lastPt = this.points[this.points.length - 1];
    ctx.lineTo(toX(lastPt.timeMs), toY(lastPt.bpm));
    ctx.lineTo(toX(lastPt.timeMs), plotBottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    // Cubic spline stroke
    ctx.beginPath();
    ctx.moveTo(toX(this.points[0].timeMs), toY(this.points[0].bpm));
    for (let i = 1; i < this.points.length; i += stride) {
      ctx.lineTo(toX(this.points[i].timeMs), toY(this.points[i].bpm));
    }
    ctx.lineTo(toX(lastPt.timeMs), toY(lastPt.bpm));
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Discrete Watch HR anchor dots
    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#0b1120';
    ctx.lineWidth = 1.2;
    for (const p of this.points) {
      if (!p.isAnchor) continue;
      const x = toX(p.timeMs);
      const y = toY(p.bpm);
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Hover crosshair & active marker
    if (this.hoverIndex !== null && this.points[this.hoverIndex]) {
      const hp = this.points[this.hoverIndex];
      const hx = toX(hp.timeMs);
      const hy = toY(hp.bpm);

      ctx.strokeStyle = 'rgba(248, 250, 252, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, plotTop);
      ctx.lineTo(hx, plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = hp.isAnchor ? '#f59e0b' : '#38bdf8';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}
