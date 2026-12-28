/**
 * Four configurable agent populations driving emergent market microstructure:
 *   1. Market Makers (MM_0..MM_7)       — Avellaneda-Stoikov inventory-adjusted quoting
 *   2. Fundamentalists (FUND_0..FUND_7) — Value-anchoring traders observing noisy V_t
 *   3. Trend Followers (TREND_0..7)     — Dual-EMA momentum traders
 *   4. Noise Traders (NOISE_0..NOISE_7) — Poisson arrivals with mild flow persistence
 */

import { TICK_SIZE, ticksToPrice, priceToTicks } from '../engine/orderBook.js';

const AGENTS_PER_GROUP = 8;
const MAX_BOOK_ORDERS = 240;
const MIN_PRICE = 5.0;
const MAX_PRICE = 10000.0;

/**
 * Standard normal sample via Box-Muller transform.
 * @returns {number}
 */
export function randNormal() {
  let u1 = 0;
  let u2 = 0;
  while (u1 <= 1e-12) u1 = Math.random();
  u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Exact Poisson sample via Knuth algorithm (safe for moderate lambda).
 * @param {number} lambda
 * @returns {number}
 */
export function samplePoisson(lambda) {
  if (lambda <= 0) return 0;
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= Math.random();
  } while (p > L && k < 64);
  return k - 1;
}

function clampPrice(price) {
  const bounded = Math.min(MAX_PRICE, Math.max(MIN_PRICE, price));
  return ticksToPrice(Math.max(1, priceToTicks(bounded)));
}

export class AgentManager {
  /**
   * @param {import('../engine/orderBook.js').OrderBook} book
   * @param {import('../engine/ledger.js').Ledger} ledger
   */
  constructor(book, ledger) {
    this.book = book;
    this.ledger = ledger;

    this.marketMakers = [];
    this.fundamentalists = [];
    this.trendFollowers = [];
    this.noiseTraders = [];

    // Relative population activity weights controlled by live UI sliders (0..100).
    this.weights = {
      marketMakers: 60,
      fundamentalists: 45,
      trendFollowers: 35,
      noiseTraders: 55,
    };

    this.lastNoiseSign = 1;
  }

  /**
   * Register all agent accounts in the ledger with deep endowments so agents
   * never artificially freeze, while strictly conserving total cash and shares.
   */
  initializeAgents() {
    this.marketMakers = [];
    this.fundamentalists = [];
    this.trendFollowers = [];
    this.noiseTraders = [];
    this.lastNoiseSign = 1;

    for (let i = 0; i < AGENTS_PER_GROUP; i += 1) {
      const mmId = `MM_${i}`;
      this.ledger.registerAccount(mmId, {
        role: 'MARKET_MAKER',
        initialCash: 5000000,
        initialInventory: 50000,
      });
      this.marketMakers.push({
        id: mmId,
        // Heterogeneous risk aversion gamma and book liquidity parameter kappa.
        gamma: 0.00018 + (i % 4) * 0.00006,
        kappa: 1.3 + (i % 3) * 0.45,
        tau: 1.0,
        baseSize: 18 + (i % 4) * 8,
        levels: 4,
        refreshPhase: i % 2,
      });

      const fundId = `FUND_${i}`;
      this.ledger.registerAccount(fundId, {
        role: 'FUNDAMENTALIST',
        initialCash: 4000000,
        initialInventory: 40000,
      });
      this.fundamentalists.push({
        id: fundId,
        // Mispricing threshold in fractional terms before reacting.
        threshold: 0.0012 + (i % 5) * 0.0005,
        noiseStd: 0.001 + (i % 3) * 0.0004,
      });

      const trendId = `TREND_${i}`;
      this.ledger.registerAccount(trendId, {
        role: 'TREND_FOLLOWER',
        initialCash: 4000000,
        initialInventory: 40000,
      });
      this.trendFollowers.push({
        id: trendId,
        threshold: 0.00045 + (i % 5) * 0.00022,
      });

      const noiseId = `NOISE_${i}`;
      this.ledger.registerAccount(noiseId, {
        role: 'NOISE_TRADER',
        initialCash: 3000000,
        initialInventory: 30000,
      });
      this.noiseTraders.push({
        id: noiseId,
      });
    }
  }

  /**
   * Seed a symmetric 16-level book around the initial fundamental price.
   * @param {number} centerPrice
   * @param {number} timestamp
   * @returns {object[]}
   */
  seedInitialBook(centerPrice, timestamp = 0) {
    const trades = [];
    const baseTick = priceToTicks(centerPrice);
    for (let level = 1; level <= 16; level += 1) {
      const mmBid = this.marketMakers[level % this.marketMakers.length];
      const mmAsk = this.marketMakers[(level + 3) % this.marketMakers.length];
      const step = level <= 6 ? level : 6 + (level - 6) * 2;
      const qty = Math.round(35 + level * 14 + Math.random() * 20);

      const bidPrice = clampPrice(ticksToPrice(baseTick - step));
      const askPrice = clampPrice(ticksToPrice(baseTick + step));

      const r1 = this.book.submitLimitOrder({
        agentId: mmBid.id,
        side: 'BUY',
        price: bidPrice,
        qty,
        timestamp,
      });
      const r2 = this.book.submitLimitOrder({
        agentId: mmAsk.id,
        side: 'SELL',
        price: askPrice,
        qty,
        timestamp,
      });
      trades.push(...r1.trades, ...r2.trades);
    }
    return trades;
  }

  /**
   * Update one or more population activity weights (0..100).
   * @param {Partial<typeof this.weights>} partial
   */
  setWeights(partial) {
    for (const key of Object.keys(this.weights)) {
      if (partial[key] !== undefined && Number.isFinite(partial[key])) {
        this.weights[key] = Math.max(0, Math.min(100, partial[key]));
      }
    }
  }

  /**
   * Cancel all resting orders belonging to Market Makers (used during liquidity freeze).
   * @returns {number}
   */
  cancelAllMarketMakerQuotes() {
    let total = 0;
    for (let i = 0; i < this.marketMakers.length; i += 1) {
      total += this.book.cancelAgentOrders(this.marketMakers[i].id);
    }
    return total;
  }

  /**
   * Execute one simulation step of agent order submissions.
   *
   * @param {{
   *   tick: number,
   *   timestamp: number,
   *   fundamentalValue: number,
   *   referencePrice: number,
   *   realizedVolTick: number,
   *   emaFast: number,
   *   emaSlow: number,
   *   freezeActive: boolean,
   *   panicBias: number
   * }} ctx
   * @returns {object[]} Executed trades generated during this tick
   */
  step(ctx) {
    const trades = [];
    const {
      tick,
      timestamp,
      fundamentalValue,
      referencePrice,
      realizedVolTick,
      emaFast,
      emaSlow,
      freezeActive,
      panicBias,
    } = ctx;

    const mid = this.book.getMidPrice() ?? referencePrice;
    const sigma = Math.max(0.0008, Math.min(0.025, realizedVolTick));

    // 1. Market Makers (Avellaneda-Stoikov quoting).
    if (!freezeActive && this.weights.marketMakers > 0) {
      const mmProb = this.weights.marketMakers / 100;
      for (let i = 0; i < this.marketMakers.length; i += 1) {
        const mm = this.marketMakers[i];
        // Refresh staggered subset each tick for realistic book flickering & low CPU.
        if (tick % 2 !== mm.refreshPhase && Math.random() > 0.35) continue;
        if (Math.random() > mmProb) {
          if (Math.random() < 0.25) {
            this.book.cancelAgentOrders(mm.id);
          }
          continue;
        }

        const account = this.ledger.accounts.get(mm.id);
        // Inventory relative to initial endowment drives skew.
        const invDeviation = account.inventory - account.initialInventory;
        const clampedInv = Math.max(-4000, Math.min(4000, invDeviation));

        // Avellaneda-Stoikov reservation price & optimal half-spread.
        const varianceTerm = sigma * sigma * mm.tau;
        const reservationPrice = mid - clampedInv * mm.gamma * varianceTerm * mid;
        const optimalHalfSpread =
          0.5 * mm.gamma * varianceTerm * mid +
          (1 / Math.max(0.5, mm.kappa)) * Math.log(1 + mm.gamma / mm.kappa) * mid * 18;

        // Enforce tight realistic tick spreads while widening smoothly with volatility.
        const halfSpread = Math.max(TICK_SIZE * (1 + (i % 3)), Math.min(mid * 0.015, optimalHalfSpread));

        this.book.cancelAgentOrders(mm.id);

        for (let lvl = 0; lvl < mm.levels; lvl += 1) {
          const offset = halfSpread + lvl * TICK_SIZE * (1 + (lvl >= 2 ? lvl : 0));
          const bidPrice = clampPrice(reservationPrice - offset);
          const askPrice = clampPrice(reservationPrice + offset);

          // Ensure a market maker never intentionally self-crosses inside the same quote ladder.
          const finalBid = Math.min(bidPrice, clampPrice(askPrice - TICK_SIZE));
          const sizeMultiplier = 1 + lvl * 0.45 + Math.random() * 0.35;
          const qty = Math.max(5, Math.round(mm.baseSize * sizeMultiplier * (0.6 + 0.5 * mmProb)));

          // Slightly reduce quoting size on the side that would worsen heavy inventory.
          const bidQty = clampedInv > 1500 ? Math.max(4, Math.round(qty * 0.45)) : qty;
          const askQty = clampedInv < -1500 ? Math.max(4, Math.round(qty * 0.45)) : qty;

          // Keep passive quotes from instantly eating too much opposite book during normal regimes.
          const curAsk = this.book.getBestAsk();
          const curBid = this.book.getBestBid();
          const safeBid = curAsk !== null && finalBid >= curAsk ? clampPrice(curAsk - TICK_SIZE) : finalBid;
          const safeAsk = curBid !== null && askPrice <= curBid ? clampPrice(curBid + TICK_SIZE) : askPrice;

          if (safeBid < safeAsk) {
            const rb = this.book.submitLimitOrder({
              agentId: mm.id,
              side: 'BUY',
              price: safeBid,
              qty: bidQty,
              timestamp,
            });
            const ra = this.book.submitLimitOrder({
              agentId: mm.id,
              side: 'SELL',
              price: safeAsk,
              qty: askQty,
              timestamp,
            });
            if (rb.trades.length > 0) trades.push(...rb.trades);
            if (ra.trades.length > 0) trades.push(...ra.trades);
          }
        }
      }
    }

    // 2. Fundamentalists (value discovery / mean reversion toward V_t).
    if (this.weights.fundamentalists > 0) {
      const fProb = (this.weights.fundamentalists / 100) * 0.65;
      const curMid = this.book.getMidPrice() ?? mid;
      for (let i = 0; i < this.fundamentalists.length; i += 1) {
        if (Math.random() > fProb) continue;
        const fund = this.fundamentalists[i];
        const perceivedV = fundamentalValue * (1 + randNormal() * fund.noiseStd);
        const mispricing = (perceivedV - curMid) / curMid;

        if (Math.abs(mispricing) <= fund.threshold) continue;
        const side = mispricing > 0 ? 'BUY' : 'SELL';
        const urgency = Math.min(4, Math.abs(mispricing) / fund.threshold);
        const qty = Math.max(5, Math.round((12 + Math.random() * 24) * urgency));

        if (urgency > 1.8 && Math.random() < 0.72) {
          const r = this.book.submitMarketOrder({
            agentId: fund.id,
            side,
            qty,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        } else {
          // Place aggressive near-touch limit order leaning toward V_t.
          const offsetTicks = Math.random() < 0.5 ? 0 : 1;
          const limitPrice = side === 'BUY'
            ? clampPrice(curMid - offsetTicks * TICK_SIZE + TICK_SIZE * 0.5)
            : clampPrice(curMid + offsetTicks * TICK_SIZE - TICK_SIZE * 0.5);
          const r = this.book.submitLimitOrder({
            agentId: fund.id,
            side,
            price: limitPrice,
            qty,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        }
      }
    }

    // 3. Trend Followers (dual-EMA momentum).
    if (this.weights.trendFollowers > 0 && emaSlow > 0) {
      const tProb = (this.weights.trendFollowers / 100) * 0.6;
      const emaSignal = (emaFast - emaSlow) / emaSlow;
      const curMid = this.book.getMidPrice() ?? mid;

      for (let i = 0; i < this.trendFollowers.length; i += 1) {
        if (Math.random() > tProb) continue;
        const tf = this.trendFollowers[i];
        if (Math.abs(emaSignal) <= tf.threshold) continue;

        const side = emaSignal > 0 ? 'BUY' : 'SELL';
        const strength = Math.min(3.5, Math.abs(emaSignal) / tf.threshold);
        const qty = Math.max(6, Math.round((10 + Math.random() * 22) * strength));

        if (Math.random() < 0.68) {
          const r = this.book.submitMarketOrder({
            agentId: tf.id,
            side,
            qty,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        } else {
          const price = side === 'BUY'
            ? clampPrice(curMid + TICK_SIZE * (Math.random() < 0.5 ? 1 : 0))
            : clampPrice(curMid - TICK_SIZE * (Math.random() < 0.5 ? 1 : 0));
          const r = this.book.submitLimitOrder({
            agentId: tf.id,
            side,
            price,
            qty,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        }
      }
    }

    // 4. Noise Traders (Poisson arrivals with mild order-flow autocorrelation & fat-tailed sizes).
    if (this.weights.noiseTraders > 0 || panicBias > 0) {
      const lambda = (this.weights.noiseTraders / 100) * 3.4 + panicBias * 1.8;
      const arrivals = samplePoisson(lambda);
      const curMid = this.book.getMidPrice() ?? mid;

      for (let a = 0; a < arrivals; a += 1) {
        const trader = this.noiseTraders[Math.floor(Math.random() * this.noiseTraders.length)];

        let sign;
        if (panicBias > 0 && Math.random() < Math.min(0.85, 0.55 + panicBias * 0.25)) {
          sign = -1;
        } else if (Math.random() < 0.58) {
          sign = this.lastNoiseSign;
        } else {
          sign = Math.random() < 0.5 ? 1 : -1;
        }
        this.lastNoiseSign = sign;
        const side = sign > 0 ? 'BUY' : 'SELL';

        // Log-normal order size generates realistic heavy-tailed volume & return shocks.
        const rawSize = Math.exp(2.4 + randNormal() * 0.72);
        const qty = Math.max(2, Math.min(320, Math.round(rawSize)));

        if (Math.random() < (panicBias > 0 ? 0.78 : 0.44)) {
          const r = this.book.submitMarketOrder({
            agentId: trader.id,
            side,
            qty,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        } else {
          const spreadTicks = 1 + Math.floor(Math.abs(randNormal()) * 6);
          const limitPrice = side === 'BUY'
            ? clampPrice(curMid - spreadTicks * TICK_SIZE)
            : clampPrice(curMid + spreadTicks * TICK_SIZE);
          const r = this.book.submitLimitOrder({
            agentId: trader.id,
            side,
            price: limitPrice,
            qty,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        }
      }
    }

    // Fallback liquidity guard so mid-price never collapses to null when MMs are turned down.
    if (!freezeActive) {
      if (this.book.bidPrices.length < 3) {
        const anchor = this.book.getBestAsk() ?? mid;
        for (let k = 1; k <= 5; k += 1) {
          const mm = this.marketMakers[k % this.marketMakers.length];
          const r = this.book.submitLimitOrder({
            agentId: mm.id,
            side: 'BUY',
            price: clampPrice(anchor - k * TICK_SIZE * 2),
            qty: 28 + k * 8,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        }
      }
      if (this.book.askPrices.length < 3) {
        const anchor = this.book.getBestBid() ?? mid;
        for (let k = 1; k <= 5; k += 1) {
          const mm = this.marketMakers[k % this.marketMakers.length];
          const r = this.book.submitLimitOrder({
            agentId: mm.id,
            side: 'SELL',
            price: clampPrice(anchor + k * TICK_SIZE * 2),
            qty: 28 + k * 8,
            timestamp,
          });
          if (r.trades.length > 0) trades.push(...r.trades);
        }
      }
    }

    // Enforce global resting-order cap so DOM & memory stay bounded indefinitely.
    if (this.book.getTotalOrderCount() > MAX_BOOK_ORDERS) {
      this.book.pruneOldest(MAX_BOOK_ORDERS);
    }

    return trades;
  }
}
