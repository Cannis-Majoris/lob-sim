/**
 * Price-time priority (FIFO) Limit Order Book matching engine.
 *
 * Uses integer tick prices (1 tick = $0.01) and integer share quantities to
 * eliminate floating-point drift during matching and level aggregation.
 */

export const TICK_SIZE = 0.01;
const TICKS_PER_UNIT = 100;
const COMPACT_HEAD_THRESHOLD = 64;

/**
 * Convert a decimal price to integer ticks.
 * @param {number} price
 * @returns {number}
 */
export function priceToTicks(price) {
  return Math.round(price * TICKS_PER_UNIT);
}

/**
 * Convert integer ticks back to a decimal price.
 * @param {number} ticks
 * @returns {number}
 */
export function ticksToPrice(ticks) {
  return ticks / TICKS_PER_UNIT;
}

/**
 * Binary search for inserting a tick into a sorted array.
 * @param {number[]} arr
 * @param {number} value
 * @param {boolean} descending
 * @returns {number}
 */
function findInsertIndex(arr, value, descending) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const goRight = descending ? arr[mid] > value : arr[mid] < value;
    if (goRight) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Binary search for an existing tick in a sorted array.
 * @param {number[]} arr
 * @param {number} value
 * @param {boolean} descending
 * @returns {number}
 */
function findExactIndex(arr, value, descending) {
  const idx = findInsertIndex(arr, value, descending);
  return idx < arr.length && arr[idx] === value ? idx : -1;
}

/**
 * FIFO queue representing all active orders at a single price tick.
 */
class PriceLevel {
  /**
   * @param {number} priceTicks
   */
  constructor(priceTicks) {
    this.priceTicks = priceTicks;
    this.orders = [];
    this.head = 0;
    this.totalQty = 0;
    this.activeCount = 0;
  }

  /**
   * Append a resting order to the FIFO tail.
   * @param {object} order
   */
  enqueue(order) {
    this.orders.push(order);
    this.totalQty += order.remainingQty;
    this.activeCount += 1;
  }

  /**
   * Return the oldest non-cancelled order at the front of the queue.
   * @returns {object|null}
   */
  peek() {
    while (this.head < this.orders.length) {
      const order = this.orders[this.head];
      if (!order.cancelled && order.remainingQty > 0) {
        return order;
      }
      this.head += 1;
    }
    this._maybeCompact();
    return null;
  }

  /**
   * Advance the head past a filled order and compact if needed.
   */
  dequeueHead() {
    this.head += 1;
    this._maybeCompact();
  }

  /**
   * Compact consumed slots in place to keep memory bounded.
   */
  _maybeCompact() {
    if (this.head === this.orders.length) {
      this.orders.length = 0;
      this.head = 0;
      return;
    }
    if (this.head > COMPACT_HEAD_THRESHOLD && this.head * 2 >= this.orders.length) {
      this.orders = this.orders.slice(this.head);
      this.head = 0;
    }
  }
}

export class OrderBook {
  constructor() {
    /** @type {Map<number, PriceLevel>} */
    this.bids = new Map();
    /** @type {Map<number, PriceLevel>} */
    this.asks = new Map();
    /** @type {number[]} Descending tick prices */
    this.bidPrices = [];
    /** @type {number[]} Ascending tick prices */
    this.askPrices = [];
    /** @type {Map<number, object>} O(1) lookup by orderId */
    this.orderIndex = new Map();
    /** @type {Map<string, Set<number>>} Fast per-agent cancellation index */
    this.agentOrders = new Map();
    this.nextOrderId = 1;
    this.nextTradeId = 1;
    this.lastTradePriceTicks = null;
  }

  /**
   * Clear all book state and reset identifiers.
   */
  reset() {
    this.bids.clear();
    this.asks.clear();
    this.bidPrices.length = 0;
    this.askPrices.length = 0;
    this.orderIndex.clear();
    this.agentOrders.clear();
    this.nextOrderId = 1;
    this.nextTradeId = 1;
    this.lastTradePriceTicks = null;
  }

  /**
   * Submit a limit order. Crosses immediately against resting opposite liquidity
   * at each resting order's price, then rests any remaining quantity at FIFO tail.
   *
   * @param {{ agentId: string, side: 'BUY'|'SELL', price: number, qty: number, timestamp?: number }} params
   */
  submitLimitOrder({ agentId, side, price, qty, timestamp = 0 }) {
    const normalizedSide = side === 'BUY' ? 'BUY' : side === 'SELL' ? 'SELL' : null;
    if (!normalizedSide) {
      throw new Error(`Invalid order side: ${side}`);
    }
    const cleanQty = Math.floor(qty);
    if (!Number.isFinite(qty) || cleanQty < 1) {
      throw new Error(`Invalid order quantity: ${qty}`);
    }
    if (!Number.isFinite(price) || price < TICK_SIZE) {
      throw new Error(`Invalid limit price: ${price}`);
    }

    const priceTicks = Math.max(1, priceToTicks(price));
    const order = {
      id: this.nextOrderId++,
      agentId,
      side: normalizedSide,
      type: 'LIMIT',
      priceTicks,
      price: ticksToPrice(priceTicks),
      qty: cleanQty,
      remainingQty: cleanQty,
      filledQty: 0,
      timestamp,
      cancelled: false,
    };

    const referencePrice = this.getMidPrice() ?? this._bestOppositePrice(normalizedSide);
    const trades = this._matchOrder(order, priceTicks, timestamp);

    if (order.remainingQty > 0) {
      this._restOrder(order);
    }

    const avgFillPrice = this._computeAvgFillPrice(trades);
    return {
      order,
      trades,
      remainingQty: order.remainingQty,
      filledQty: order.filledQty,
      avgFillPrice,
      referencePrice,
    };
  }

  /**
   * Submit a market order (Immediate-Or-Cancel sweep). Unfilled remainder is discarded.
   *
   * @param {{ agentId: string, side: 'BUY'|'SELL', qty: number, timestamp?: number }} params
   */
  submitMarketOrder({ agentId, side, qty, timestamp = 0 }) {
    const normalizedSide = side === 'BUY' ? 'BUY' : side === 'SELL' ? 'SELL' : null;
    if (!normalizedSide) {
      throw new Error(`Invalid order side: ${side}`);
    }
    const cleanQty = Math.floor(qty);
    if (!Number.isFinite(qty) || cleanQty < 1) {
      throw new Error(`Invalid order quantity: ${qty}`);
    }

    const order = {
      id: this.nextOrderId++,
      agentId,
      side: normalizedSide,
      type: 'MARKET',
      priceTicks: null,
      price: null,
      qty: cleanQty,
      remainingQty: cleanQty,
      filledQty: 0,
      timestamp,
      cancelled: false,
    };

    const referencePrice = this.getMidPrice() ?? this._bestOppositePrice(normalizedSide);
    const trades = this._matchOrder(order, null, timestamp);
    const avgFillPrice = this._computeAvgFillPrice(trades);

    let slippageBps = 0;
    if (referencePrice !== null && referencePrice > 0 && avgFillPrice !== null) {
      const sign = normalizedSide === 'BUY' ? 1 : -1;
      slippageBps = sign * ((avgFillPrice - referencePrice) / referencePrice) * 10000;
    }

    return {
      order,
      trades,
      remainingQty: order.remainingQty,
      filledQty: order.filledQty,
      avgFillPrice,
      referencePrice,
      slippageBps,
    };
  }

  /**
   * Cancel a single resting order in O(1) time.
   * @param {number} orderId
   * @returns {boolean}
   */
  cancelOrder(orderId) {
    const order = this.orderIndex.get(orderId);
    if (!order || order.cancelled || order.remainingQty <= 0) {
      return false;
    }

    order.cancelled = true;
    const bookMap = order.side === 'BUY' ? this.bids : this.asks;
    const priceList = order.side === 'BUY' ? this.bidPrices : this.askPrices;
    const descending = order.side === 'BUY';
    const level = bookMap.get(order.priceTicks);

    if (level) {
      level.totalQty -= order.remainingQty;
      level.activeCount -= 1;
      if (level.totalQty <= 0 || level.activeCount <= 0) {
        bookMap.delete(order.priceTicks);
        const idx = findExactIndex(priceList, order.priceTicks, descending);
        if (idx !== -1) {
          priceList.splice(idx, 1);
        }
      } else {
        level.peek();
      }
    }

    order.remainingQty = 0;
    this.orderIndex.delete(orderId);
    const agentSet = this.agentOrders.get(order.agentId);
    if (agentSet) {
      agentSet.delete(orderId);
      if (agentSet.size === 0) {
        this.agentOrders.delete(order.agentId);
      }
    }
    return true;
  }

  /**
   * Cancel all resting orders belonging to an agent.
   * @param {string} agentId
   * @returns {number} Number of cancelled orders
   */
  cancelAgentOrders(agentId) {
    const agentSet = this.agentOrders.get(agentId);
    if (!agentSet || agentSet.size === 0) {
      return 0;
    }
    const ids = Array.from(agentSet);
    let cancelledCount = 0;
    for (let i = 0; i < ids.length; i += 1) {
      if (this.cancelOrder(ids[i])) {
        cancelledCount += 1;
      }
    }
    return cancelledCount;
  }

  /**
   * Return all active resting orders for a given agent.
   * @param {string} agentId
   * @returns {object[]}
   */
  getOpenOrders(agentId) {
    const agentSet = this.agentOrders.get(agentId);
    if (!agentSet || agentSet.size === 0) {
      return [];
    }
    const result = [];
    for (const id of agentSet) {
      const order = this.orderIndex.get(id);
      if (order && !order.cancelled && order.remainingQty > 0) {
        result.push(order);
      }
    }
    return result;
  }

  /**
   * Match an incoming order against the opposite book side.
   * @param {object} incoming
   * @param {number|null} limitPriceTicks
   * @param {number} timestamp
   * @returns {object[]}
   */
  _matchOrder(incoming, limitPriceTicks, timestamp) {
    const trades = [];
    const isBuy = incoming.side === 'BUY';
    const oppMap = isBuy ? this.asks : this.bids;
    const oppPrices = isBuy ? this.askPrices : this.bidPrices;

    while (incoming.remainingQty > 0 && oppPrices.length > 0) {
      const bestTick = oppPrices[0];
      if (limitPriceTicks !== null) {
        const crosses = isBuy ? bestTick <= limitPriceTicks : bestTick >= limitPriceTicks;
        if (!crosses) {
          break;
        }
      }

      const level = oppMap.get(bestTick);
      if (!level) {
        oppPrices.shift();
        continue;
      }

      while (incoming.remainingQty > 0) {
        const maker = level.peek();
        if (!maker) {
          break;
        }

        const tradeQty = Math.min(incoming.remainingQty, maker.remainingQty);
        incoming.remainingQty -= tradeQty;
        incoming.filledQty += tradeQty;
        maker.remainingQty -= tradeQty;
        maker.filledQty += tradeQty;
        level.totalQty -= tradeQty;

        const tradePrice = ticksToPrice(bestTick);
        this.lastTradePriceTicks = bestTick;

        const trade = {
          id: this.nextTradeId++,
          price: tradePrice,
          priceTicks: bestTick,
          qty: tradeQty,
          buyerId: isBuy ? incoming.agentId : maker.agentId,
          sellerId: isBuy ? maker.agentId : incoming.agentId,
          buyOrderId: isBuy ? incoming.id : maker.id,
          sellOrderId: isBuy ? maker.id : incoming.id,
          aggressorSide: incoming.side,
          timestamp,
        };
        trades.push(trade);

        if (maker.remainingQty === 0) {
          level.activeCount -= 1;
          level.dequeueHead();
          this.orderIndex.delete(maker.id);
          const makerSet = this.agentOrders.get(maker.agentId);
          if (makerSet) {
            makerSet.delete(maker.id);
            if (makerSet.size === 0) {
              this.agentOrders.delete(maker.agentId);
            }
          }
        }
      }

      if (level.totalQty <= 0 || level.activeCount <= 0) {
        oppMap.delete(bestTick);
        oppPrices.shift();
      }
    }

    return trades;
  }

  /**
   * Insert a resting order at the tail of its price level.
   * @param {object} order
   */
  _restOrder(order) {
    const isBuy = order.side === 'BUY';
    const bookMap = isBuy ? this.bids : this.asks;
    const priceList = isBuy ? this.bidPrices : this.askPrices;
    const descending = isBuy;

    let level = bookMap.get(order.priceTicks);
    if (!level) {
      level = new PriceLevel(order.priceTicks);
      bookMap.set(order.priceTicks, level);
      const insertIdx = findInsertIndex(priceList, order.priceTicks, descending);
      priceList.splice(insertIdx, 0, order.priceTicks);
    }

    level.enqueue(order);
    this.orderIndex.set(order.id, order);

    let agentSet = this.agentOrders.get(order.agentId);
    if (!agentSet) {
      agentSet = new Set();
      this.agentOrders.set(order.agentId, agentSet);
    }
    agentSet.add(order.id);
  }

  /**
   * Return the best opposing price for an incoming side.
   * @param {'BUY'|'SELL'} side
   * @returns {number|null}
   */
  _bestOppositePrice(side) {
    return side === 'BUY' ? this.getBestAsk() : this.getBestBid();
  }

  /**
   * Volume-weighted average fill price from a list of trades.
   * @param {object[]} trades
   * @returns {number|null}
   */
  _computeAvgFillPrice(trades) {
    if (trades.length === 0) {
      return null;
    }
    let notionalTicks = 0;
    let totalQty = 0;
    for (let i = 0; i < trades.length; i += 1) {
      notionalTicks += trades[i].priceTicks * trades[i].qty;
      totalQty += trades[i].qty;
    }
    return totalQty > 0 ? ticksToPrice(notionalTicks / totalQty) : null;
  }

  /** @returns {number|null} */
  getBestBid() {
    return this.bidPrices.length > 0 ? ticksToPrice(this.bidPrices[0]) : null;
  }

  /** @returns {number|null} */
  getBestAsk() {
    return this.askPrices.length > 0 ? ticksToPrice(this.askPrices[0]) : null;
  }

  /** @returns {number|null} */
  getBestBidTicks() {
    return this.bidPrices.length > 0 ? this.bidPrices[0] : null;
  }

  /** @returns {number|null} */
  getBestAskTicks() {
    return this.askPrices.length > 0 ? this.askPrices[0] : null;
  }

  /** @returns {number|null} */
  getMidPrice() {
    if (this.bidPrices.length === 0 || this.askPrices.length === 0) {
      return null;
    }
    return ticksToPrice((this.bidPrices[0] + this.askPrices[0]) * 0.5);
  }

  /** @returns {number|null} */
  getSpread() {
    if (this.bidPrices.length === 0 || this.askPrices.length === 0) {
      return null;
    }
    return ticksToPrice(this.askPrices[0] - this.bidPrices[0]);
  }

  /** @returns {number|null} */
  getSpreadBps() {
    const spread = this.getSpread();
    const mid = this.getMidPrice();
    if (spread === null || mid === null || mid <= 0) {
      return null;
    }
    return (spread / mid) * 10000;
  }

  /**
   * Snapshot top-N price levels on both sides with cumulative depth.
   * @param {number} maxLevels
   */
  getDepth(maxLevels = 15) {
    const bids = [];
    let cumBid = 0;
    const bidLimit = Math.min(maxLevels, this.bidPrices.length);
    for (let i = 0; i < bidLimit; i += 1) {
      const tick = this.bidPrices[i];
      const level = this.bids.get(tick);
      if (!level || level.totalQty <= 0) continue;
      cumBid += level.totalQty;
      bids.push({
        price: ticksToPrice(tick),
        priceTicks: tick,
        qty: level.totalQty,
        cumulative: cumBid,
        orderCount: level.activeCount,
      });
    }

    const asks = [];
    let cumAsk = 0;
    const askLimit = Math.min(maxLevels, this.askPrices.length);
    for (let i = 0; i < askLimit; i += 1) {
      const tick = this.askPrices[i];
      const level = this.asks.get(tick);
      if (!level || level.totalQty <= 0) continue;
      cumAsk += level.totalQty;
      asks.push({
        price: ticksToPrice(tick),
        priceTicks: tick,
        qty: level.totalQty,
        cumulative: cumAsk,
        orderCount: level.activeCount,
      });
    }

    return {
      bids,
      asks,
      maxCumulative: Math.max(cumBid, cumAsk, 1),
    };
  }

  /**
   * Order Book Imbalance over top-N levels: (V_bid - V_ask) / (V_bid + V_ask) in [-1, 1].
   * @param {number} levels
   * @returns {number}
   */
  getOBI(levels = 5) {
    let bidVol = 0;
    let askVol = 0;
    const bidCount = Math.min(levels, this.bidPrices.length);
    const askCount = Math.min(levels, this.askPrices.length);

    for (let i = 0; i < bidCount; i += 1) {
      const level = this.bids.get(this.bidPrices[i]);
      if (level) bidVol += level.totalQty;
    }
    for (let i = 0; i < askCount; i += 1) {
      const level = this.asks.get(this.askPrices[i]);
      if (level) askVol += level.totalQty;
    }

    const total = bidVol + askVol;
    return total > 0 ? (bidVol - askVol) / total : 0;
  }

  /** @returns {number} */
  getTotalOrderCount() {
    return this.orderIndex.size;
  }

  /**
   * Cancel oldest resting orders beyond a global cap to bound memory.
   * @param {number} maxOrders
   * @param {Set<string>} protectedAgents
   * @returns {number}
   */
  pruneOldest(maxOrders, protectedAgents = new Set(['USER'])) {
    if (this.orderIndex.size <= maxOrders) {
      return 0;
    }
    const excess = this.orderIndex.size - maxOrders;
    const toCancel = [];
    for (const [id, order] of this.orderIndex) {
      if (protectedAgents.has(order.agentId)) continue;
      toCancel.push(id);
      if (toCancel.length >= excess) break;
    }
    let cancelled = 0;
    for (let i = 0; i < toCancel.length; i += 1) {
      if (this.cancelOrder(toCancel[i])) {
        cancelled += 1;
      }
    }
    return cancelled;
  }
}
