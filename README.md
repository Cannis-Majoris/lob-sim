# lob-sim

Real-Time Limit Order Book & Agent-Based Market Microstructure Simulator.

Built as a zero-dependency, offline-ready web terminal using native HTML5, CSS3, ES6 modules, and Canvas 2D. No frameworks, no bundlers, and no external CDN assets are required.

**Live Demo (GitHub Pages):** [https://halifaabdourahmane93-wq.github.io/lob-sim/](https://halifaabdourahmane93-wq.github.io/lob-sim/)

## Features

- **FIFO Price-Time Matching Engine**: Integer-tick (`$0.01`) price levels, O(1) order lookup and cancellation, lazy-compacted FIFO queues, Limit/Market/Cancel execution, multi-level market sweeps, top-15 depth aggregation, spread (bps), and Order Book Imbalance (`OBI`).
- **Exact Accounting Ledger**: Integer-cent cash and share tracking across all agents and the manual trader (`$100,000.00` initial balance), realized/unrealized PnL across long, short, and position-flip transitions, quantity-weighted average execution slippage (bps), and continuous conservation invariant checks (`Δcash = 0`, `Δinventory = 0`).
- **Four Configurable Agent Populations**:
  - Market Makers (Avellaneda-Stoikov inventory-adjusted quoting)
  - Fundamentalists (noisy observation of latent value $V_t$)
  - Trend Followers (dual-EMA momentum)
  - Noise Traders (Poisson arrivals with log-normal sizes and mild flow persistence)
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
├── index.html                  # Full-screen tiling terminal layout
├── style.css                   # Neutral dark institutional stylesheet
├── package.json                # Zero-dependency ESM manifest for node --test
├── src/
│   ├── engine/
│   │   ├── orderBook.js        # Integer-tick FIFO matching engine
│   │   └── ledger.js           # Integer-cent ledger & conservation verifier
│   ├── agents/
│   │   └── agentManager.js     # 4 agent populations & liquidity guards
│   ├── simulation/
│   │   └── marketSim.js        # V_t process, ring buffers, shocks, telemetry
│   ├── ui/
│   │   ├── chartCanvas.js      # OHLC + volume + dual EMA + V_t chart
│   │   ├── depthCanvas.js      # Cumulative Bid/Ask depth step curve
│   │   ├── statsCanvas.js      # Log-return histogram vs N(0,1)
│   │   └── controls.js         # Top-15 book, Time & Sales, ticket, sliders
│   └── main.js                 # Decoupled sim & render loop
└── tests/
    └── orderBook.test.js       # Unit & 1,500-tick stress test suite
```

```text
  [ V_t Process (GBM + Jumps) ]        [ Manual User Ticket ]
               |                                  |
               v                                  v
  +------------------------+           +---------------------+
  |     AgentManager       |           |     MarketSim       |
  | MM / Fund / Trend / NT | --------> | Shock & Orchestrator|
  +------------------------+           +----------+----------+
                                                  |
                                                  v
                                    +--------------------------+
                                    |  OrderBook (FIFO Engine) |
                                    +-------------+------------+
                                                  | trades
                                                  v
                      +---------------------------+---------------------------+
                      |                                                       |
                      v                                                       v
        +---------------------------+                           +--------------------------+
        |  Ledger (Exact Cents)     |                           | Ring Buffers (Bounded)   |
        |  PnL / Slippage / INV OK  |                           | OHLC / Trades / Returns  |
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

### Fundamentalists

Observe a noisy estimate $\hat{V}_i = V_t(1 + \epsilon_i)$ and trade whenever relative mispricing exceeds their threshold $\theta_{f,i}$:

$$\Delta_i = \frac{\hat{V}_i - m_t}{m_t}, \quad |\Delta_i| > \theta_{f,i}$$

### Trend Followers

Track fast and slow exponential moving averages ($E_{\text{fast}}$, $E_{\text{slow}}$) and submit directional orders when momentum exceeds $\theta_{m,i}$:

$$z_t = \frac{E_{\text{fast},t} - E_{\text{slow},t}}{E_{\text{slow},t}}, \quad |z_t| > \theta_{m,i}$$

### Noise Traders

Arrive according to a Poisson count $N_t \sim \text{Poisson}(\lambda_{\text{noise}})$ with mild sign autocorrelation and log-normal order sizes, mixing aggressive market orders with passive limit orders placed near the touch.

## Observable Stylized Facts

1. **Fat Tails (Leptokurtosis)**: Standardized log-returns diverge sharply from the Gaussian $\mathcal{N}(0,1)$ reference curve, especially during shocks and liquidity droughts (excess kurtosis $\kappa_{\text{ex}} \gg 0$).
2. **Bid-Ask Spread Dynamics**: Spreads remain tight under active Market Maker quoting and widen sharply during `LIQ FREEZE` or `FLASH CRASH` events as depth evacuates.
3. **Price Discovery & Mean Reversion**: After `V_T ±8%` jumps, Fundamentalists drive aggressive order flow until the mid-price converges back to $V_t$.
4. **Order Flow Impact & Slippage**: Large market sweeps (`WHALE BUY` / `WHALE SELL`) consume multiple resting levels, generating measurable adverse price impact proportional to consumed depth.
5. **Volatility Clustering**: Trend Followers amplify directional moves and sustain elevated realized volatility after initial shocks before reverting.

## Local Development & Testing

Run locally using Python's built-in static server (no build step required):

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

Run the unit and 1,500-tick stress test suite (Node.js 18+):

```bash
node --test tests/orderBook.test.js
```

## License

MIT License. See [LICENSE](LICENSE) for details.
