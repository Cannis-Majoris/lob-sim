/**
 * Exact integer-cent accounting ledger for agents and the manual trader.
 *
 * Tracks cash, share inventory, average entry price, realized/unrealized PnL,
 * user execution slippage, and strict conservation invariants across all trades.
 */

export const USER_AGENT_ID = 'USER';
export const USER_INITIAL_CASH = 100000;
export const BOT_AGENT_ID = 'CUSTOM_BOT';
export const BOT_INITIAL_CASH = 100000;

export class Ledger {
  constructor() {
    /** @type {Map<string, object>} */
    this.accounts = new Map();
    this.initialTotalCashCents = 0;
    this.initialTotalInventory = 0;
    this.userSlippageNumerator = 0;
    this.userSlippageQty = 0;
  }

  /**
   * Reset all accounts and conservation totals.
   */
  reset() {
    this.accounts.clear();
    this.initialTotalCashCents = 0;
    this.initialTotalInventory = 0;
    this.userSlippageNumerator = 0;
    this.userSlippageQty = 0;
  }

  /**
   * Register an account with initial cash (USD) and share inventory.
   *
   * @param {string} id
   * @param {{ role?: string, initialCash?: number, initialInventory?: number }} config
   */
  registerAccount(id, { role = 'AGENT', initialCash = 0, initialInventory = 0 } = {}) {
    if (this.accounts.has(id)) {
      throw new Error(`Account already registered: ${id}`);
    }
    const initialCashCents = Math.round(initialCash * 100);
    const cleanInventory = Math.trunc(initialInventory);

    const account = {
      id,
      role,
      initialCashCents,
      initialInventory: cleanInventory,
      cashCents: initialCashCents,
      inventory: cleanInventory,
      avgEntryPriceCents: 0,
      realizedPnlCents: 0,
      tradeCount: 0,
      volumeTraded: 0,
    };
    this.accounts.set(id, account);
    this.initialTotalCashCents += initialCashCents;
    this.initialTotalInventory += cleanInventory;
    return account;
  }

  /**
   * Apply a trade atomically to buyer and seller accounts.
   * Exact integer arithmetic guarantees cash and share conservation.
   *
   * @param {{ priceTicks: number, qty: number, buyerId: string, sellerId: string }} trade
   */
  applyTrade(trade) {
    const buyer = this.accounts.get(trade.buyerId);
    const seller = this.accounts.get(trade.sellerId);
    if (!buyer || !seller) {
      throw new Error(`Unknown account in trade: buyer=${trade.buyerId}, seller=${trade.sellerId}`);
    }
    if (trade.qty <= 0 || !Number.isFinite(trade.priceTicks)) {
      return;
    }

    const notionalCents = trade.priceTicks * trade.qty;

    // Self-trade still counts volume without shifting cost basis incorrectly.
    if (buyer === seller) {
      buyer.tradeCount += 1;
      buyer.volumeTraded += trade.qty;
      return;
    }

    buyer.cashCents -= notionalCents;
    seller.cashCents += notionalCents;

    this._updatePosition(buyer, trade.qty, trade.priceTicks);
    this._updatePosition(seller, -trade.qty, trade.priceTicks);

    buyer.tradeCount += 1;
    buyer.volumeTraded += trade.qty;
    seller.tradeCount += 1;
    seller.volumeTraded += trade.qty;
  }

  /**
   * Update inventory, average entry price (in cents), and realized PnL (in cents).
   * Correctly handles position additions, partial closes, flat closes, and flips.
   *
   * @param {object} account
   * @param {number} signedQty Positive for buy, negative for sell
   * @param {number} priceCents Execution price in integer cents
   */
  _updatePosition(account, signedQty, priceCents) {
    const prevQty = account.inventory;
    const nextQty = prevQty + signedQty;

    if (prevQty === 0 || (prevQty > 0 && signedQty > 0) || (prevQty < 0 && signedQty < 0)) {
      // Opening or increasing an existing position in the same direction.
      const absPrev = Math.abs(prevQty);
      const absAdd = Math.abs(signedQty);
      const totalAbs = absPrev + absAdd;
      account.avgEntryPriceCents = totalAbs > 0
        ? (absPrev * account.avgEntryPriceCents + absAdd * priceCents) / totalAbs
        : 0;
    } else {
      // Reducing, closing, or flipping through zero.
      const closedQty = Math.min(Math.abs(prevQty), Math.abs(signedQty));
      const direction = prevQty > 0 ? 1 : -1;
      const pnlDelta = Math.round(direction * (priceCents - account.avgEntryPriceCents) * closedQty);
      account.realizedPnlCents += pnlDelta;

      if (nextQty === 0) {
        account.avgEntryPriceCents = 0;
      } else if ((prevQty > 0 && nextQty < 0) || (prevQty < 0 && nextQty > 0)) {
        // Flipped sides: remaining opened shares carry the execution price as new cost basis.
        account.avgEntryPriceCents = priceCents;
      }
      // Partial close retains the existing avgEntryPriceCents.
    }

    account.inventory = nextQty;
  }

  /**
   * Record execution slippage for a user order relative to arrival mid-price.
   * Positive bps indicates adverse slippage; negative bps indicates price improvement.
   *
   * @param {'BUY'|'SELL'} side
   * @param {number|null} arrivalMid
   * @param {object[]} trades
   */
  recordUserOrderSlippage(side, arrivalMid, trades) {
    if (arrivalMid === null || !Number.isFinite(arrivalMid) || arrivalMid <= 0) {
      return;
    }
    const sign = side === 'BUY' ? 1 : -1;
    for (let i = 0; i < trades.length; i += 1) {
      const t = trades[i];
      const slipBps = sign * ((t.price - arrivalMid) / arrivalMid) * 10000;
      this.userSlippageNumerator += slipBps * t.qty;
      this.userSlippageQty += t.qty;
    }
  }

  /**
   * Return the user's quantity-weighted average execution slippage in bps.
   * @returns {number}
   */
  getUserAvgSlippageBps() {
    return this.userSlippageQty > 0 ? this.userSlippageNumerator / this.userSlippageQty : 0;
  }

  /**
   * Validate whether an account can submit an order under a 2x equity collateral cap.
   * Allows both long buys and short sells cleanly while bounding leverage.
   *
   * @param {string} agentId
   * @param {'BUY'|'SELL'} side
   * @param {number} qty
   * @param {number} refPrice
   * @param {number} [initialCapital]
   * @returns {{ ok: boolean, reason?: string }}
   */
  canSubmitAccountOrder(agentId, side, qty, refPrice, initialCapital = USER_INITIAL_CASH) {
    const account = this.accounts.get(agentId);
    if (!account) {
      return { ok: false, reason: `Account missing: ${agentId}` };
    }
    if (!Number.isFinite(qty) || Math.floor(qty) < 1) {
      return { ok: false, reason: 'Quantity must be >= 1' };
    }
    if (!Number.isFinite(refPrice) || refPrice <= 0) {
      return { ok: false, reason: 'Reference price unavailable' };
    }

    const summary = this.getAccountSummary(agentId, refPrice);
    if (summary.equity <= 0) {
      return { ok: false, reason: 'Insufficient equity' };
    }

    const signedQty = side === 'BUY' ? Math.floor(qty) : -Math.floor(qty);
    const projectedPos = account.inventory + signedQty;
    const projectedExposure = Math.abs(projectedPos * refPrice);
    const maxExposure = Math.max(summary.equity * 2, initialCapital);

    if (projectedExposure > maxExposure) {
      return { ok: false, reason: 'Exceeds 2x margin limit' };
    }
    return { ok: true };
  }

  /**
   * Validate whether the user can submit an order under a 2x equity collateral cap.
   *
   * @param {'BUY'|'SELL'} side
   * @param {number} qty
   * @param {number} refPrice
   * @returns {{ ok: boolean, reason?: string }}
   */
  canSubmitUserOrder(side, qty, refPrice) {
    return this.canSubmitAccountOrder(USER_AGENT_ID, side, qty, refPrice, USER_INITIAL_CASH);
  }

  /**
   * Aggregate pure trading PnL (excluding endowment inventory price drift),
   * trade count, and traded volume across a list of account IDs.
   *
   * @param {string[]} agentIds
   * @param {number} markPrice
   * @returns {{ tradingPnl: number, tradeCount: number, volumeTraded: number }}
   */
  getGroupTradingMetrics(agentIds, markPrice) {
    const safeMark = Number.isFinite(markPrice) && markPrice > 0 ? markPrice : 0;
    let tradingPnl = 0;
    let tradeCount = 0;
    let volumeTraded = 0;

    for (let i = 0; i < agentIds.length; i += 1) {
      const account = this.accounts.get(agentIds[i]);
      if (!account) continue;
      const cashDelta = (account.cashCents - account.initialCashCents) / 100;
      const invDelta = account.inventory - account.initialInventory;
      tradingPnl += cashDelta + invDelta * safeMark;
      tradeCount += account.tradeCount;
      volumeTraded += account.volumeTraded;
    }

    return { tradingPnl, tradeCount, volumeTraded };
  }

  /**
   * Mark-to-market snapshot for an account.
   * @param {string} id
   * @param {number} markPrice
   */
  getAccountSummary(id, markPrice) {
    const account = this.accounts.get(id);
    if (!account) {
      throw new Error(`Unknown account: ${id}`);
    }
    const safeMark = Number.isFinite(markPrice) && markPrice > 0 ? markPrice : 0;
    const markCents = safeMark * 100;
    const cash = account.cashCents / 100;
    const realizedPnl = account.realizedPnlCents / 100;
    const avgEntryPrice = account.inventory !== 0 ? account.avgEntryPriceCents / 100 : 0;
    const unrealizedPnlCents = account.inventory !== 0
      ? account.inventory * (markCents - account.avgEntryPriceCents)
      : 0;
    const unrealizedPnl = unrealizedPnlCents / 100;
    const totalPnl = realizedPnl + unrealizedPnl;
    const equity = cash + account.inventory * safeMark;

    return {
      id: account.id,
      role: account.role,
      cash,
      inventory: account.inventory,
      avgEntryPrice,
      realizedPnl,
      unrealizedPnl,
      totalPnl,
      equity,
      avgSlippageBps: id === USER_AGENT_ID ? this.getUserAvgSlippageBps() : 0,
      tradeCount: account.tradeCount,
      volumeTraded: account.volumeTraded,
    };
  }

  /**
   * Verify exact system-wide conservation of cash and shares and absence of NaNs.
   */
  verifyConservation() {
    let totalCashCents = 0;
    let totalInventory = 0;
    let hasNaN = false;

    for (const account of this.accounts.values()) {
      if (
        !Number.isFinite(account.cashCents) ||
        !Number.isFinite(account.inventory) ||
        !Number.isFinite(account.avgEntryPriceCents) ||
        !Number.isFinite(account.realizedPnlCents)
      ) {
        hasNaN = true;
      }
      totalCashCents += account.cashCents;
      totalInventory += account.inventory;
    }

    const cashDeltaCents = totalCashCents - this.initialTotalCashCents;
    const inventoryDelta = totalInventory - this.initialTotalInventory;

    return {
      ok: !hasNaN && cashDeltaCents === 0 && inventoryDelta === 0,
      hasNaN,
      cashDeltaCents,
      inventoryDelta,
      totalCash: totalCashCents / 100,
      totalInventory,
    };
  }
}
