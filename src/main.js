/**
 * Application entry point.
 *
 * Decouples the discrete simulation loop (Pause, 1x, 2x, 5x, 10x) from the
 * requestAnimationFrame Canvas 2D rendering loop and throttled DOM updates
 * so dual-core laptops maintain smooth responsiveness.
 */

import { MarketSimulation } from './simulation/marketSim.js';
import { ChartCanvas } from './ui/chartCanvas.js';
import { DepthCanvas } from './ui/depthCanvas.js';
import { StatsCanvas } from './ui/statsCanvas.js';
import { ControlsUI } from './ui/controls.js';

const BASE_TICKS_PER_SECOND = 10;
const MAX_STEPS_PER_FRAME = 10;
const DOM_UPDATE_INTERVAL_MS = 55; // ~18 Hz DOM refresh keeps CPU usage low

const sim = new MarketSimulation();

const chartCanvas = new ChartCanvas(
  document.getElementById('chart-canvas'),
  document.getElementById('ohlc-readout')
);
const depthCanvas = new DepthCanvas(
  document.getElementById('depth-canvas'),
  document.getElementById('depth-readout')
);
const statsCanvas = new StatsCanvas(
  document.getElementById('stats-canvas'),
  document.getElementById('stats-readout')
);

let simSpeed = 1;
let accumulator = 0;
let lastFrameTime = performance.now();
let lastDomUpdate = 0;

const controls = new ControlsUI(sim, {
  onSpeedChange(speed) {
    simSpeed = speed;
    accumulator = 0;
  },
  onReset() {
    sim.reset();
    accumulator = 0;
    controls.update();
    renderAllCanvases();
  },
  onOverlayToggle(name, enabled) {
    chartCanvas.setOverlay(name, enabled);
    chartCanvas.render(sim);
  },
  onTabChange(tabName) {
    if (tabName === 'analytics') {
      requestAnimationFrame(() => {
        depthCanvas.resize();
        statsCanvas.resize();
        renderAllCanvases();
      });
    }
  },
});

function renderAllCanvases() {
  chartCanvas.render(sim);
  depthCanvas.render(sim);
  statsCanvas.render(sim);
}

function frame(now) {
  const dtSeconds = Math.min(0.1, Math.max(0, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  if (simSpeed > 0) {
    accumulator += dtSeconds * BASE_TICKS_PER_SECOND * simSpeed;
    let steps = 0;
    while (accumulator >= 1 && steps < MAX_STEPS_PER_FRAME) {
      sim.step();
      accumulator -= 1;
      steps += 1;
    }
    // Cap leftover accumulator to prevent spiral-of-death lag spikes.
    if (accumulator > MAX_STEPS_PER_FRAME) {
      accumulator = 0;
    }
  }

  renderAllCanvases();

  if (now - lastDomUpdate >= DOM_UPDATE_INTERVAL_MS) {
    controls.update();
    lastDomUpdate = now;
  }

  requestAnimationFrame(frame);
}

// Initial paint before loop begins.
controls.update();
renderAllCanvases();
requestAnimationFrame(frame);
