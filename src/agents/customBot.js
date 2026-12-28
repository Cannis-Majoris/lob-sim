/**
 * Sandboxed Custom Trading Bot runner.
 *
 * Compiles user-supplied ES6 code exposing `onTick(state, api)` and executes it
 * inside try/catch with a wall-clock runtime guard, per-tick order rate cap,
 * maximum resting-order cap, and full ledger collateral checks.
 */

import { BOT_AGENT_ID, BOT_INITIAL_CASH } from '../engine/ledger.js';

export const MAX_BOT_ORDERS_PER_TICK = 4;
export const MAX_BOT_OPEN_ORDERS = 12;
const MAX_TICK_EXECUTION_MS = 25;
const MAX_BOT_QTY = 500;

export const BOT_TEMPLATES = {
  meanReversion: {
    label: 'Simple Mean Reversion',
    code: `// Simple Mean Reversion Strategy
// Buys below the slow EMA band and sells above it, flattening near the mean.
function onTick(state, api) {
  const band = state.emaSlow * 0.0022;
  const maxPos = 150;
  const clip = 25;

  if (!state.midPrice || state.emaSlow <= 0) return;

  // Cancel stale resting orders before refreshing quotes.
  if (state.openOrders > 2) {
    api.cancelAll();
  }

  if (state.midPrice < state.emaSlow - band && state.position < maxPos) {
    api.buyLimit(state.bestBid + 0.01, clip);
  } else if (state.midPrice > state.emaSlow + band && state.position > -maxPos) {
    api.sellLimit(state.bestAsk - 0.01, clip);
  } else if (Math.abs(state.midPrice - state.emaSlow) < band * 0.25) {
    if (state.position > 0) api.sellMarket(Math.min(clip, state.position));
    else if (state.position < 0) api.buyMarket(Math.min(clip, -state.position));
  }
}`,
  },
  spreadScalper: {
    label: 'Spread Scalper',
    code: `// Inventory-Skewed Spread Scalper
// Captures bid-ask spread when volatility and imbalance permit.
function onTick(state, api) {
  api.cancelAll();

  if (state.spreadBps < 1.5 || !state.bestBid || !state.bestAsk) return;

  const maxPos = 200;
  const qty = 20;
  const skew = state.position * 0.0012 - state.obi * 0.02;
  const halfSpread = Math.max(0.02, state.spread * 0.45);
  const center = state.midPrice - skew;

  const bidPrice = Math.min(state.bestAsk - 0.01, Math.max(0.01, center - halfSpread));
  const askPrice = Math.max(state.bestBid + 0.01, center + halfSpread);

  if (state.position < maxPos) {
    api.buyLimit(bidPrice, qty);
  }
  if (state.position > -maxPos) {
    api.sellLimit(askPrice, qty);
  }
}`,
  },
};

export class CustomBotSandbox {
  constructor() {
    this.activeTemplate = 'meanReversion';
    this.sourceCode = BOT_TEMPLATES.meanReversion.code;
    this.compiledFn = null;
    this.enabled = false;
    this.lastError = null;
    this.lastRunMs = 0;
    this.ordersThisRun = 0;
    this.blockedOrders = 0;

    this.compile(this.sourceCode);
  }

  /**
   * Compile bot source code into a callable onTick function.
   * @param {string} sourceCode
   * @returns {{ ok: boolean, error?: string }}
   */
  compile(sourceCode) {
    this.sourceCode = String(sourceCode ?? '');
    this.lastError = null;

    try {
      const factory = new Function(
        '"use strict";\n' +
        this.sourceCode +
        '\nreturn (typeof onTick === "function") ? onTick : null;'
      );
      const fn = factory();
      if (typeof fn !== 'function') {
        this.compiledFn = null;
        this.lastError = 'Define function onTick(state, api)';
        return { ok: false, error: this.lastError };
      }
      this.compiledFn = fn;
      return { ok: true };
    } catch (err) {
      this.compiledFn = null;
      this.lastError = err instanceof Error ? err.message : String(err);
      return { ok: false, error: this.lastError };
    }
  }

  /**
   * Enable or disable live execution. Compiles latest source when starting.
   * @param {boolean} enabled
   * @param {string} [sourceCode]
   * @returns {{ ok: boolean, error?: string }}
   */
  setEnabled(enabled, sourceCode) {
    if (!enabled) {
      this.enabled = false;
      return { ok: true };
    }
    if (sourceCode !== undefined) {
      const compiled = this.compile(sourceCode);
      if (!compiled.ok) {
        this.enabled = false;
        return compiled;
      }
    } else if (!this.compiledFn) {
      const compiled = this.compile(this.sourceCode);
      if (!compiled.ok) {
        this.enabled = false;
        return compiled;
      }
    }
    this.lastError = null;
    this.enabled = true;
    return { ok: true };
  }

  /**
   * Execute one tick of the compiled custom bot safely.
   * @param {import('../simulation/marketSim.js').MarketSimulation} sim
   * @returns {object[]} Trades executed by the bot during this tick
   */
  executeTick(sim) {
    if (!this.enabled || typeof this.compiledFn !== 'function') {
      return [];
    }

    const trades = [];
    let ordersSubmittedThisTick = 0;

    const midPrice = sim.getReferencePrice();
    const bestBid = sim.book.getBestBid() ?? midPrice;
    const bestAsk = sim.book.getBestAsk() ?? midPrice;
    const spread = sim.book.getSpread() ?? 0;
    const spreadBps = sim.book.getSpreadBps() ?? 0;
    const obi = sim.book.getOBI(5);
    const depth = sim.book.getDepth(10);
    const accountSummary = sim.ledger.getAccountSummary(BOT_AGENT_ID, midPrice);
    const openOrderCount = sim.book.getOpenOrders(BOT_AGENT_ID).length;

    const state = Object.freeze({
      tick: sim.tickCount,
      midPrice,
      bestBid,
      bestAsk,
      spread,
      spreadBps,
      obi,
      emaFast: sim.emaFast,
      emaSlow: sim.emaSlow,
      realizedVol: sim.getRealizedVolPerTick(),
      lastPrice: sim.lastPrice,
      position: accountSummary.inventory,
      cash: accountSummary.cash,
      equity: accountSummary.equity,
      avgEntryPrice: accountSummary.avgEntryPrice,
      unrealizedPnl: accountSummary.unrealizedPnl,
      realizedPnl: accountSummary.realizedPnl,
      openOrders: openOrderCount,
      book: Object.freeze({
        bids: Object.freeze(depth.bids.map((l) => Object.freeze({ price: l.price, qty: l.qty }))),
        asks: Object.freeze(depth.asks.map((l) => Object.freeze({ price: l.price, qty: l.qty }))),
      }),
    });

    const submitGuarded = (side, type, rawPrice, rawQty) => {
      if (ordersSubmittedThisTick >= MAX_BOT_ORDERS_PER_TICK) {
        this.blockedOrders += 1;
        return { ok: false, error: 'Order limit per tick exceeded' };
      }

      const qty = Math.min(MAX_BOT_QTY, Math.floor(Number(rawQty)));
      if (!Number.isFinite(qty) || qty < 1) {
        return { ok: false, error: 'Invalid qty' };
      }

      if (type === 'LIMIT' && sim.book.getOpenOrders(BOT_AGENT_ID).length >= MAX_BOT_OPEN_ORDERS) {
        this.blockedOrders += 1;
        return { ok: false, error: 'Max open bot orders reached' };
      }

      const refPrice = type === 'LIMIT' ? Number(rawPrice) : midPrice;
      if (type === 'LIMIT' && (!Number.isFinite(refPrice) || refPrice < 0.01)) {
        return { ok: false, error: 'Invalid price' };
      }

      const margin = sim.ledger.canSubmitAccountOrder(BOT_AGENT_ID, side, qty, refPrice, BOT_INITIAL_CASH);
      if (!margin.ok) {
        this.blockedOrders += 1;
        return { ok: false, error: margin.reason };
      }

      ordersSubmittedThisTick += 1;
      this.ordersThisRun += 1;

      const result = type === 'MARKET'
        ? sim.book.submitMarketOrder({
            agentId: BOT_AGENT_ID,
            side,
            qty,
            timestamp: sim.simTimeMs,
          })
        : sim.book.submitLimitOrder({
            agentId: BOT_AGENT_ID,
            side,
            price: refPrice,
            qty,
            timestamp: sim.simTimeMs,
          });

      if (result.trades.length > 0) {
        trades.push(...result.trades);
      }

      return {
        ok: true,
        orderId: result.order.id,
        filledQty: result.filledQty,
        remainingQty: result.remainingQty,
        avgFillPrice: result.avgFillPrice,
      };
    };

    const api = Object.freeze({
      buyLimit: (price, qty) => submitGuarded('BUY', 'LIMIT', price, qty),
      sellLimit: (price, qty) => submitGuarded('SELL', 'LIMIT', price, qty),
      buyMarket: (qty) => submitGuarded('BUY', 'MARKET', undefined, qty),
      sellMarket: (qty) => submitGuarded('SELL', 'MARKET', undefined, qty),
      cancelAll: () => sim.book.cancelAgentOrders(BOT_AGENT_ID),
      cancelOrder: (orderId) => {
        const order = sim.book.orderIndex.get(orderId);
        if (!order || order.agentId !== BOT_AGENT_ID) return false;
        return sim.book.cancelOrder(orderId);
      },
    });

    const start = performance.now();
    try {
      this.compiledFn(state, api);
      this.lastRunMs = performance.now() - start;
      if (this.lastRunMs > MAX_TICK_EXECUTION_MS) {
        this.enabled = false;
        this.lastError = `Paused: tick exceeded ${MAX_TICK_EXECUTION_MS}ms (${this.lastRunMs.toFixed(1)}ms)`;
      }
    } catch (err) {
      this.lastRunMs = performance.now() - start;
      this.enabled = false;
      this.lastError = err instanceof Error ? err.message : String(err);
    }

    return trades;
  }

  getStatus() {
    return {
      enabled: this.enabled,
      activeTemplate: this.activeTemplate,
      lastError: this.lastError,
      lastRunMs: this.lastRunMs,
      ordersThisRun: this.ordersThisRun,
      blockedOrders: this.blockedOrders,
    };
  }
}
