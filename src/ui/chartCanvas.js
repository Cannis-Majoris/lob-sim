/**
 * Native Canvas 2D OHLC Candlestick + Volume + Dual EMA + V_t renderer.
 * Right-aligned price axis, DPR-aware crisp rendering, interactive crosshair.
 */

const COLORS = {
  bg: '#121212',
  grid: '#1E1E1E',
  border: '#262626',
  text: '#EAEAEA',
  secondary: '#8A8A8A',
  muted: '#595959',
  bid: '#26A69A',
  bidFill: 'rgba(38, 166, 154, 0.24)',
  ask: '#EF5350',
  askFill: 'rgba(239, 83, 80, 0.24)',
  amber: '#D99B26',
  emaFast: '#EAEAEA',
  emaSlow: '#8A8A8A',
};

const MONO_FONT = '10px "JetBrains Mono", "SF Mono", Consolas, monospace';
const AXIS_FONT = '10px "JetBrains Mono", "SF Mono", Consolas, monospace';

function formatTime(ms) {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export class ChartCanvas {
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

    this.overlays = {
      ema: true,
      fundamental: true,
      volume: true,
      heatmap: true,
    };

    this.hoverX = null;
    this.hoverY = null;
    this.visibleCount = 110;

    this._onResize = () => this.resize();
    this.resizeObserver = new ResizeObserver(this._onResize);
    this.resizeObserver.observe(this.canvas.parentElement);

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hoverX = e.clientX - rect.left;
      this.hoverY = e.clientY - rect.top;
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverX = null;
      this.hoverY = null;
    });

    this.resize();
  }

  setOverlay(name, enabled) {
    if (name in this.overlays) {
      this.overlays[name] = Boolean(enabled);
    }
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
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
   * Render one frame from the MarketSimulation instance.
   * @param {import('../simulation/marketSim.js').MarketSimulation} sim
   */
  render(sim) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) return;

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    const axisRight = 62;
    const axisBottom = 20;
    const padTop = 22;
    const padLeft = 8;

    const plotW = Math.max(40, w - padLeft - axisRight);
    const plotH = Math.max(40, h - padTop - axisBottom);
    const volH = this.overlays.volume ? Math.max(24, Math.floor(plotH * 0.20)) : 0;
    const priceH = plotH - volH;
    const plotBottom = padTop + plotH;
    const priceBottom = padTop + priceH;

    const totalBars = sim.candles.length;
    if (totalBars === 0) return;

    // Fit candle count cleanly to panel width.
    const idealSlots = Math.max(45, Math.min(130, Math.floor(plotW / 7)));
    const startIdx = Math.max(0, totalBars - idealSlots);
    const count = totalBars - startIdx;
    const slotW = plotW / Math.max(count, 20);
    const bodyW = Math.max(2, Math.floor(slotW * 0.62));

    // Compute visible price & volume ranges.
    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 1;

    for (let i = startIdx; i < totalBars; i += 1) {
      const b = sim.candles.get(i);
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
      if (this.overlays.fundamental) {
        if (b.fundamental < minP) minP = b.fundamental;
        if (b.fundamental > maxP) maxP = b.fundamental;
      }
      if (this.overlays.ema) {
        if (b.emaFast < minP) minP = b.emaFast;
        if (b.emaFast > maxP) maxP = b.emaFast;
        if (b.emaSlow < minP) minP = b.emaSlow;
        if (b.emaSlow > maxP) maxP = b.emaSlow;
      }
      if (b.volume > maxVol) maxVol = b.volume;
    }

    const midPrice = sim.getReferencePrice();
    if (midPrice < minP) minP = midPrice;
    if (midPrice > maxP) maxP = midPrice;

    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return;
    let rangeP = maxP - minP;
    if (rangeP < 0.20) {
      const pad = (0.20 - rangeP) * 0.5;
      minP -= pad;
      maxP += pad;
      rangeP = maxP - minP;
    } else {
      minP -= rangeP * 0.08;
      maxP += rangeP * 0.08;
      rangeP = maxP - minP;
    }

    const priceToY = (p) => padTop + ((maxP - p) / rangeP) * priceH;
    const indexToX = (localIdx) => padLeft + (localIdx + 0.5) * slotW;

    // Bookmap-style historical liquidity heatmap (flat matte fills, zero blur/glow).
    if (this.overlays.heatmap) {
      let maxObserved = 0;
      let sampleSum = 0;
      let sampleCount = 0;
      for (let i = startIdx; i < totalBars; i += 1) {
        const hm = sim.candles.get(i).heatmap;
        if (!hm || hm.maxQty <= 0) continue;
        if (hm.maxQty > maxObserved) maxObserved = hm.maxQty;
        sampleSum += hm.maxQty;
        sampleCount += 1;
      }
      const avgMax = sampleCount > 0 ? sampleSum / sampleCount : 150;
      const scaleQty = Math.max(120, Math.min(maxObserved, avgMax * 1.45));
      const bandH = Math.max(2, Math.min(7, Math.ceil((0.025 / rangeP) * priceH)));
      const halfBand = bandH * 0.5;
      const cellW = Math.max(1, Math.ceil(slotW));

      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, padTop, plotW, priceH);
      ctx.clip();

      for (let i = 0; i < count; i += 1) {
        const hm = sim.candles.get(startIdx + i).heatmap;
        if (!hm) continue;
        const x = Math.floor(padLeft + i * slotW);

        for (let b = 0; b < hm.bids.length; b += 1) {
          const level = hm.bids[b];
          const py = priceToY(level[0]);
          if (py < padTop - bandH || py > priceBottom + bandH) continue;
          const intensity = Math.sqrt(Math.min(1, level[1] / scaleQty));
          const alpha = 0.04 + intensity * 0.36;
          ctx.fillStyle = `rgba(38, 166, 154, ${alpha.toFixed(3)})`;
          ctx.fillRect(x, Math.round(py - halfBand), cellW, bandH);
        }

        for (let a = 0; a < hm.asks.length; a += 1) {
          const level = hm.asks[a];
          const py = priceToY(level[0]);
          if (py < padTop - bandH || py > priceBottom + bandH) continue;
          const intensity = Math.sqrt(Math.min(1, level[1] / scaleQty));
          const alpha = 0.04 + intensity * 0.36;
          ctx.fillStyle = `rgba(239, 83, 80, ${alpha.toFixed(3)})`;
          ctx.fillRect(x, Math.round(py - halfBand), cellW, bandH);
        }
      }

      ctx.restore();
    }

    // Horizontal & vertical gridlines.
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const hTicks = Math.max(4, Math.min(7, Math.floor(priceH / 42)));
    for (let t = 0; t <= hTicks; t += 1) {
      const y = Math.round(padTop + (t / hTicks) * priceH) + 0.5;
      ctx.moveTo(padLeft, y);
      ctx.lineTo(w - axisRight, y);
    }
    const vStep = Math.max(8, Math.floor(count / 6));
    for (let i = 0; i < count; i += vStep) {
      const x = Math.round(indexToX(i)) + 0.5;
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, plotBottom);
    }
    ctx.stroke();

    // Right axis separator & bottom separator.
    ctx.strokeStyle = COLORS.border;
    ctx.beginPath();
    const axisX = Math.round(w - axisRight) + 0.5;
    ctx.moveTo(axisX, 0);
    ctx.lineTo(axisX, h);
    const botY = Math.round(plotBottom) + 0.5;
    ctx.moveTo(0, botY);
    ctx.lineTo(w, botY);
    ctx.stroke();

    // Precompute active badge positions so static axis ticks never collide.
    const midPriceY = Math.max(padTop, Math.min(priceBottom, priceToY(midPrice)));
    const vtBadgeY = this.overlays.fundamental
      ? Math.max(padTop + 8, Math.min(priceBottom - 8, priceToY(sim.fundamentalValue)))
      : null;

    // Right-aligned price labels.
    ctx.font = AXIS_FONT;
    ctx.fillStyle = COLORS.secondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= hTicks; t += 1) {
      const p = maxP - (t / hTicks) * rangeP;
      const y = padTop + (t / hTicks) * priceH;
      if (Math.abs(y - midPriceY) < 13) continue;
      if (vtBadgeY !== null && Math.abs(y - vtBadgeY) < 12) continue;
      ctx.fillText(p.toFixed(2), w - axisRight + 6, y);
    }

    // Bottom time labels.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = COLORS.muted;
    for (let i = 0; i < count; i += vStep) {
      const bar = sim.candles.get(startIdx + i);
      ctx.fillText(formatTime(bar.time), indexToX(i), plotBottom + 5);
    }

    // Shock event vertical markers.
    const firstBarIdx = sim.candles.get(startIdx).index;
    const lastBarIdx = sim.candles.get(totalBars - 1).index;
    for (let m = 0; m < sim.shockMarkers.length; m += 1) {
      const marker = sim.shockMarkers.get(m);
      if (marker.candleIndex < firstBarIdx || marker.candleIndex > lastBarIdx) continue;
      const localIdx = marker.candleIndex - firstBarIdx;
      const x = Math.round(indexToX(localIdx)) + 0.5;
      ctx.save();
      ctx.strokeStyle = 'rgba(217, 155, 38, 0.45)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, plotBottom);
      ctx.stroke();
      ctx.restore();

      ctx.font = '9px "JetBrains Mono", "SF Mono", Consolas, monospace';
      ctx.fillStyle = COLORS.amber;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(marker.label, Math.min(x + 3, w - axisRight - 58), padTop + 2);
    }

    // Volume histogram at bottom 20%.
    if (this.overlays.volume) {
      for (let i = 0; i < count; i += 1) {
        const bar = sim.candles.get(startIdx + i);
        const cx = indexToX(i);
        const vh = (bar.volume / maxVol) * (volH - 4);
        if (vh < 0.5) continue;
        const isUp = bar.close >= bar.open;
        ctx.fillStyle = isUp ? COLORS.bidFill : COLORS.askFill;
        ctx.fillRect(Math.round(cx - bodyW * 0.5), Math.round(plotBottom - vh), bodyW, Math.round(vh));
      }
    }

    // OHLC candlesticks.
    for (let i = 0; i < count; i += 1) {
      const bar = sim.candles.get(startIdx + i);
      const cx = Math.round(indexToX(i)) + 0.5;
      const isUp = bar.close >= bar.open;
      const color = isUp ? COLORS.bid : COLORS.ask;

      const yHigh = priceToY(bar.high);
      const yLow = priceToY(bar.low);
      const yOpen = priceToY(bar.open);
      const yClose = priceToY(bar.close);

      // Wick.
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      // Body.
      const bodyTop = Math.min(yOpen, yClose);
      const bodyHeight = Math.max(1, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(cx - bodyW * 0.5), Math.round(bodyTop), bodyW, Math.round(bodyHeight));
    }

    // EMA Fast & Slow lines.
    if (this.overlays.ema && count > 1) {
      this._drawLineSeries(ctx, sim, startIdx, count, indexToX, priceToY, 'emaSlow', COLORS.emaSlow, 1.0, false);
      this._drawLineSeries(ctx, sim, startIdx, count, indexToX, priceToY, 'emaFast', COLORS.emaFast, 1.15, false);
    }

    // Fundamental value V_t dashed amber line.
    if (this.overlays.fundamental && count > 1) {
      this._drawLineSeries(ctx, sim, startIdx, count, indexToX, priceToY, 'fundamental', COLORS.amber, 1.25, true);
    }

    // Active mid-price horizontal guide & right-axis tag.
    const midY = Math.max(padTop, Math.min(priceBottom, priceToY(midPrice)));
    const lastBar = sim.candles.get(totalBars - 1);
    const priceTagColor = lastBar.close >= lastBar.open ? COLORS.bid : COLORS.ask;

    ctx.save();
    ctx.strokeStyle = priceTagColor;
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(midY) + 0.5);
    ctx.lineTo(w - axisRight, Math.round(midY) + 0.5);
    ctx.stroke();
    ctx.restore();

    // Price badge on right axis.
    ctx.fillStyle = priceTagColor;
    ctx.fillRect(w - axisRight + 1, Math.round(midY - 8), axisRight - 2, 16);
    ctx.fillStyle = '#0B0B0B';
    ctx.font = 'bold 10px "JetBrains Mono", "SF Mono", Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(midPrice.toFixed(2), w - axisRight + 6, Math.round(midY));

    // Subtle V_t badge on right axis when overlay is active.
    if (this.overlays.fundamental) {
      const vtY = Math.max(padTop + 8, Math.min(priceBottom - 8, priceToY(sim.fundamentalValue)));
      if (Math.abs(vtY - midY) > 18) {
        ctx.fillStyle = COLORS.amber;
        ctx.fillRect(w - axisRight + 1, Math.round(vtY - 7), axisRight - 2, 14);
        ctx.fillStyle = '#0B0B0B';
        ctx.font = 'bold 9px "JetBrains Mono", "SF Mono", Consolas, monospace';
        ctx.fillText(`V ${sim.fundamentalValue.toFixed(2)}`, w - axisRight + 4, Math.round(vtY));
      }
    }

    // Hover crosshair + OHLC readout.
    let activeBar = lastBar;
    if (
      this.hoverX !== null &&
      this.hoverY !== null &&
      this.hoverX >= padLeft &&
      this.hoverX < w - axisRight &&
      this.hoverY >= padTop &&
      this.hoverY < plotBottom
    ) {
      const localIdx = Math.max(0, Math.min(count - 1, Math.floor((this.hoverX - padLeft) / slotW)));
      activeBar = sim.candles.get(startIdx + localIdx);
      const snapX = Math.round(indexToX(localIdx)) + 0.5;
      const snapY = Math.round(this.hoverY) + 0.5;

      ctx.save();
      ctx.strokeStyle = COLORS.muted;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(snapX, padTop);
      ctx.lineTo(snapX, plotBottom);
      ctx.moveTo(padLeft, snapY);
      ctx.lineTo(w - axisRight, snapY);
      ctx.stroke();
      ctx.restore();

      if (this.hoverY <= priceBottom) {
        const hoverPrice = maxP - ((this.hoverY - padTop) / priceH) * rangeP;
        ctx.fillStyle = '#262626';
        ctx.fillRect(w - axisRight + 1, Math.round(this.hoverY - 8), axisRight - 2, 16);
        ctx.fillStyle = COLORS.text;
        ctx.font = MONO_FONT;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(hoverPrice.toFixed(2), w - axisRight + 6, Math.round(this.hoverY));
      }
    }

    if (this.readoutEl && activeBar) {
      this.readoutEl.textContent =
        `O ${activeBar.open.toFixed(2)}  H ${activeBar.high.toFixed(2)}  L ${activeBar.low.toFixed(2)}  ` +
        `C ${activeBar.close.toFixed(2)}  VOL ${activeBar.volume}  V_t ${activeBar.fundamental.toFixed(2)}`;
    }
  }

  _drawLineSeries(ctx, sim, startIdx, count, indexToX, priceToY, field, color, lineWidth, dashed) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dashed) {
      ctx.setLineDash([4, 3]);
    }
    ctx.beginPath();
    for (let i = 0; i < count; i += 1) {
      const val = sim.candles.get(startIdx + i)[field];
      const x = indexToX(i);
      const y = priceToY(val);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }
}
