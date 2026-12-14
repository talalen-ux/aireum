# Merging ATLAS (aireum) and Master Terminal into one terminal

Status: **in progress.** Steps 1–2 are done (Cross-Asset view: as-of date, DEFCON, relative value, ratio inspector). Thesis Finder, the Telegram channel watcher, the Watchlist, the Scalp probability tab and the Tops & Bottoms scanner added (new, not from either repo). Next: Sector Matrix, which can reuse `src/lib/hyperliquid/universe.ts`.

## The two codebases

| | ATLAS (`talalen-ux/aireum`) | Master Terminal (`talalen-ux/masterterminal`) |
|---|---|---|
| Stack | Next.js 16, React 19, TypeScript, Web Worker engine, Zustand, Tailwind | Plain JS (~1,900 lines), one self-contained `dist/index.html`, one Vercel function |
| Focus | Live crypto microstructure: order books, flow, liquidations, options, risk sizing | Cross-asset daily research: macro, relative value, on-chain supply, structure, forecast audit |
| Time scale | Seconds to 1 week | Daily and weekly, with replay to any past date |
| Tests | 105 vitest + 10 pytest | 3 node scripts (`test-matrix`, `test-holder`, `test-live`) |
| Data | Live venue WebSockets/REST, simulator, NDJSON replay | Embedded 2 MB dataset (FRED, Cboe, Binance archive, RFSD outputs) + live public feeds |
| UI | 13 views, sidebar, keyboard shortcuts | 14 workspaces in a "command bridge" layout with side consoles |

They overlap very little. ATLAS answers *what is happening in crypto right now and can I survive this trade*; Master Terminal answers *where are we across markets and in history*. That makes them good merge candidates.

## Recommendation: ATLAS is the base

Port Master Terminal's workspaces into ATLAS as new views. ATLAS has the type contract, the tested venue adapters, the worker engine and the test suite; Master Terminal's code is small and mostly pure maths that translates cleanly to TypeScript. The bridge look can come over as a theme later if wanted.

## What to bring over from Master Terminal

| Piece | Source files | Lands in ATLAS as | Notes | Size |
|---|---|---|---|---|
| **Sector Matrix** | `matrix-core.js`, `matrix.js` | `src/lib/matrix/` + `MatrixView` | Every Hyperliquid stock/index/commodity/FX perp + top 30 crypto, momentum state on 1H–3D rungs, TREND/BREAKOUT/REVERSAL labels, pair screen. Reuse ATLAS's Hyperliquid adapter for transport | M |
| **Holder Supply** | `holder-core.js`, `holder.js`, `api/onchain.js` | `src/lib/onchain/`, `src/app/api/onchain/route.ts`, `HolderView` | Fills ATLAS's "on-chain: Unavailable" gap with free Coin Metrics / CoreCharts / BGeometrics data | M |
| **DEFCON risk gauge** | part of `app.js` | Panel on Command + Macro views | VIX percentile, SPX 20-obs return, 10Y change. Pairs naturally with ATLAS's VIX 2B work | S |
| **Deep Cheap + Pairs Matrix** | part of `app.js` | `RelativeValueView` | 252-obs ratio percentiles and correlations across crypto, indices, oil, EUR/USD, rates | S |
| **Global Observatory + as-of replay** | `app.js`, `data/*.csv` | `ObservatoryView` + a global "as-of date" control | Different from ATLAS's tick replay: cuts every daily series at a chosen date. Keep both | M |
| **Structure tools** (Market Clock, Dynamic Stochastic, Market Memory) | `live-structure.js`, `app.js` | Panels on Technicals view | Confirmed swing pivots and cycle age; complements Gann/2B pivots | S |
| **Truth Ledger** | `app.js`, `data/forecast_ledger.csv`, `public_predictions.csv` | Merge with ATLAS **Journal** into one "Track Record" view | Both score forecasts against outcomes; one place for calibration | S |
| Macro history CSVs | `data/*.csv`, `refresh_macro.py` | `public/data/` or `research/data/` | Gives ATLAS macro view history without a FRED key; API route stays for fresh values | S |

### Bring over only as clearly-labeled archive (optional)

Fractal DNA, Atom Valuation, Conditional Scenarios and Asymmetry Scanner all display outputs of the RFSD model family, which Master Terminal's own README says was **rejected**. They also need the external RFSD V2 package to regenerate, which is in neither repo. Suggest: include them in a single "RFSD Archive" view behind the Track Record, read-only, or leave them out.

## What to drop

| Piece | Why |
|---|---|
| `live.js` (Binance/Coinbase/Hyperliquid/Deribit live quotes) | ATLAS's adapters already cover these venues with sequence checking and resync |
| `classic/index.html`, `shell.classic.html`, `dist/` | Recovered original and build output; the dataset gets split into data files instead |
| `tools/bundle.py`, `build.py` | Single-file bundling isn't needed in Next.js (keep `build.py` only if RFSD regeneration matters) |
| Bridge consoles' feed health | ATLAS's System view already does this |

## Where they conflict

1. **Two meanings of "replay".** ATLAS replays a recorded tick stream; Master Terminal sets a historical as-of date. Name them differently in the UI ("Tick replay" vs "As-of date").
2. **2 MB embedded dataset.** Split into per-series JSON/CSV under `public/data/` and load on demand, instead of inlining in the page.
3. **Look and feel.** ATLAS's Tailwind dark UI vs the neon bridge. Default to ATLAS; bridge as an optional theme later.
4. **Data licensing.** Master Terminal is a **public** repo carrying FRED and Cboe snapshots; its README flags redistribution terms. Decide which repo stays canonical and whether it should be public.

## Suggested order

1. ✅ Add the data files and an as-of date to the store (foundation for the rest). Data is fetched at runtime by `/api/xasset`; the local import is gitignored.
2. ✅ DEFCON + Relative Value (small, pure maths, quick wins). Parity-checked against the original JS on 41 dates: identical results.
3. Sector Matrix on the existing Hyperliquid adapter.
4. Holder Supply + `/api/onchain` route.
5. Observatory, structure panels, and the merged Track Record.
6. Port the three Master Terminal test scripts to vitest as each piece lands.

Rough size: S ≈ a few hours, M ≈ a day. Whole merge ≈ 4–6 working days.

## Open decisions

- Which repo becomes the master (recommended: `aireum`, and archive `masterterminal`).
- Keep or drop the RFSD archive views.
- Keep the bridge skin as a theme, or drop it.
