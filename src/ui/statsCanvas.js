/**
 * Native Canvas 2D live histogram of standardized log-returns overlaid with N(0,1) PDF.
 * Highlights fat tails (|z| > 2.5) in discrete amber (#D99B26) to expose excess kurtosis.
 */

const COLORS = {
  bg: '#0E0E0E',
  grid: '#222222',
  border: '#262626',
  text: '#EAEAEA',
  secondary: '#8A8A8A',
  muted: '#595959',
  barFill: '#2A2A2A',
  barStroke: '#595959',
  amber: '#D99B26',
  amberFill: 'rgba(217, 155, 38, 0.30)',
};

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);
const MIN_Z = -5;
const MAX_Z = 5;
const BIN_COUNT = 36;

export class StatsCanvas {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement|null} readoutEl
   */
  constructor(canvas, readoutEl = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.readoutEl = readoutEl;

    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    // Reusable typed array to avoid per-frame allocations.
    this.bins = new Float64Array(BIN_COUNT);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas.parentElement);
    this.resize();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(80, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  /**
   * Render standardized return distribution vs Gaussian N(0,1).
   * @param {import('../simulation/marketSim.js').MarketSimulation} sim
   */
  render(sim) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) return;

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    const padLeft = 8;
    const axisRight = 40;
    const padTop = 18;
    const axisBottom = 18;
    const plotW = Math.max(40, w - padLeft - axisRight);
    const plotH = Math.max(30, h - padTop - axisBottom);
    const plotBottom = padTop + plotH;

    const stats = sim.getReturnStats();
    const bins = this.bins;
    bins.fill(0);

    const binWidthZ = (MAX_Z - MIN_Z) / BIN_COUNT;
    const n = sim.logReturns.length;

    if (n >= 5 && stats.std > 1e-12) {
      for (let i = 0; i < n; i += 1) {
        const z = (sim.logReturns.get(i) - stats.mean) / stats.std;
        if (!Number.isFinite(z)) continue;
        const clampedIdx = Math.max(0, Math.min(BIN_COUNT - 1, Math.floor((z - MIN_Z) / binWidthZ)));
        bins[clampedIdx] += 1;
      }
      // Convert counts to probability density.
      const norm = n * binWidthZ;
      for (let i = 0; i < BIN_COUNT; i += 1) {
        bins[i] /= norm;
      }
    }

    let maxDensity = 0.45;
    for (let i = 0; i < BIN_COUNT; i += 1) {
      if (bins[i] > maxDensity) maxDensity = bins[i];
    }
    maxDensity *= 1.12;

    const zToX = (z) => padLeft + ((z - MIN_Z) / (MAX_Z - MIN_Z)) * plotW;
    const dToY = (d) => plotBottom - (d / maxDensity) * plotH;

    // Gridlines.
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let z = -4; z <= 4; z += 2) {
      const x = Math.round(zToX(z)) + 0.5;
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, plotBottom);
    }
    for (let i = 1; i <= 2; i += 1) {
      const y = Math.round(padTop + (i / 3) * plotH) + 0.5;
      ctx.moveTo(padLeft, y);
      ctx.lineTo(w - axisRight, y);
    }
    ctx.stroke();

    // Axes lines.
    ctx.strokeStyle = COLORS.border;
    ctx.beginPath();
    const axisX = Math.round(w - axisRight) + 0.5;
    ctx.moveTo(axisX, 0);
    ctx.lineTo(axisX, h);
    const botY = Math.round(plotBottom) + 0.5;
    ctx.moveTo(0, botY);
    ctx.lineTo(w, botY);
    ctx.stroke();

    // Histogram bars.
    const pxPerBin = plotW / BIN_COUNT;
    for (let i = 0; i < BIN_COUNT; i += 1) {
      const density = bins[i];
      if (density <= 0) continue;
      const zCenter = MIN_Z + (i + 0.5) * binWidthZ;
      const isTail = Math.abs(zCenter) >= 2.5;
      const x = padLeft + i * pxPerBin;
      const y = dToY(density);
      const bh = Math.max(1, plotBottom - y);

      ctx.fillStyle = isTail ? COLORS.amberFill : COLORS.barFill;
      ctx.strokeStyle = isTail ? COLORS.amber : COLORS.barStroke;
      ctx.lineWidth = 1;
      ctx.fillRect(Math.round(x) + 0.5, Math.round(y), Math.max(1, Math.floor(pxPerBin - 1)), Math.round(bh));
      ctx.strokeRect(Math.round(x) + 0.5, Math.round(y), Math.max(1, Math.floor(pxPerBin - 1)), Math.round(bh));
    }

    // Standard Normal PDF N(0,1) reference curve.
    ctx.strokeStyle = COLORS.text;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const steps = 64;
    for (let i = 0; i <= steps; i += 1) {
      const z = MIN_Z + (i / steps) * (MAX_Z - MIN_Z);
      const pdf = INV_SQRT_2PI * Math.exp(-0.5 * z * z);
      const x = zToX(z);
      const y = dToY(pdf);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Axis labels.
    ctx.font = '10px "JetBrains Mono", "SF Mono", Consolas, monospace';
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let z = -4; z <= 4; z += 2) {
      ctx.fillText(z === 0 ? '0σ' : `${z > 0 ? '+' : ''}${z}σ`, zToX(z), plotBottom + 4);
    }

    ctx.fillStyle = COLORS.secondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(maxDensity.toFixed(2), w - axisRight + 5, padTop + 4);
    ctx.fillText((maxDensity * 0.5).toFixed(2), w - axisRight + 5, padTop + plotH * 0.5);
    ctx.fillText('0.00', w - axisRight + 5, plotBottom - 4);

    if (this.readoutEl) {
      const kStr = `${stats.excessKurtosis >= 0 ? '+' : ''}${stats.excessKurtosis.toFixed(2)}`;
      this.readoutEl.textContent = `N ${stats.n}  κ_ex ${kStr}  σ ${(stats.std * 100).toFixed(2)}%`;
    }
  }
}
