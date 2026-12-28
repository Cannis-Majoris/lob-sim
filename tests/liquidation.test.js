import test from 'node:test';
import assert from 'node:assert/strict';

import { OrderBook } from '../src/engine/orderBook.js';
import { Ledger, BOT_AGENT_ID, BOT_INITIAL_CASH } from '../src/engine/ledger.js';
import { AgentManager, LIQ_MARGIN_LOSS_FRACTION, computeLiquidationPrice } from '../src/agents/agentManager.js';
import { BOT_TEMPLATES, MAX_BOT_ORDERS_PER_TICK } from '../src/agents/customBot.js';
import { MarketSimulation } from '../src/simulation/marketSim.js';

function createDeterministicBookHarness() {
  const book = new OrderBook();
  const ledger = new Ledger();
  ledger.registerAccount('LP', { role: 'MARKET_MAKER', initialCash: 5000000, initialInventory: 50000 });
  const agents = new AgentManager(book, ledger);
  agents.initializeAgents();
  return { book, ledger, agents };
}

test('LONG leveraged position liquidates at exact threshold and preserves conservation', () => {
  const { book, ledger, agents } = createDeterministicBookHarness();

  // Seed ask at $100.00 so LEV_0 enters LONG @ 100.00 with 10x leverage.
  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 100.00, qty: 100, timestamp: 1 });
  const opened = agents.openLeveragedPosition('LEV_0', {
    side: 'LONG',
    qty: 100,
    leverage: 10,
    timestamp: 2,
    tick: 1,
  });
  for (const t of opened.trades) ledger.applyTrade(t);

  const expectedLiq = 100.00 * (1 - LIQ_MARGIN_LOSS_FRACTION / 10); // 96.00
  assert.equal(opened.position.entryPrice, 100.00);
  assert.ok(Math.abs(opened.position.liqPrice - expectedLiq) < 1e-9);
  assert.ok(Math.abs(computeLiquidationPrice(100, 10, 'LONG') - 96.00) < 1e-9);

  // Price at $96.10 / $96.20 -> mid = $96.15 (> $96.00), must NOT liquidate.
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 96.10, qty: 200, timestamp: 3 });
  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 96.20, qty: 200, timestamp: 3 });
  const noLiq = agents.checkLiquidations(4);
  assert.equal(noLiq.liquidationCount, 0);
  assert.equal(noLiq.trades.length, 0);

  // Move mid below $96.00 (bid $95.90, ask $96.00 -> mid $95.95).
  book.cancelAgentOrders('LP');
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 95.90, qty: 200, timestamp: 5 });
  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 96.00, qty: 200, timestamp: 5 });
  const liq = agents.checkLiquidations(6);
  for (const t of liq.trades) ledger.applyTrade(t);

  assert.equal(liq.liquidationCount, 1);
  assert.ok(liq.trades.length > 0);
  assert.ok(liq.trades.every((t) => t.isLiquidation === true && t.liquidationSide === 'LONG'));
  assert.equal(agents.leveragedTraders[0].activePosition, null);

  const levAccount = ledger.getAccountSummary('LEV_0', 95.95);
  assert.equal(levAccount.inventory, 0);

  const inv = ledger.verifyConservation();
  assert.equal(inv.ok, true);
  assert.equal(inv.cashDeltaCents, 0);
  assert.equal(inv.inventoryDelta, 0);
});

test('SHORT leveraged position liquidates at exact threshold and preserves conservation', () => {
  const { book, ledger, agents } = createDeterministicBookHarness();

  // Enter SHORT @ $100.00 with 5x leverage -> liq price = 100 * (1 + 0.40/5) = 108.00.
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 100.00, qty: 80, timestamp: 1 });
  const opened = agents.openLeveragedPosition('LEV_1', {
    side: 'SHORT',
    qty: 80,
    leverage: 5,
    timestamp: 2,
    tick: 1,
  });
  for (const t of opened.trades) ledger.applyTrade(t);

  assert.ok(Math.abs(opened.position.liqPrice - 108.00) < 1e-9);

  // Mid = $107.80 -> safe.
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 107.75, qty: 200, timestamp: 3 });
  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 107.85, qty: 200, timestamp: 3 });
  assert.equal(agents.checkLiquidations(4).liquidationCount, 0);

  // Mid = $108.05 -> breached, forced BUY market order.
  book.cancelAgentOrders('LP');
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 108.00, qty: 200, timestamp: 5 });
  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 108.10, qty: 200, timestamp: 5 });
  const liq = agents.checkLiquidations(6);
  for (const t of liq.trades) ledger.applyTrade(t);

  assert.equal(liq.liquidationCount, 1);
  assert.ok(liq.trades.every((t) => t.isLiquidation === true && t.liquidationSide === 'SHORT'));
  assert.equal(ledger.getAccountSummary('LEV_1', 108.05).inventory, 0);

  const inv = ledger.verifyConservation();
  assert.equal(inv.ok, true);
  assert.equal(inv.cashDeltaCents, 0);
  assert.equal(inv.inventoryDelta, 0);
});

test('cascading liquidations trigger across multiple leveraged traders in one call', () => {
  const { book, ledger, agents } = createDeterministicBookHarness();

  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 100.00, qty: 300, timestamp: 1 });
  const o0 = agents.openLeveragedPosition('LEV_0', { side: 'LONG', qty: 150, leverage: 10, timestamp: 2 }); // liq 96.00
  const o1 = agents.openLeveragedPosition('LEV_1', { side: 'LONG', qty: 150, leverage: 8, timestamp: 2 });  // liq 95.00
  for (const t of [...o0.trades, ...o1.trades]) ledger.applyTrade(t);

  // Thin bid at $95.90 for LEV_0's forced sell; next bid at $93.50 drops mid to $94.75,
  // breaching LEV_1's $95.00 liquidation threshold strictly via cascade.
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 95.90, qty: 150, timestamp: 3 });
  book.submitLimitOrder({ agentId: 'LP', side: 'BUY', price: 93.50, qty: 200, timestamp: 3 });
  book.submitLimitOrder({ agentId: 'LP', side: 'SELL', price: 96.00, qty: 200, timestamp: 3 });

  const cascade = agents.checkLiquidations(4);
  for (const t of cascade.trades) ledger.applyTrade(t);

  assert.equal(cascade.liquidationCount, 2);
  assert.equal(agents.getActiveLeveragedCount(), 0);
  assert.equal(ledger.verifyConservation().ok, true);
});

test('CustomBotSandbox compiles templates, enforces rate limit, and isolates runtime errors', () => {
  const sim = new MarketSimulation();
  assert.equal(sim.ledger.getAccountSummary(BOT_AGENT_ID, sim.getReferencePrice()).cash, BOT_INITIAL_CASH);

  // Template 1: Mean Reversion
  let res = sim.customBot.setEnabled(true, BOT_TEMPLATES.meanReversion.code);
  assert.equal(res.ok, true);
  for (let i = 0; i < 60; i += 1) sim.step();
  assert.equal(sim.customBot.lastError, null);
  assert.ok(sim.customBot.ordersThisRun > 0);

  // Template 2: Spread Scalper
  res = sim.customBot.setEnabled(true, BOT_TEMPLATES.spreadScalper.code);
  assert.equal(res.ok, true);
  for (let i = 0; i < 60; i += 1) sim.step();
  assert.equal(sim.customBot.lastError, null);

  // Per-tick order rate limit check (> MAX_BOT_ORDERS_PER_TICK blocked).
  const beforeBlocked = sim.customBot.blockedOrders;
  sim.customBot.setEnabled(true, `
    function onTick(state, api) {
      for (let i = 0; i < 10; i++) api.buyMarket(1);
    }
  `);
  const trades = sim.customBot.executeTick(sim);
  for (const t of trades) sim.ledger.applyTrade(t);
  assert.ok(sim.customBot.blockedOrders >= beforeBlocked + (10 - MAX_BOT_ORDERS_PER_TICK));

  // Runtime error must auto-pause without crashing the simulation.
  sim.customBot.setEnabled(true, `function onTick() { throw new Error('Boom'); }`);
  assert.doesNotThrow(() => sim.step());
  assert.equal(sim.customBot.enabled, false);
  assert.match(sim.customBot.lastError, /Boom/);

  assert.equal(sim.ledger.verifyConservation().ok, true);
});

test('1,000-tick v2 stress test (heatmap + leveraged traders + custom bot + shocks)', () => {
  const sim = new MarketSimulation();
  const initialCash = sim.ledger.initialTotalCashCents;
  const initialInv = sim.ledger.initialTotalInventory;

  sim.agents.setMaxLeverage(10);
  sim.agents.setWeights({ leveragedTraders: 85 });
  sim.customBot.setEnabled(true, BOT_TEMPLATES.spreadScalper.code);

  for (let i = 1; i <= 1000; i += 1) {
    if (i === 180) sim.triggerShock('WHALE_BUY');
    if (i === 350) sim.triggerShock('FLASH_CRASH');
    if (i === 600) sim.triggerShock('FUNDAMENTAL_SHOCK_UP');
    if (i === 800) sim.triggerShock('FUNDAMENTAL_SHOCK_DOWN');
    sim.step();

    const mid = sim.getReferencePrice();
    assert.ok(Number.isFinite(mid) && mid > 0, `Invalid mid at tick ${i}: ${mid}`);
  }

  const tel = sim.getTelemetry();
  assert.equal(tel.conservationOk, true);
  assert.equal(tel.cashDeltaCents, 0);
  assert.equal(tel.inventoryDelta, 0);
  assert.equal(sim.ledger.initialTotalCashCents, initialCash);
  assert.equal(sim.ledger.initialTotalInventory, initialInv);

  // Confirm heatmap snapshots are populated and strictly bounded inside ring buffer.
  assert.ok(sim.candles.length <= sim.candles.capacity);
  assert.ok(sim.candles.last().heatmap !== undefined);
  assert.ok(Array.isArray(sim.candles.last().heatmap.bids));

  // Confirm benchmark comparison exposes all 7 groups with finite values.
  const bench = sim.getPerformanceComparison();
  assert.equal(bench.length, 7);
  for (const row of bench) {
    assert.ok(Number.isFinite(row.pnl));
    assert.ok(Number.isFinite(row.maxDrawdownPct));
    if (row.sharpe !== null) assert.ok(Number.isFinite(row.sharpe));
  }
});
