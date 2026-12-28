/**
 * DOM controller for the Order Book (Top 15 Ask / Bid), Time & Sales,
 * manual order entry ticket, shock panel, topbar telemetry, and sliders.
 *
 * Pre-allocates and reuses fixed row elements to avoid layout thrashing and
 * keep CPU usage minimal on dual-core laptops.
 */

import { BOT_TEMPLATES } from '../agents/customBot.js';

const BOOK_LEVELS = 15;
const TS_ROWS = 10;

function formatUsd(value, signed = false) {
  const abs = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    return `${value >= 0 ? '+' : '-'}$${abs}`;
  }
  return `${value < 0 ? '-' : ''}$${abs}`;
}

function formatClock(ms) {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export class ControlsUI {
  /**
   * @param {import('../simulation/marketSim.js').MarketSimulation} sim
   * @param {{
   *   onSpeedChange: (speed: number) => void,
   *   onReset: () => void,
   *   onOverlayToggle: (name: string, enabled: boolean) => void,
   *   onTabChange?: (tab: string) => void
   * }} callbacks
   */
  constructor(sim, callbacks) {
    this.sim = sim;
    this.callbacks = callbacks;

    this.orderType = 'LIMIT';
    this.orderSide = 'BUY';
    this.activeTab = 'analytics';
    this.statusTimer = null;

    this._cacheElements();
    this._buildBookRows();
    this._buildTimeSalesRows();
    this._buildBenchmarkRows();
    this._bindEvents();
    this._syncSubmitButton();
    this._syncBotUI();
  }

  _cacheElements() {
    this.el = {
      hdrMid: document.getElementById('hdr-mid'),
      hdrChg: document.getElementById('hdr-chg'),
      hdrSpread: document.getElementById('hdr-spread'),
      hdrObi: document.getElementById('hdr-obi'),
      hdrVt: document.getElementById('hdr-vt'),
      hdrRvol: document.getElementById('hdr-rvol'),
      hdrVol: document.getElementById('hdr-vol'),
      hdrKurt: document.getElementById('hdr-kurt'),
      hdrLiqs: document.getElementById('hdr-liqs'),
      hdrOrders: document.getElementById('hdr-orders'),
      hdrTick: document.getElementById('hdr-tick'),

      btnToggleHeatmap: document.getElementById('btn-toggle-heatmap'),
      btnToggleBotTab: document.getElementById('btn-toggle-bot-tab'),
      tabAnalytics: document.getElementById('tab-analytics'),
      tabBot: document.getElementById('tab-bot'),
      botTabBadge: document.getElementById('bot-tab-badge'),
      botTemplate: document.getElementById('bot-template'),
      botCode: document.getElementById('bot-code'),
      btnBotRun: document.getElementById('btn-bot-run'),
      btnBotReset: document.getElementById('btn-bot-reset'),
      botStatus: document.getElementById('bot-status'),
      benchTbody: document.getElementById('bench-tbody'),

      obAsks: document.getElementById('ob-asks'),
      obBids: document.getElementById('ob-bids'),
      obMidVal: document.getElementById('ob-mid-val'),
      obSpreadVal: document.getElementById('ob-spread-val'),
      obFreezeTag: document.getElementById('ob-freeze-tag'),
      tsList: document.getElementById('ts-list'),

      orderForm: document.getElementById('order-form'),
      orderPrice: document.getElementById('order-price'),
      orderQty: document.getElementById('order-qty'),
      btnSubmitOrder: document.getElementById('btn-submit-order'),
      btnCancelAll: document.getElementById('btn-cancel-all'),
      openOrdersCount: document.getElementById('open-orders-count'),
      ticketStatus: document.getElementById('ticket-status'),

      pfCash: document.getElementById('pf-cash'),
      pfPos: document.getElementById('pf-pos'),
      pfEntry: document.getElementById('pf-entry'),
      pfRpnl: document.getElementById('pf-rpnl'),
      pfUpnl: document.getElementById('pf-upnl'),
      pfSlip: document.getElementById('pf-slip'),
      ledgerInvariant: document.getElementById('ledger-invariant'),

      shockState: document.getElementById('shock-state'),
      btnReset: document.getElementById('btn-reset'),
      levActiveReadout: document.getElementById('lev-active-readout'),

      sliderMm: document.getElementById('slider-mm'),
      valMm: document.getElementById('val-mm'),
      sliderFund: document.getElementById('slider-fund'),
      valFund: document.getElementById('val-fund'),
      sliderTrend: document.getElementById('slider-trend'),
      valTrend: document.getElementById('val-trend'),
      sliderNoise: document.getElementById('slider-noise'),
      valNoise: document.getElementById('val-noise'),
      sliderLev: document.getElementById('slider-lev'),
      valLev: document.getElementById('val-lev'),
      sliderMaxLev: document.getElementById('slider-maxlev'),
      valMaxLev: document.getElementById('val-maxlev'),
      sliderVol: document.getElementById('slider-vol'),
      valVol: document.getElementById('val-vol'),
    };
  }

  _buildBookRows() {
    this.askRows = [];
    this.bidRows = [];

    const makeRow = (side) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ob-row ${side}`;
      btn.setAttribute('role', 'listitem');
      btn.dataset.price = '';

      const bar = document.createElement('div');
      bar.className = 'ob-bar';

      const priceEl = document.createElement('span');
      priceEl.className = 'ob-price';
      priceEl.textContent = '--';

      const qtyEl = document.createElement('span');
      qtyEl.className = 'ob-qty';
      qtyEl.textContent = '--';

      const totalEl = document.createElement('span');
      totalEl.className = 'ob-total';
      totalEl.textContent = '--';

      btn.append(bar, priceEl, qtyEl, totalEl);
      btn.addEventListener('click', () => {
        const raw = btn.dataset.price;
        if (!raw) return;
        this._prefillPrice(raw);
      });

      return { btn, bar, priceEl, qtyEl, totalEl };
    };

    for (let i = 0; i < BOOK_LEVELS; i += 1) {
      const row = makeRow('ask');
      this.askRows.push(row);
      this.el.obAsks.appendChild(row.btn);
    }
    for (let i = 0; i < BOOK_LEVELS; i += 1) {
      const row = makeRow('bid');
      this.bidRows.push(row);
      this.el.obBids.appendChild(row.btn);
    }
  }

  _buildTimeSalesRows() {
    this.tsRows = [];
    for (let i = 0; i < TS_ROWS; i += 1) {
      const row = document.createElement('div');
      row.className = 'ts-row';
      row.setAttribute('role', 'listitem');

      const priceWrap = document.createElement('span');
      priceWrap.className = 'ts-price-wrap';

      const priceEl = document.createElement('span');
      priceEl.className = 'ts-price';
      priceEl.textContent = '--';

      const liqEl = document.createElement('span');
      liqEl.className = 'ts-liq-tag';
      liqEl.textContent = '[LIQ]';
      liqEl.hidden = true;

      priceWrap.append(priceEl, liqEl);

      const qtyEl = document.createElement('span');
      qtyEl.className = 'ts-qty';
      qtyEl.textContent = '--';

      const timeEl = document.createElement('span');
      timeEl.className = 'ts-time';
      timeEl.textContent = '--';

      row.append(priceWrap, qtyEl, timeEl);
      this.tsRows.push({ row, priceEl, liqEl, qtyEl, timeEl });
      this.el.tsList.appendChild(row);
    }
  }

  _buildBenchmarkRows() {
    this.benchRows = [];
    const groups = this.sim.getPerformanceComparison();
    for (let i = 0; i < groups.length; i += 1) {
      const tr = document.createElement('tr');
      if (groups[i].id === 'CUSTOM_BOT') tr.className = 'is-bot';

      const labelEl = document.createElement('td');
      labelEl.textContent = groups[i].label;

      const pnlEl = document.createElement('td');
      pnlEl.className = 'r';

      const sharpeEl = document.createElement('td');
      sharpeEl.className = 'r';

      const ddEl = document.createElement('td');
      ddEl.className = 'r';

      const tradesEl = document.createElement('td');
      tradesEl.className = 'r';

      tr.append(labelEl, pnlEl, sharpeEl, ddEl, tradesEl);
      this.el.benchTbody.appendChild(tr);
      this.benchRows.push({ id: groups[i].id, tr, labelEl, pnlEl, sharpeEl, ddEl, tradesEl });
    }
  }

  _bindEvents() {
    // Speed segmented buttons.
    const speedBtns = document.querySelectorAll('.speed-btn');
    speedBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const speed = Number(btn.dataset.speed);
        speedBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.callbacks.onSpeedChange(speed);
      });
    });

    // Reset.
    this.el.btnReset.addEventListener('click', () => {
      this.callbacks.onReset();
      this._setStatus('RESET OK', 'amber');
      this.el.orderPrice.value = this.sim.getReferencePrice().toFixed(2);
      this._syncBotUI();
    });

    // Docked tabs & topbar BOT shortcut.
    const setTab = (tabName) => {
      this.activeTab = tabName;
      document.querySelectorAll('[data-dock-tab]').forEach((btn) => {
        const isActive = btn.dataset.dockTab === tabName;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      });
      this.el.tabAnalytics.hidden = tabName !== 'analytics';
      this.el.tabBot.hidden = tabName !== 'bot';
      if (this.callbacks.onTabChange) {
        this.callbacks.onTabChange(tabName);
      }
      this.update();
    };

    document.querySelectorAll('[data-dock-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.dockTab));
    });

    this.el.btnToggleBotTab.addEventListener('click', () => {
      setTab(this.activeTab === 'bot' ? 'analytics' : 'bot');
    });

    // Custom Bot editor & controls.
    this.el.botCode.value = this.sim.customBot.sourceCode;
    this.el.botTemplate.addEventListener('change', () => {
      const tplKey = this.el.botTemplate.value;
      const tpl = BOT_TEMPLATES[tplKey];
      if (!tpl) return;
      this.sim.customBot.activeTemplate = tplKey;
      this.el.botCode.value = tpl.code;
      const compiled = this.sim.customBot.compile(tpl.code);
      this.el.botStatus.textContent = compiled.ok ? `LOADED: ${tpl.label.toUpperCase()}` : compiled.error;
      this.el.botStatus.className = `mono bot-status ${compiled.ok ? '' : 'down'}`;
    });

    this.el.btnBotRun.addEventListener('click', () => {
      const nextEnabled = !this.sim.customBot.enabled;
      const res = this.sim.customBot.setEnabled(nextEnabled, this.el.botCode.value);
      if (!res.ok) {
        this.el.botStatus.textContent = `ERR: ${res.error}`;
        this.el.botStatus.className = 'mono bot-status down';
      } else {
        this.el.botStatus.textContent = nextEnabled ? 'RUNNING (MAX 4 ORD/T)' : 'STOPPED';
        this.el.botStatus.className = `mono bot-status ${nextEnabled ? 'up' : ''}`;
      }
      this._syncBotUI();
      this.update();
    });

    this.el.btnBotReset.addEventListener('click', () => {
      this.sim.resetBotBenchmark();
      this.el.botStatus.textContent = 'STATS RESET';
      this.el.botStatus.className = 'mono bot-status amber';
      this.update();
    });

    // Chart overlay toggles.
    document.querySelectorAll('.toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.overlay;
        const next = !btn.classList.contains('active');
        btn.classList.toggle('active', next);
        if (name === 'heatmap') {
          btn.textContent = next ? 'HEATMAP ON' : 'HEATMAP OFF';
        }
        this.callbacks.onOverlayToggle(name, next);
      });
    });

    // Order type toggle.
    document.querySelectorAll('[data-order-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.orderType = btn.dataset.orderType;
        document.querySelectorAll('[data-order-type]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        this.el.orderPrice.disabled = this.orderType === 'MARKET';
        this._syncSubmitButton();
      });
    });

    // Order side toggle.
    document.querySelectorAll('[data-order-side]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.orderSide = btn.dataset.orderSide;
        document.querySelectorAll('[data-order-side]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        this._syncSubmitButton();
      });
    });

    // Quick quantity presets.
    document.querySelectorAll('[data-qty]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.el.orderQty.value = btn.dataset.qty;
      });
    });

    // Order submission.
    this.el.orderForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const qty = Number(this.el.orderQty.value);
      const price = this.orderType === 'LIMIT' ? Number(this.el.orderPrice.value) : undefined;
      const res = this.sim.submitUserOrder({
        side: this.orderSide,
        type: this.orderType,
        price,
        qty,
      });

      if (!res.ok) {
        this._setStatus(res.error, 'down');
        return;
      }

      if (res.filledQty > 0 && res.remainingQty > 0) {
        this._setStatus(`PART ${res.filledQty}/${qty}`, 'up');
      } else if (res.filledQty > 0) {
        const px = res.avgFillPrice !== null ? ` @${res.avgFillPrice.toFixed(2)}` : '';
        this._setStatus(`FILL ${res.filledQty}${px}`, 'up');
      } else if (this.orderType === 'LIMIT') {
        this._setStatus(`REST ${res.remainingQty} @${price.toFixed(2)}`, 'flat');
      } else {
        this._setStatus('NO LIQ', 'amber');
      }
      this.update();
    });

    // Cancel all open user orders.
    this.el.btnCancelAll.addEventListener('click', () => {
      const count = this.sim.cancelUserOrders();
      this._setStatus(count > 0 ? `CXL ${count}` : 'NO OPEN', 'flat');
      this.update();
    });

    // One-click stress shocks.
    document.querySelectorAll('[data-shock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.shock;
        this.sim.triggerShock(type);
        this._setStatus(type.replace('FUNDAMENTAL_SHOCK_', 'V_T '), 'amber');
        this.update();
      });
    });

    // Sliders for agent mix and V_t volatility.
    const bindSlider = (input, output, onChange, format) => {
      const sync = () => {
        const v = Number(input.value);
        input.style.setProperty('--attr-min', input.min || '0');
        input.style.setProperty('--attr-max', input.max || '100');
        input.style.setProperty('--control-value', String(v));
        const txt = format(v);
        output.textContent = txt;
        input.setAttribute('aria-valuetext', txt);
        onChange(v);
      };
      input.addEventListener('input', sync);
      sync();
    };

    bindSlider(
      this.el.sliderMm,
      this.el.valMm,
      (v) => this.sim.agents.setWeights({ marketMakers: v }),
      (v) => `${v}%`
    );
    bindSlider(
      this.el.sliderFund,
      this.el.valFund,
      (v) => this.sim.agents.setWeights({ fundamentalists: v }),
      (v) => `${v}%`
    );
    bindSlider(
      this.el.sliderTrend,
      this.el.valTrend,
      (v) => this.sim.agents.setWeights({ trendFollowers: v }),
      (v) => `${v}%`
    );
    bindSlider(
      this.el.sliderNoise,
      this.el.valNoise,
      (v) => this.sim.agents.setWeights({ noiseTraders: v }),
      (v) => `${v}%`
    );
    bindSlider(
      this.el.sliderLev,
      this.el.valLev,
      (v) => this.sim.agents.setWeights({ leveragedTraders: v }),
      (v) => `${v}%`
    );
    bindSlider(
      this.el.sliderMaxLev,
      this.el.valMaxLev,
      (v) => this.sim.agents.setMaxLeverage(v),
      (v) => `${v}X`
    );
    bindSlider(
      this.el.sliderVol,
      this.el.valVol,
      (v) => {
        this.sim.fundamentalVol = v / 100;
      },
      (v) => `${v.toFixed(2)}%`
    );

    // Initialize limit price input with current mid.
    this.el.orderPrice.value = this.sim.getReferencePrice().toFixed(2);
  }

  _syncBotUI() {
    const status = this.sim.customBot.getStatus();
    this.el.btnBotRun.textContent = status.enabled ? 'STOP' : 'RUN';
    this.el.btnBotRun.classList.toggle('run', !status.enabled);
    this.el.btnBotRun.classList.toggle('stop', status.enabled);
    this.el.btnToggleBotTab.classList.toggle('active', status.enabled);

    if (status.lastError) {
      this.el.botTabBadge.textContent = 'ERR';
      this.el.botTabBadge.className = 'mono dock-badge error';
      this.el.botStatus.textContent = `ERR: ${status.lastError}`;
      this.el.botStatus.className = 'mono bot-status down';
    } else if (status.enabled) {
      this.el.botTabBadge.textContent = 'RUNNING';
      this.el.botTabBadge.className = 'mono dock-badge running';
    } else {
      this.el.botTabBadge.textContent = 'STOPPED';
      this.el.botTabBadge.className = 'mono dock-badge';
    }
  }

  _prefillPrice(priceStr) {
    this.orderType = 'LIMIT';
    document.querySelectorAll('[data-order-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.orderType === 'LIMIT');
    });
    this.el.orderPrice.disabled = false;
    this.el.orderPrice.value = priceStr;
    this.el.orderPrice.classList.remove('flash');
    void this.el.orderPrice.offsetWidth;
    this.el.orderPrice.classList.add('flash');
    this._syncSubmitButton();
  }

  _syncSubmitButton() {
    const isBuy = this.orderSide === 'BUY';
    this.el.btnSubmitOrder.textContent = `${this.orderSide} ${this.orderType}`;
    this.el.btnSubmitOrder.classList.toggle('buy', isBuy);
    this.el.btnSubmitOrder.classList.toggle('sell', !isBuy);
  }

  _setStatus(message, tone = 'flat') {
    this.el.ticketStatus.textContent = message;
    this.el.ticketStatus.className = `mono panel-readout ${tone}`;
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.el.ticketStatus.textContent = 'READY';
      this.el.ticketStatus.className = 'mono panel-readout';
    }, 2600);
  }

  /**
   * Update all text nodes and depth bars in place.
   */
  update() {
    const tel = this.sim.getTelemetry();
    const user = this.sim.getUserSummary();
    const depth = this.sim.book.getDepth(BOOK_LEVELS);

    // Topbar telemetry.
    this.el.hdrMid.textContent = tel.midPrice.toFixed(2);
    const chgSign = tel.changePct >= 0 ? '+' : '';
    this.el.hdrChg.textContent = `${chgSign}${tel.changePct.toFixed(2)}%`;
    this.el.hdrChg.className = `mono num-chg ${tel.changePct > 0.005 ? 'up' : tel.changePct < -0.005 ? 'down' : 'flat'}`;

    this.el.hdrSpread.textContent = `${tel.spreadBps.toFixed(1)} bps`;
    this.el.hdrObi.textContent = `${tel.obi >= 0 ? '+' : ''}${tel.obi.toFixed(2)}`;
    this.el.hdrObi.className = `mono metric-val ${tel.obi > 0.15 ? 'up' : tel.obi < -0.15 ? 'down' : ''}`;
    this.el.hdrVt.textContent = tel.fundamentalValue.toFixed(2);
    this.el.hdrRvol.textContent = `${tel.realizedVolPct.toFixed(2)}%`;
    this.el.hdrVol.textContent = tel.cumulativeVolume.toLocaleString('en-US');
    this.el.hdrKurt.textContent = `${tel.excessKurtosis >= 0 ? '+' : ''}${tel.excessKurtosis.toFixed(2)}`;
    this.el.hdrKurt.className = `mono metric-val ${tel.excessKurtosis > 1.0 ? 'amber' : ''}`;
    this.el.hdrLiqs.textContent = String(tel.liquidationCount);
    this.el.hdrLiqs.className = `mono metric-val ${tel.liquidationCount > 0 ? 'amber' : ''}`;
    this.el.hdrOrders.textContent = String(tel.activeOrders);
    this.el.hdrTick.textContent = String(tel.tickCount);
    this.el.levActiveReadout.textContent = `LEV ${tel.leveragedActiveCount}/10`;

    // Keep bot status badges synchronized if bot auto-paused on runtime error.
    this._syncBotUI();

    // Order book freeze indicator.
    const freezeActive = tel.freezeRemaining > 0;
    this.el.obFreezeTag.hidden = !freezeActive;
    if (tel.flashCrashRemaining > 0) {
      this.el.shockState.textContent = `CRASH ${tel.flashCrashRemaining}T`;
      this.el.shockState.className = 'mono panel-readout amber';
    } else if (freezeActive) {
      this.el.shockState.textContent = `FREEZE ${tel.freezeRemaining}T`;
      this.el.shockState.className = 'mono panel-readout amber';
    } else {
      this.el.shockState.textContent = 'NOMINAL';
      this.el.shockState.className = 'mono panel-readout';
    }

    // Asks rendered top-down (highest ask at top, best ask nearest spread bar).
    const askLen = depth.asks.length;
    for (let rowIdx = 0; rowIdx < BOOK_LEVELS; rowIdx += 1) {
      const target = this.askRows[rowIdx];
      const levelIdx = BOOK_LEVELS - 1 - rowIdx;
      if (levelIdx < askLen) {
        const lvl = depth.asks[levelIdx];
        const pxStr = lvl.price.toFixed(2);
        target.btn.dataset.price = pxStr;
        target.priceEl.textContent = pxStr;
        target.qtyEl.textContent = String(lvl.qty);
        target.totalEl.textContent = String(lvl.cumulative);
        target.bar.style.width = `${Math.min(100, (lvl.cumulative / depth.maxCumulative) * 100).toFixed(1)}%`;
      } else {
        target.btn.dataset.price = '';
        target.priceEl.textContent = '--';
        target.qtyEl.textContent = '--';
        target.totalEl.textContent = '--';
        target.bar.style.width = '0%';
      }
    }

    // Spread divider.
    this.el.obMidVal.textContent = tel.midPrice.toFixed(2);
    this.el.obSpreadVal.textContent = `SPRD ${tel.spread.toFixed(2)} (${tel.spreadBps.toFixed(1)} bps)`;

    // Bids rendered top-down (best bid nearest spread bar).
    const bidLen = depth.bids.length;
    for (let rowIdx = 0; rowIdx < BOOK_LEVELS; rowIdx += 1) {
      const target = this.bidRows[rowIdx];
      if (rowIdx < bidLen) {
        const lvl = depth.bids[rowIdx];
        const pxStr = lvl.price.toFixed(2);
        target.btn.dataset.price = pxStr;
        target.priceEl.textContent = pxStr;
        target.qtyEl.textContent = String(lvl.qty);
        target.totalEl.textContent = String(lvl.cumulative);
        target.bar.style.width = `${Math.min(100, (lvl.cumulative / depth.maxCumulative) * 100).toFixed(1)}%`;
      } else {
        target.btn.dataset.price = '';
        target.priceEl.textContent = '--';
        target.qtyEl.textContent = '--';
        target.totalEl.textContent = '--';
        target.bar.style.width = '0%';
      }
    }

    // Time & Sales (most recent first) with discrete amber [LIQ] tag.
    const tradeCount = this.sim.recentTrades.length;
    for (let i = 0; i < TS_ROWS; i += 1) {
      const target = this.tsRows[i];
      const idx = tradeCount - 1 - i;
      if (idx >= 0) {
        const t = this.sim.recentTrades.get(idx);
        const sideClass = t.aggressorSide === 'BUY' ? 'buy' : 'sell';
        target.row.className = `ts-row ${sideClass}`;
        target.priceEl.textContent = t.price.toFixed(2);
        target.liqEl.hidden = !t.isLiquidation;
        target.qtyEl.textContent = String(t.qty);
        target.timeEl.textContent = formatClock(t.timestamp);
      } else {
        target.row.className = 'ts-row';
        target.priceEl.textContent = '--';
        target.liqEl.hidden = true;
        target.qtyEl.textContent = '--';
        target.timeEl.textContent = '--';
      }
    }

    // Update Custom Bot benchmark comparison table when visible.
    if (this.activeTab === 'bot') {
      const rows = this.sim.getPerformanceComparison();
      for (let i = 0; i < this.benchRows.length && i < rows.length; i += 1) {
        const target = this.benchRows[i];
        const r = rows[i];
        target.pnlEl.textContent = formatUsd(r.pnl, true);
        target.pnlEl.className = `r ${r.pnl > 0.5 ? 'up' : r.pnl < -0.5 ? 'down' : ''}`;
        if (r.sharpe === null) {
          target.sharpeEl.textContent = '--';
          target.sharpeEl.className = 'r flat';
        } else {
          target.sharpeEl.textContent = `${r.sharpe >= 0 ? '+' : ''}${r.sharpe.toFixed(2)}`;
          target.sharpeEl.className = `r ${r.sharpe > 0 ? 'up' : 'down'}`;
        }
        target.ddEl.textContent = `${r.maxDrawdownPct.toFixed(2)}%`;
        target.tradesEl.textContent = String(r.trades);
      }
    }

    // Portfolio KPIs.
    this.el.pfCash.textContent = formatUsd(user.cash);
    this.el.pfPos.textContent = user.inventory > 0 ? `+${user.inventory}` : String(user.inventory);
    this.el.pfPos.className = `mono kpi-val ${user.inventory > 0 ? 'up' : user.inventory < 0 ? 'down' : ''}`;
    this.el.pfEntry.textContent = user.inventory !== 0 ? `$${user.avgEntryPrice.toFixed(2)}` : '--';

    this.el.pfRpnl.textContent = formatUsd(user.realizedPnl, true);
    this.el.pfRpnl.className = `mono kpi-val ${user.realizedPnl > 0.005 ? 'up' : user.realizedPnl < -0.005 ? 'down' : ''}`;

    this.el.pfUpnl.textContent = formatUsd(user.unrealizedPnl, true);
    this.el.pfUpnl.className = `mono kpi-val ${user.unrealizedPnl > 0.005 ? 'up' : user.unrealizedPnl < -0.005 ? 'down' : ''}`;

    const slip = user.avgSlippageBps;
    this.el.pfSlip.textContent = `${slip >= 0 ? '+' : ''}${slip.toFixed(1)} bps`;
    this.el.openOrdersCount.textContent = String(user.openOrderCount);

    if (tel.conservationOk) {
      this.el.ledgerInvariant.textContent = 'INV OK';
      this.el.ledgerInvariant.className = 'mono invariant-ok';
    } else {
      this.el.ledgerInvariant.textContent = `DRIFT ${tel.cashDeltaCents}c/${tel.inventoryDelta}s`;
      this.el.ledgerInvariant.className = 'mono invariant-err';
    }
  }
}
