# lob-sim

Real-Time Limit Order Book & Agent-Based Market Microstructure Simulator (v2).

Built as a zero-dependency, offline-ready institutional web terminal using native HTML5, CSS3, ES6 modules, and Canvas 2D. No frameworks, no bundlers, and no external CDN assets are required.

**Live Demo (GitHub Pages):** [https://halifaabdourahmane93-wq.github.io/lob-sim/](https://halifaabdourahmane93-wq.github.io/lob-sim/)

## Features

- **FIFO Price-Time Matching Engine**: Integer-tick (`$0.01`) price levels, O(1) order lookup and cancellation, lazy-compacted FIFO queues, Limit/Market/Cancel execution, multi-level market sweeps, top-15 depth aggregation, spread (bps), and Order Book Imbalance (`OBI`).
- **Exact Accounting Ledger**: Integer-cent cash and share tracking across all agents, the manual trader (`$100,000.00` initial balance), and the custom bot (`$100,000.00` initial balance), realized/unrealized PnL across long, short, and position-flip transitions, quantity-weighted average execution slippage (bps), and continuous conservation invariant checks (`Δcash = 0`, `Δinventory = 0`).
- **Bookmap Liquidity Heatmap (`HEATMAP ON/OFF`)**: Historical resting depth rendered directly behind OHLC candlesticks as crisp, flat matte intensity bands (`#26A69A` bids, `#EF5350` asks on `#121212`, zero blur or glow). Snapshots are bounded inside the candle ring buffer (`240` bars × top `22` levels per side).
- **Five Configurable Agent Populations**:
  - Market Makers (Avellaneda-Stoikov inventory-adjusted quoting)
  - Fundamentalists (noisy observation of latent value $V_t$)
  - Trend Followers (dual-EMA momentum)
  - Noise Traders (Poisson arrivals with log-normal sizes and mild flow persistence)
  - **Leveraged Traders** (`3x–10x` configurable leverage with automatic liquidation thresholds, forced market order exits, multi-pass liquidation cascades, `[LIQ]` amber markers in Time & Sales, and a dedicated topbar `LIQS` counter)
- **Custom Bot Sandbox**: Docked `CUSTOM BOT SANDBOX` tab featuring a monospace `onTick(state, api)` editor with two built-in strategies (**Simple Mean Reversion** and **Spread Scalper**), runtime `try/catch` isolation, a `25ms` wall-clock tick guard, per-tick order caps (`4` orders/tick, `12` open orders max), margin enforcement, and a live comparative benchmark table (**PnL**, **Annualized Sharpe**, **Max Drawdown**, **Trades**) against all five agent populations and the manual trader.
- **Live Manual Execution**: Click any order book price level to pre-fill the Limit price input, switch between `LIMIT` and `MARKET` orders, buy or short-sell within a 2x equity collateral limit, or cancel all resting user orders in one click.
- **One-Click Microstructure Stress Shocks**:
  - `WHALE BUY` / `WHALE SELL` aggressive multi-level market sweeps
  - `LIQ FREEZE` immediate Market Maker quote withdrawal
  - `V_T +8%` / `V_T -8%` instantaneous fundamental value jumps
  - `FLASH CRASH` simultaneous liquidity freeze, panic sell bias, and cascading whale sell waves
- **Decoupled Simulation & Rendering**: Fixed-timestep simulation loop (`Pause`, `1x`, `2x`, `5x`, `10x`) decoupled from `requestAnimationFrame` Canvas 2D rendering, DPR-aware scaling (`devicePixelRatio`), bounded ring buffers, and reusable DOM rows for smooth performance on dual-core hardware.

## Architecture

```text
lob-sim/
├── index.html                  # Full-screen tiling terminal layout + Bot dock
├── style.css                   # Flat matte neutral institutional stylesheet
├── package.json                # Zero-dependency ESM manifest for node --test
├── src/
│   ├── engine/
│   │   ├── orderBook.js        # Integer-tick FIFO matching engine
│   │   └── ledger.js           # Integer-cent ledger & group metrics
│   ├── agents/
│   │   ├── agentManager.js     # 5 agent populations + liquidation cascades
│   │   └── customBot.js        # Safe onTick(state, api) bot sandbox & templates
│   ├── simulation/
│   │   └── marketSim.js        # V_t process, ring buffers, heatmap, benchmarks
│   ├── ui/
│   │   ├── chartCanvas.js      # OHLC + Bookmap heatmap + volume + EMA + V_t
│   │   ├── depthCanvas.js      # Cumulative Bid/Ask depth step curve
│   │   ├── statsCanvas.js      # Log-return histogram vs N(0,1)
│   │   └── controls.js         # Order book, [LIQ] tape, ticket, bot UI, sliders
│   └── main.js                 # Decoupled sim & render loop
└── tests/
    ├── orderBook.test.js       # Core engine & 1,500-tick stress tests
    └── liquidation.test.js     # Liquidation cascades, bot sandbox & v2 stress
```

```text
  [ V_t Process (GBM + Jumps) ]     [ Manual Ticket / Custom Bot ]
               |                                  |
               v                                  v
  +------------------------+           +---------------------+
  |     AgentManager       |           |     MarketSim       |
  | MM / Fund / Trend / NT | --------> | Shocks, Benchmarks  |
  |  + Leveraged Traders   |           | & Heatmap Snapshots |
  +------------------------+           +----------+----------+
                                                  |
                                                  v
                                    +--------------------------+
                                    |  OrderBook (FIFO Engine) |
                                    +-------------+------------+
                                                  | trades (incl. [LIQ])
                                                  v
                      +---------------------------+---------------------------+
                      |                                                       |
                      v                                                       v
        +---------------------------+                           +--------------------------+
        |  Ledger (Exact Cents)     |                           | Ring Buffers (Bounded)   |
        |  PnL / Sharpe / INV OK    |                           | OHLC + Heatmap / Trades  |
        +-------------+-------------+                           +-------------+------------+
                      |                                                       |
                      +---------------------------+---------------------------+
                                                  |
                                                  v
                                    +--------------------------+
                                    | Canvas 2D + Throttled DOM|
                                    +--------------------------+
```

## Mathematical Model

### Fundamental Value Process ($V_t$)

$$V_{t+1} = V_t \exp\left(-\frac{1}{2}\sigma_V^2 + \sigma_V Z_t + J_t\right), \quad Z_t \sim \mathcal{N}(0, 1)$$

where $J_t$ represents rare Poisson jumps introducing discontinuous repricing events.

### Market Makers (Avellaneda-Stoikov)

Each market maker $i$ maintains inventory deviation $q_i$ relative to its initial endowment and quotes around its reservation price $r_i$ with optimal half-spread $\delta_i$:

$$r_i = m_t - q_i \gamma_i \hat{\sigma}^2 \tau m_t$$

$$\delta_i = \frac{1}{2}\gamma_i \hat{\sigma}^2 \tau m_t + \frac{1}{\gamma_i}\ln\left(1 + \frac{\gamma_i}{\kappa_i}\right)$$

### Fundamentalists & Trend Followers

- **Fundamentalists** observe $\hat{V}_i = V_t(1 + \epsilon_i)$ and trade when $|(\hat{V}_i - m_t)/m_t| > \theta_{f,i}$.
- **Trend Followers** track dual EMAs and trade when $|(E_{\text{fast},t} - E_{\text{slow},t})/E_{\text{slow},t}| > \theta_{m,i}$.

### Noise Traders

Arrive according to $N_t \sim \text{Poisson}(\lambda_{\text{noise}})$ with mild sign autocorrelation and log-normal order sizes.

### Leveraged Traders & Liquidation Cascades

Each leveraged trader opens a position at entry price $P_0$ with leverage $L \in [3, 10]$. Liquidation triggers automatically when adverse mid-price movement consumes `40%` of initial margin (`60%` maintenance margin ratio):

$$P_{\text{liq}}^{\text{LONG}} = P_0\left(1 - \frac{0.40}{L}\right), \qquad P_{\text{liq}}^{\text{SHORT}} = P_0\left(1 + \frac{0.40}{L}\right)$$

When $m_t$ breaches $P_{\text{liq}}$, a forced market order closes the position immediately and stamps fills with `[LIQ]`. Up to 6 liquidation passes execute per tick so price impact from one forced exit can cascade into other leveraged accounts.

### Custom Bot Sandbox Contract

Define `onTick(state, api)` in the built-in editor:

- `state`: frozen snapshot containing `tick`, `midPrice`, `bestBid`, `bestAsk`, `spread`, `spreadBps`, `obi`, `emaFast`, `emaSlow`, `realizedVol`, `lastPrice`, `position`, `cash`, `equity`, `avgEntryPrice`, `unrealizedPnl`, `realizedPnl`, `openOrders`, and `book: { bids, asks }`.
- `api`: `buyLimit(price, qty)`, `sellLimit(price, qty)`, `buyMarket(qty)`, `sellMarket(qty)`, `cancelAll()`, and `cancelOrder(orderId)`.

Safety guards enforce `try/catch` error isolation, auto-pause above `25ms` per tick, at most `4` order submissions per tick, `12` open resting orders, quantity capped at `500`, and `2x` equity margin limits.

## Observable Stylized Facts

1. **Fat Tails (Leptokurtosis)**: Standardized log-returns diverge sharply from $\mathcal{N}(0,1)$, especially during shocks and liquidation cascades.
2. **Bid-Ask Spread & Depth Dynamics**: Visible in both the Order Book and Bookmap heatmap—resting liquidity pulls back during `LIQ FREEZE` and `FLASH CRASH` events.
3. **Price Discovery & Mean Reversion**: After `V_T ±8%` jumps, Fundamentalists drive aggressive flow until the mid-price converges back to $V_t$.
4. **Liquidation Cascades**: High-leverage positions amplify tail moves as forced market orders sweep thin order book levels sequentially.
5. **Volatility Clustering**: Trend Followers and leveraged exits sustain elevated realized volatility after initial shocks before reverting.

## Local Development & Testing

Run locally using Python's built-in static server (no build step required):

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

Run the full unit, liquidation, sandbox, and stress test suite (Node.js 18+):

```bash
node --test
```

## License

MIT License. See [LICENSE](LICENSE) for details.
