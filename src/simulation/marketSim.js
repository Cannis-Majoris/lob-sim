/**
 * Market microstructure simulation orchestrator.
 *
 * Manages the fundamental value process V_t (GBM + Poisson jumps), bounded
 * ring buffers for OHLCV candles, Time & Sales, log-returns and shock markers,
 * user manual execution, one-click stress shocks, and real-time telemetry.
 */

import { OrderBook, priceToTicks, ticksToPrice } from '../engine/orderBook.js';
import { Ledger, USER_AGENT_ID, USER_INITIAL_CASH } from '../engine/ledger.js';
import { AgentManager, randNormal } from '../agents/agentManager.js';

export const SHOCK_WHALE_ID = 'SHOCK_WHALE';
const INITIAL_PRICE = 100.0;
const TICKS_PER_CANDLE = 8;
const CANDLE_BUFFER_CAP = 240;
const TRADES_BUFFER_CAP = 120;
const RETURNS_BUFFER_CAP = 500;
const MARKERS_BUFFER_CAP = 40;
const WARMUP_TICKS = 80;

/**
 * Fixed-capacity circular buffer preventing unbounded memory growth.
 */
export class RingBuffer {
  /**
   * @param {number} capacity
   */
  constructor(capacity) {
    this.capacity = capacity;
    this.buffer = new Array(capacity);
    this.head = 0;
    this.count = 0;
  }

  push(item) {
    const idx = (this.head + this.count) % this.capacity;
    if (this.count < this.capacity) {
      this.buffer[idx] = item;
      this.count += 1;
    } else {
      this.buffer[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  get(index) {
    if (index < 0 || index >= this.count) return undefined;
    return this.buffer[(this.head + index) % this.capacity];
  }

  last() {
    if (this.count === 0) return undefined;
    return this.buffer[(this.head + this.count - 1) % this.capacity];
  }

  get length() {
    return this.count;
  }

  toArray() {
    const out = new Array(this.count);
    for (let i = 0; i < this.count; i += 1) {
      out[i] = this.buffer[(this.head + i) % this.capacity];
    }
    return out;
  }

  clear() {
    this.head = 0;
    this.count = 0;
  }
}

export class MarketSimulation {
  constructor() {
    this.book = new OrderBook();
    this.ledger = new Ledger();
    this.agents = new AgentManager(this.book, this.ledger);

    this.candles = new RingBuffer(CANDLE_BUFFER_CAP);
    this.recentTrades = new RingBuffer(TRADES_BUFFER_CAP);
    this.logReturns = new RingBuffer(RETURNS_BUFFER_CAP);
    this.shockMarkers = new RingBuffer(MARKERS_BUFFER_CAP);

    // Simulation parameters (adjustable live from UI).
    this.fundamentalVol = 0.0022; // Per-tick sigma of V_t
    this.emaFastAlpha = 2 / (9 + 1);
    this.emaSlowAlpha = 2 / (24 + 1);

    this.reset();
  }

  /**
   * Reset order book, ledger, agents, history buffers, and run warm-up ticks.
   */
  reset() {
    this.book.reset();
    this.ledger.reset();

    this.candles.clear();
    this.recentTrades.clear();
    this.logReturns.clear();
    this.shockMarkers.clear();

    // Register user and shock counterparty accounts first.
    this.ledger.registerAccount(USER_AGENT_ID, {
      role: 'USER',
      initialCash: USER_INITIAL_CASH,
      initialInventory: 0,
    });
    this.ledger.registerAccount(SHOCK_WHALE_ID, {
      role: 'SHOCK',
      initialCash: 50000000,
      initialInventory: 500000,
    });

    this.agents.initializeAgents();

    this.tickCount = 0;
    this.simTimeMs = Date.UTC(2026, 11, 28, 9, 30, 0);
    this.fundamentalValue = INITIAL_PRICE;
    this.openPrice = INITIAL_PRICE;
    this.lastPrice = INITIAL_PRICE;
    this.prevMidPrice = INITIAL_PRICE;
    this.emaFast = INITIAL_PRICE;
    this.emaSlow = INITIAL_PRICE;
    this.cumulativeVolume = 0;
    this.candleIndex = 0;

    // Active shock timers.
    this.liquidityFreezeTicks = 0;
    this.flashCrashQueue = 0;
    this.panicTicks = 0;
    this.nextShockDir = -1;

    // Cache of last conservation check.
    this.lastConservation = this.ledger.verifyConservation();

    // Seed symmetric book depth and start the initial candle.
    const seedTrades = this.agents.seedInitialBook(INITIAL_PRICE, this.simTimeMs);
    this._processTrades(seedTrades);
    this._startNewCandle(INITIAL_PRICE);

    // Run warm-up ticks so charts, depth, and kurtosis histogram are populated on load.
    for (let i = 0; i < WARMUP_TICKS; i += 1) {
      this.step();
    }
    this.openPrice = this.getReferencePrice();
  }

  /**
   * Advance the simulation by exactly one discrete tick.
   */
  step() {
    this.tickCount += 1;
    this.simTimeMs += 1000;

    // 1. Update fundamental value V_t via GBM + rare Poisson jump.
    const vol = Math.max(0.0001, Math.min(0.025, this.fundamentalVol));
    let logShock = -0.5 * vol * vol + vol * randNormal();
    if (Math.random() < 0.0045) {
      logShock += (Math.random() < 0.5 ? -1 : 1) * (0.012 + Math.random() * 0.018);
    }
    this.fundamentalValue = ticksToPrice(
      Math.max(500, Math.min(1000000, priceToTicks(this.fundamentalValue * Math.exp(logShock))))
    );

    // 2. Process active flash crash cascading sell waves.
    const tickTrades = [];
    if (this.flashCrashQueue > 0) {
      this.flashCrashQueue -= 1;
      const waveQty = Math.round(180 + Math.random() * 240);
      const res = this.book.submitMarketOrder({
        agentId: SHOCK_WHALE_ID,
        side: 'SELL',
        qty: waveQty,
        timestamp: this.simTimeMs,
      });
      if (res.trades.length > 0) {
        tickTrades.push(...res.trades);
      }
    }

    // 3. Decrement shock states.
    const freezeActive = this.liquidityFreezeTicks > 0;
    if (this.liquidityFreezeTicks > 0) {
      this.liquidityFreezeTicks -= 1;
    }
    const panicBias = this.panicTicks > 0 ? Math.min(1.5, this.panicTicks / 18) : 0;
    if (this.panicTicks > 0) {
      this.panicTicks -= 1;
    }

    // 4. Step agent populations.
    const refPrice = this.getReferencePrice();
    const volTick = this.getRealizedVolPerTick();
    const agentTrades = this.agents.step({
      tick: this.tickCount,
      timestamp: this.simTimeMs,
      fundamentalValue: this.fundamentalValue,
      referencePrice: refPrice,
      realizedVolTick: volTick,
      emaFast: this.emaFast,
      emaSlow: this.emaSlow,
      freezeActive,
      panicBias,
    });
    if (agentTrades.length > 0) {
      tickTrades.push(...agentTrades);
    }

    // 5. Apply all trades to ledger and update Time & Sales / volume.
    this._processTrades(tickTrades);

    // 6. Update reference prices, EMAs, log-returns, and OHLC candle.
    const curMid = this.getReferencePrice();
    if (this.prevMidPrice > 0 && curMid > 0) {
      const lr = Math.log(curMid / this.prevMidPrice);
      if (Number.isFinite(lr)) {
        this.logReturns.push(lr);
      }
    }
    this.prevMidPrice = curMid;

    this.emaFast = this.emaFastAlpha * curMid + (1 - this.emaFastAlpha) * this.emaFast;
    this.emaSlow = this.emaSlowAlpha * curMid + (1 - this.emaSlowAlpha) * this.emaSlow;

    let tickVolume = 0;
    for (let i = 0; i < tickTrades.length; i += 1) {
      tickVolume += tickTrades[i].qty;
    }

    this._updateCandle(curMid, tickVolume);

    // Periodically verify strict conservation invariant.
    if (this.tickCount % 25 === 0) {
      this.lastConservation = this.ledger.verifyConservation();
    }
  }

  /**
   * Apply a list of executed trades atomically to ledger and history buffers.
   * @param {object[]} trades
   */
  _processTrades(trades) {
    for (let i = 0; i < trades.length; i += 1) {
      const trade = trades[i];
      this.ledger.applyTrade(trade);
      this.lastPrice = trade.price;
      this.cumulativeVolume += trade.qty;
      this.recentTrades.push(trade);
    }
  }

  /**
   * Start a new OHLCV bar at the given price.
   * @param {number} price
   */
  _startNewCandle(price) {
    this.candleIndex += 1;
    this.candles.push({
      index: this.candleIndex,
      tickStart: this.tickCount,
      time: this.simTimeMs,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 0,
      fundamental: this.fundamentalValue,
      emaFast: this.emaFast,
      emaSlow: this.emaSlow,
    });
  }

  /**
   * Update the active OHLCV candle or roll into the next bar.
   * @param {number} price
   * @param {number} volume
   */
  _updateCandle(price, volume) {
    if (this.candles.length === 0 || (this.tickCount - this.candles.last().tickStart) >= TICKS_PER_CANDLE) {
      this._startNewCandle(price);
    }
    const bar = this.candles.last();
    if (price > bar.high) bar.high = price;
    if (price < bar.low) bar.low = price;
    bar.close = price;
    bar.volume += volume;
    bar.fundamental = this.fundamentalValue;
    bar.emaFast = this.emaFast;
    bar.emaSlow = this.emaSlow;
  }

  /**
   * Submit a manual order on behalf of the user ('USER').
   * @param {{ side: 'BUY'|'SELL', type: 'LIMIT'|'MARKET', price?: number, qty: number }} params
   */
  submitUserOrder({ side, type, price, qty }) {
    const cleanQty = Math.floor(Number(qty));
    const arrivalMid = this.getReferencePrice();
    const refPrice = type === 'LIMIT' ? Number(price) : arrivalMid;

    if (!Number.isFinite(cleanQty) || cleanQty < 1) {
      return { ok: false, error: 'Qty must be an integer >= 1' };
    }
    if (type === 'LIMIT' && (!Number.isFinite(refPrice) || refPrice < 0.01)) {
      return { ok: false, error: 'Price must be >= 0.01' };
    }

    const check = this.ledger.canSubmitUserOrder(side, cleanQty, refPrice);
    if (!check.ok) {
      return { ok: false, error: check.reason };
    }

    const result = type === 'MARKET'
      ? this.book.submitMarketOrder({
          agentId: USER_AGENT_ID,
          side,
          qty: cleanQty,
          timestamp: this.simTimeMs,
        })
      : this.book.submitLimitOrder({
          agentId: USER_AGENT_ID,
          side,
          price: refPrice,
          qty: cleanQty,
          timestamp: this.simTimeMs,
        });

    if (result.trades.length > 0) {
      this._processTrades(result.trades);
      this.ledger.recordUserOrderSlippage(side, arrivalMid, result.trades);
      let vol = 0;
      for (let i = 0; i < result.trades.length; i += 1) {
        vol += result.trades[i].qty;
      }
      this._updateCandle(this.getReferencePrice(), vol);
    }

    this.lastConservation = this.ledger.verifyConservation();
    return { ok: true, ...result };
  }

  /**
   * Cancel all open user orders resting on the book.
   * @returns {number}
   */
  cancelUserOrders() {
    return this.book.cancelAgentOrders(USER_AGENT_ID);
  }

  /**
   * Trigger a one-click market microstructure shock scenario.
   * @param {'WHALE_BUY'|'WHALE_SELL'|'LIQUIDITY_FREEZE'|'FUNDAMENTAL_SHOCK'|'FUNDAMENTAL_SHOCK_UP'|'FUNDAMENTAL_SHOCK_DOWN'|'FLASH_CRASH'} type
   */
  triggerShock(type) {
    const depth = this.book.getDepth(15);
    const barIndex = this.candles.last()?.index ?? 1;

    if (type === 'WHALE_BUY' || type === 'WHALE_SELL') {
      const side = type === 'WHALE_BUY' ? 'BUY' : 'SELL';
      const oppLevels = side === 'BUY' ? depth.asks : depth.bids;
      const oppCum = oppLevels.length > 0 ? oppLevels[oppLevels.length - 1].cumulative : 0;
      const qty = Math.min(4500, Math.max(850, Math.round(oppCum * 0.52)));

      const res = this.book.submitMarketOrder({
        agentId: SHOCK_WHALE_ID,
        side,
        qty,
        timestamp: this.simTimeMs,
      });
      if (res.trades.length > 0) {
        this._processTrades(res.trades);
        let vol = 0;
        for (let i = 0; i < res.trades.length; i += 1) vol += res.trades[i].qty;
        this._updateCandle(this.getReferencePrice(), vol);
      }
      this.shockMarkers.push({
        candleIndex: barIndex,
        label: side === 'BUY' ? 'WHALE BUY' : 'WHALE SELL',
        type,
      });
    } else if (type === 'LIQUIDITY_FREEZE') {
      this.agents.cancelAllMarketMakerQuotes();
      this.liquidityFreezeTicks = Math.max(this.liquidityFreezeTicks, 60);
      this.shockMarkers.push({
        candleIndex: barIndex,
        label: 'LIQ FREEZE',
        type,
      });
    } else if (
      type === 'FUNDAMENTAL_SHOCK' ||
      type === 'FUNDAMENTAL_SHOCK_UP' ||
      type === 'FUNDAMENTAL_SHOCK_DOWN'
    ) {
      let dir;
      if (type === 'FUNDAMENTAL_SHOCK_UP') {
        dir = 1;
      } else if (type === 'FUNDAMENTAL_SHOCK_DOWN') {
        dir = -1;
      } else {
        dir = this.nextShockDir;
        this.nextShockDir = -this.nextShockDir;
      }
      const mult = dir > 0 ? 1.08 : 0.92;
      this.fundamentalValue = ticksToPrice(
        Math.max(500, Math.min(1000000, priceToTicks(this.fundamentalValue * mult)))
      );
      if (this.candles.length > 0) {
        this.candles.last().fundamental = this.fundamentalValue;
      }
      this.shockMarkers.push({
        candleIndex: barIndex,
        label: dir > 0 ? 'V_t +8%' : 'V_t -8%',
        type: 'FUNDAMENTAL_SHOCK',
      });
    } else if (type === 'FLASH_CRASH') {
      this.agents.cancelAllMarketMakerQuotes();
      this.liquidityFreezeTicks = Math.max(this.liquidityFreezeTicks, 70);
      this.flashCrashQueue = Math.max(this.flashCrashQueue, 14);
      this.panicTicks = Math.max(this.panicTicks, 40);
      this.shockMarkers.push({
        candleIndex: barIndex,
        label: 'FLASH CRASH',
        type,
      });
    }

    this.lastConservation = this.ledger.verifyConservation();
  }

  /**
   * Reliable current price fallback chain: Mid -> Last -> Fundamental.
   * @returns {number}
   */
  getReferencePrice() {
    return this.book.getMidPrice() ?? this.lastPrice ?? this.fundamentalValue;
  }

  /**
   * Compute mean, per-tick std dev, and Fisher excess kurtosis from the log-return buffer.
   */
  getReturnStats() {
    const n = this.logReturns.length;
    if (n < 3) {
      return { n, mean: 0, std: 0.0015, excessKurtosis: 0 };
    }

    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      sum += this.logReturns.get(i);
    }
    const mean = sum / n;

    let m2 = 0;
    let m4 = 0;
    for (let i = 0; i < n; i += 1) {
      const d = this.logReturns.get(i) - mean;
      const d2 = d * d;
      m2 += d2;
      m4 += d2 * d2;
    }
    const variance = m2 / n;
    const std = Math.sqrt(Math.max(variance, 1e-12));
    const excessKurtosis = variance > 1e-12 ? (m4 / n) / (variance * variance) - 3 : 0;

    return { n, mean, std, excessKurtosis };
  }

  /**
   * @returns {number}
   */
  getRealizedVolPerTick() {
    const stats = this.getReturnStats();
    return stats.n >= 5 ? stats.std : this.fundamentalVol;
  }

  /**
   * Snapshot of user portfolio KPIs.
   */
  getUserSummary() {
    const mark = this.getReferencePrice();
    const summary = this.ledger.getAccountSummary(USER_AGENT_ID, mark);
    return {
      ...summary,
      openOrderCount: this.book.getOpenOrders(USER_AGENT_ID).length,
    };
  }

  /**
   * Snapshot of real-time market microstructure telemetry.
   */
  getTelemetry() {
    const midPrice = this.getReferencePrice();
    const spread = this.book.getSpread() ?? 0;
    const spreadBps = this.book.getSpreadBps() ?? 0;
    const obi = this.book.getOBI(5);
    const stats = this.getReturnStats();
    // Annualized-style intraday scaled % readout (using sqrt(252*60) style scaling? Better: per-100-tick %)
    const realizedVolPct = stats.std * Math.sqrt(100) * 100;
    const changePct = this.openPrice > 0 ? ((midPrice - this.openPrice) / this.openPrice) * 100 : 0;

    return {
      midPrice,
      lastPrice: this.lastPrice,
      openPrice: this.openPrice,
      changePct,
      fundamentalValue: this.fundamentalValue,
      spread,
      spreadBps,
      obi,
      realizedVolPct,
      cumulativeVolume: this.cumulativeVolume,
      excessKurtosis: stats.excessKurtosis,
      returnSampleCount: stats.n,
      tickCount: this.tickCount,
      activeOrders: this.book.getTotalOrderCount(),
      freezeRemaining: this.liquidityFreezeTicks,
      flashCrashRemaining: this.flashCrashQueue,
      conservationOk: this.lastConservation.ok,
      cashDeltaCents: this.lastConservation.cashDeltaCents,
      inventoryDelta: this.lastConservation.inventoryDelta,
    };
  }
}
