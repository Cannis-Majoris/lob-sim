/**
 * Native Canvas 2D real-time cumulative Bid/Ask market depth curve renderer.
 */

const COLORS = {
  bg: '#0E0E0E',
  grid: '#222222',
  border: '#262626',
  text: '#EAEAEA',
  secondary: '#8A8A8A',
  muted: '#595959',
  bid: '#26A69A',
  bidFill: 'rgba(38, 166, 154, 0.14)',
  ask: '#EF5350',
  askFill: 'rgba(239, 83, 80, 0.14)',
};

export class DepthCanvas {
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
    this.hoverX = null;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas.parentElement);

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hoverX = e.clientX - rect.left;
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverX = null;
    });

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
   * Render cumulative bid/ask step curves.
   * @param {import('../simulation/marketSim.js').MarketSimulation} sim
   */
  render(sim) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) return;

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    const depth = sim.book.getDepth(15);
    const mid = sim.getReferencePrice();

    const padLeft = 8;
    const axisRight = 48;
    const padTop = 18;
    const axisBottom = 18;
    const plotW = Math.max(40, w - padLeft - axisRight);
    const plotH = Math.max(30, h - padTop - axisBottom);
    const plotBottom = padTop + plotH;

    // Symmetric price span around mid.
    let halfSpan = 0.25;
    if (depth.bids.length > 0) {
      halfSpan = Math.max(halfSpan, mid - depth.bids[depth.bids.length - 1].price);
    }
    if (depth.asks.length > 0) {
      halfSpan = Math.max(halfSpan, depth.asks[depth.asks.length - 1].price - mid);
    }
    halfSpan *= 1.08;
    const minP = mid - halfSpan;
    const maxP = mid + halfSpan;
    const maxVol = Math.max(depth.maxCumulative * 1.12, 100);

    const priceToX = (p) => padLeft + ((p - minP) / (maxP - minP)) * plotW;
    const volToY = (v) => plotBottom - (v / maxVol) * plotH;

    // Internal grid lines.
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const hTicks = 3;
    for (let i = 0; i <= hTicks; i += 1) {
      const y = Math.round(padTop + (i / hTicks) * plotH) + 0.5;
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

    // Right cumulative volume labels.
    ctx.font = '10px "JetBrains Mono", "SF Mono", Consolas, monospace';
    ctx.fillStyle = COLORS.secondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= hTicks; i += 1) {
      const v = maxVol * (1 - i / hTicks);
      const y = padTop + (i / hTicks) * plotH;
      const label = v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`;
      ctx.fillText(label, w - axisRight + 5, y);
    }

    // Bottom price ticks.
    ctx.textBaseline = 'top';
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = 'left';
    ctx.fillText(minP.toFixed(2), padLeft, plotBottom + 4);
    ctx.textAlign = 'center';
    ctx.fillText(mid.toFixed(2), priceToX(mid), plotBottom + 4);
    ctx.textAlign = 'right';
    ctx.fillText(maxP.toFixed(2), w - axisRight, plotBottom + 4);

    // Mid-price dashed divider.
    const midX = Math.round(priceToX(mid)) + 0.5;
    ctx.save();
    ctx.strokeStyle = COLORS.muted;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(midX, padTop);
    ctx.lineTo(midX, plotBottom);
    ctx.stroke();
    ctx.restore();

    // Bid step area (from best bid outward to left edge).
    if (depth.bids.length > 0) {
      ctx.beginPath();
      const firstX = priceToX(depth.bids[0].price);
      ctx.moveTo(firstX, plotBottom);
      let prevCum = 0;
      for (let i = 0; i < depth.bids.length; i += 1) {
        const lvl = depth.bids[i];
        const x = priceToX(lvl.price);
        ctx.lineTo(x, volToY(prevCum));
        ctx.lineTo(x, volToY(lvl.cumulative));
        prevCum = lvl.cumulative;
      }
      ctx.lineTo(padLeft, volToY(prevCum));
      ctx.lineTo(padLeft, plotBottom);
      ctx.closePath();
      ctx.fillStyle = COLORS.bidFill;
      ctx.fill();

      ctx.beginPath();
      prevCum = 0;
      for (let i = 0; i < depth.bids.length; i += 1) {
        const lvl = depth.bids[i];
        const x = priceToX(lvl.price);
        if (i === 0) ctx.moveTo(x, volToY(0));
        else ctx.lineTo(x, volToY(prevCum));
        ctx.lineTo(x, volToY(lvl.cumulative));
        prevCum = lvl.cumulative;
      }
      ctx.lineTo(padLeft, volToY(prevCum));
      ctx.strokeStyle = COLORS.bid;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Ask step area (from best ask outward to right edge).
    if (depth.asks.length > 0) {
      ctx.beginPath();
      const firstX = priceToX(depth.asks[0].price);
      ctx.moveTo(firstX, plotBottom);
      let prevCum = 0;
      for (let i = 0; i < depth.asks.length; i += 1) {
        const lvl = depth.asks[i];
        const x = priceToX(lvl.price);
        ctx.lineTo(x, volToY(prevCum));
        ctx.lineTo(x, volToY(lvl.cumulative));
        prevCum = lvl.cumulative;
      }
      ctx.lineTo(w - axisRight, volToY(prevCum));
      ctx.lineTo(w - axisRight, plotBottom);
      ctx.closePath();
      ctx.fillStyle = COLORS.askFill;
      ctx.fill();

      ctx.beginPath();
      prevCum = 0;
      for (let i = 0; i < depth.asks.length; i += 1) {
        const lvl = depth.asks[i];
        const x = priceToX(lvl.price);
        if (i === 0) ctx.moveTo(x, volToY(0));
        else ctx.lineTo(x, volToY(prevCum));
        ctx.lineTo(x, volToY(lvl.cumulative));
        prevCum = lvl.cumulative;
      }
      ctx.lineTo(w - axisRight, volToY(prevCum));
      ctx.strokeStyle = COLORS.ask;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Top summary readout / hover inspection.
    const bidSum = depth.bids.length > 0 ? depth.bids[depth.bids.length - 1].cumulative : 0;
    const askSum = depth.asks.length > 0 ? depth.asks[depth.asks.length - 1].cumulative : 0;

    if (this.hoverX !== null && this.hoverX >= padLeft && this.hoverX < w - axisRight) {
      const hoverP = minP + ((this.hoverX - padLeft) / plotW) * (maxP - minP);
      const sx = Math.round(this.hoverX) + 0.5;
      ctx.save();
      ctx.strokeStyle = COLORS.secondary;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(sx, padTop);
      ctx.lineTo(sx, plotBottom);
      ctx.stroke();
      ctx.restore();

      let sideLabel = 'MID';
      let cumAtPrice = 0;
      if (hoverP <= mid) {
        sideLabel = 'BID';
        for (let i = 0; i < depth.bids.length; i += 1) {
          if (depth.bids[i].price >= hoverP) cumAtPrice = depth.bids[i].cumulative;
        }
      } else {
        sideLabel = 'ASK';
        for (let i = 0; i < depth.asks.length; i += 1) {
          if (depth.asks[i].price <= hoverP) cumAtPrice = depth.asks[i].cumulative;
        }
      }
      if (this.readoutEl) {
        this.readoutEl.textContent = `${sideLabel} ${hoverP.toFixed(2)}  CUM ${cumAtPrice}`;
      }
    } else if (this.readoutEl) {
      this.readoutEl.textContent = `BID ${bidSum}  /  ASK ${askSum}`;
    }
  }
}
