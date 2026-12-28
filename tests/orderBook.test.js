import test from 'node:test';
import assert from 'node:assert/strict';

import { OrderBook } from '../src/engine/orderBook.js';
import { Ledger, USER_AGENT_ID, USER_INITIAL_CASH } from '../src/engine/ledger.js';
import { MarketSimulation } from '../src/simulation/marketSim.js';

test('FIFO price-time priority at identical price level', () => {
  const book = new OrderBook();

  const first = book.submitLimitOrder({ agentId: 'A1', side: 'SELL', price: 100.00, qty: 10, timestamp: 1 });
  const second = book.submitLimitOrder({ agentId: 'A2', side: 'SELL', price: 100.00, qty: 15, timestamp: 2 });
  assert.equal(first.trades.length, 0);
  assert.equal(second.trades.length, 0);

  const buyer = book.submitMarketOrder({ agentId: 'B1', side: 'BUY', qty: 18, timestamp: 3 });
  assert.equal(buyer.filledQty, 18);
  assert.equal(buyer.remainingQty, 0);
  assert.equal(buyer.trades.length, 2);

  // Oldest resting order (A1) must be completely filled before A2.
  assert.equal(buyer.trades[0].sellerId, 'A1');
  assert.equal(buyer.trades[0].qty, 10);
  assert.equal(buyer.trades[0].price, 100.00);

  assert.equal(buyer.trades[1].sellerId, 'A2');
  assert.equal(buyer.trades[1].qty, 8);
  assert.equal(buyer.trades[1].price, 100.00);

  // Remaining depth at 100.00 should equal 7 shares belonging to A2.
  const depth = book.getDepth(5);
  assert.equal(depth.asks.length, 1);
  assert.equal(depth.asks[0].qty, 7);
  assert.equal(depth.asks[0].orderCount, 1);
});

test('partial fills preserve resting and aggressive remainders correctly', () => {
  const book = new OrderBook();

  book.submitLimitOrder({ agentId: 'MAKER', side: 'BUY', price: 99.50, qty: 40, timestamp: 1 });
  // Aggressive limit sell larger than resting bid: executes 40 at 99.50, rests 25 at 99.40.
  const agg = book.submitLimitOrder({ agentId: 'TAKER', side: 'SELL', price: 99.40, qty: 65, timestamp: 2 });

  assert.equal(agg.filledQty, 40);
  assert.equal(agg.remainingQty, 25);
  assert.equal(agg.trades.length, 1);
  // Crossing limit order executes at resting maker's price (99.50), not taker's limit (99.40).
  assert.equal(agg.trades[0].price, 99.50);
  assert.equal(book.getBestBid(), null);
  assert.equal(book.getBestAsk(), 99.40);

  const depth = book.getDepth(5);
  assert.equal(depth.asks[0].qty, 25);
});

test('order cancellation and bulk agent cancel update top of book', () => {
  const book = new OrderBook();

  const o1 = book.submitLimitOrder({ agentId: 'MM1', side: 'BUY', price: 99.90, qty: 10, timestamp: 1 }).order;
  const o2 = book.submitLimitOrder({ agentId: 'MM1', side: 'BUY', price: 99.95, qty: 20, timestamp: 2 }).order;
  const o3 = book.submitLimitOrder({ agentId: 'MM2', side: 'BUY', price: 99.80, qty: 30, timestamp: 3 }).order;
  assert.equal(book.getBestBid(), 99.95);

  assert.equal(book.cancelOrder(o2.id), true);
  assert.equal(book.cancelOrder(o2.id), false); // Idempotent second cancel.
  assert.equal(book.getBestBid(), 99.90);

  const cancelled = book.cancelAgentOrders('MM1');
  assert.equal(cancelled, 1);
  assert.equal(book.getBestBid(), 99.80);
  assert.equal(book.getTotalOrderCount(), 1);
  assert.equal(book.getOpenOrders('MM2')[0].id, o3.id);
});

test('market order sweeps multiple price levels and discards unfilled remainder', () => {
  const book = new OrderBook();

  book.submitLimitOrder({ agentId: 'S1', side: 'SELL', price: 100.10, qty: 10, timestamp: 1 });
  book.submitLimitOrder({ agentId: 'S2', side: 'SELL', price: 100.20, qty: 20, timestamp: 2 });
  book.submitLimitOrder({ agentId: 'S3', side: 'SELL', price: 100.50, qty: 30, timestamp: 3 });

  const buy = book.submitMarketOrder({ agentId: 'WHALE', side: 'BUY', qty: 100, timestamp: 4 });
  assert.equal(buy.filledQty, 60);
  assert.equal(buy.remainingQty, 40);
  assert.equal(buy.trades.length, 3);
  assert.equal(book.getBestAsk(), null);
  assert.equal(book.getTotalOrderCount(), 0); // IOC: unfilled 40 never rests.

  const expectedAvg = (10 * 100.10 + 20 * 100.20 + 30 * 100.50) / 60;
  assert.ok(Math.abs(buy.avgFillPrice - expectedAvg) < 1e-6);
  assert.ok(buy.slippageBps > 0); // Swept above initial best ask.
});

test('spread, mid-price, depth cumulative volume, and OBI calculations', () => {
  const book = new OrderBook();
  book.submitLimitOrder({ agentId: 'B1', side: 'BUY', price: 99.90, qty: 60, timestamp: 1 });
  book.submitLimitOrder({ agentId: 'B2', side: 'BUY', price: 99.80, qty: 40, timestamp: 2 });
  book.submitLimitOrder({ agentId: 'A1', side: 'SELL', price: 100.10, qty: 25, timestamp: 3 });
  book.submitLimitOrder({ agentId: 'A2', side: 'SELL', price: 100.20, qty: 25, timestamp: 4 });

  assert.equal(book.getBestBid(), 99.90);
  assert.equal(book.getBestAsk(), 100.10);
  assert.equal(book.getMidPrice(), 100.00);
  assert.ok(Math.abs(book.getSpread() - 0.20) < 1e-9);
  assert.ok(Math.abs(book.getSpreadBps() - 20.0) < 1e-6);

  const depth = book.getDepth(5);
  assert.equal(depth.bids[1].cumulative, 100);
  assert.equal(depth.asks[1].cumulative, 50);
  assert.equal(depth.maxCumulative, 100);

  // OBI = (100 - 50) / (100 + 50) = 1/3
  assert.ok(Math.abs(book.getOBI(5) - (1 / 3)) < 1e-6);
});

test('ledger conservation and PnL tracking across long, short, and flip trades', () => {
  const ledger = new Ledger();
  ledger.registerAccount('USER', { role: 'USER', initialCash: 100000, initialInventory: 0 });
  ledger.registerAccount('MM', { role: 'MARKET_MAKER', initialCash: 100000, initialInventory: 100 });

  // Buy 10 @ 100.00 -> long 10 @ 100.00
  ledger.applyTrade({ priceTicks: 10000, qty: 10, buyerId: 'USER', sellerId: 'MM' });
  // Sell 15 @ 102.00 -> close 10 (+$20 realized), flip short 5 @ 102.00
  ledger.applyTrade({ priceTicks: 10200, qty: 15, buyerId: 'MM', sellerId: 'USER' });

  const user = ledger.getAccountSummary('USER', 101.00);
  assert.equal(user.inventory, -5);
  assert.equal(user.avgEntryPrice, 102.00);
  assert.equal(user.realizedPnl, 20.00);
  // Short 5 entered at 102, marked at 101 -> +$5 unrealized.
  assert.equal(user.unrealizedPnl, 5.00);
  assert.equal(user.cash, 100000 - 1000 + 1530);

  const inv = ledger.verifyConservation();
  assert.equal(inv.ok, true);
  assert.equal(inv.cashDeltaCents, 0);
  assert.equal(inv.inventoryDelta, 0);
});

test('1,500-tick simulation stress test preserves invariants, bounds memory, and avoids NaNs', () => {
  const sim = new MarketSimulation();
  const initialCash = sim.ledger.initialTotalCashCents;
  const initialInv = sim.ledger.initialTotalInventory;

  assert.equal(sim.getUserSummary().cash, USER_INITIAL_CASH);

  // Exercise all shock regimes and manual orders across 1,500 ticks.
  for (let i = 1; i <= 1500; i += 1) {
    if (i === 150) sim.triggerShock('WHALE_BUY');
    if (i === 300) sim.triggerShock('WHALE_SELL');
    if (i === 450) sim.triggerShock('LIQUIDITY_FREEZE');
    if (i === 600) sim.triggerShock('FUNDAMENTAL_SHOCK_UP');
    if (i === 800) sim.triggerShock('FUNDAMENTAL_SHOCK_DOWN');
    if (i === 1000) sim.triggerShock('FLASH_CRASH');
    if (i === 200) sim.submitUserOrder({ side: 'BUY', type: 'MARKET', qty: 40 });
    if (i === 500) sim.submitUserOrder({ side: 'SELL', type: 'LIMIT', price: sim.getReferencePrice() + 0.50, qty: 25 });
    if (i === 700) sim.cancelUserOrders();
    if (i === 1100) sim.submitUserOrder({ side: 'SELL', type: 'MARKET', qty: 20 });

    sim.step();

    const mid = sim.getReferencePrice();
    assert.ok(Number.isFinite(mid) && mid > 0, `Invalid mid price at tick ${i}: ${mid}`);
    assert.ok(Number.isFinite(sim.fundamentalValue) && sim.fundamentalValue > 0);
  }

  const conservation = sim.ledger.verifyConservation();
  assert.equal(conservation.ok, true, `Conservation failed: ${JSON.stringify(conservation)}`);
  assert.equal(conservation.cashDeltaCents, 0);
  assert.equal(conservation.inventoryDelta, 0);
  assert.equal(sim.ledger.initialTotalCashCents, initialCash);
  assert.equal(sim.ledger.initialTotalInventory, initialInv);

  // Verify bounded ring buffers & order book size (no memory leaks).
  assert.ok(sim.candles.length <= sim.candles.capacity);
  assert.ok(sim.recentTrades.length <= sim.recentTrades.capacity);
  assert.ok(sim.logReturns.length <= sim.logReturns.capacity);
  assert.ok(sim.shockMarkers.length <= sim.shockMarkers.capacity);
  assert.ok(sim.book.getTotalOrderCount() <= 260, `Book grew unexpectedly: ${sim.book.getTotalOrderCount()}`);

  // Verify telemetry contains zero NaN values.
  const tel = sim.getTelemetry();
  for (const [key, val] of Object.entries(tel)) {
    if (typeof val === 'number') {
      assert.ok(Number.isFinite(val), `Telemetry field ${key} is non-finite: ${val}`);
    }
  }
  assert.ok(tel.cumulativeVolume > 0);
  assert.ok(tel.returnSampleCount >= 400);
});
