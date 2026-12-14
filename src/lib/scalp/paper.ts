/**
 * Paper futures account for the Scalp tab: market fills at the live price with Hyperliquid's taker fee,
 * cross margin at a chosen leverage, hourly funding on open positions, an approximate liquidation
 * price per position and forced liquidation when the account falls below maintenance.
 *
 * Margin model (Hyperliquid's, simplified): initial margin = notional / leverage, with leverage capped
 * at the market's maximum; maintenance margin = half of the initial margin at the market's maximum
 * leverage, i.e. notional × 1 / (2 × maxLeverage). Margin tiers for very large positions are ignored.
 * In cross margin the whole account backs every position, so one position's liquidation price depends
 * on the others' unrealised PnL; the figure shown holds the other positions at their current prices.
 * No real orders are sent.
 */
export type Side = "long" | "short";
export const TAKER_FEE = 0.00045; // Hyperliquid base-tier taker fee, 0.045%

export interface Position {
  coin: string;
  /** Signed size in coin units: positive long, negative short. */
  size: number;
  entry: number;
  /** Leverage used for initial margin (account leverage capped at the market maximum). */
  lev: number;
  /** Maintenance margin ratio, 1 / (2 × market max leverage). */
  mm: number;
}
export interface Fill { ts: number; coin: string; side: Side; price: number; size: number; notional: number; fee: number; realized: number; pUp: number | null; horizon: string | null; kind?: "order" | "liquidation" }
export interface Book {
  /** Cash equity: deposits + realised PnL − fees − funding paid. Unrealised PnL is not included. */
  equity: number;
  realized: number;
  fees: number;
  /** Funding paid (positive) or received (negative) so far. */
  funding: number;
  liquidations: number;
  positions: Record<string, Position>;
  fills: Fill[];
}

export const newBook = (equity = 10_000): Book => ({ equity, realized: 0, fees: 0, funding: 0, liquidations: 0, positions: {}, fills: [] });

/** Maintenance margin ratio for a market with this maximum leverage. */
export const maintenanceRatio = (maxLeverage: number) => 1 / (2 * Math.max(1, maxLeverage));

export const unrealized = (p: Position | undefined, price: number) => (p && price > 0 ? p.size * (price - p.entry) : 0);

/** Σ initial margin across open positions. */
export const marginUsed = (b: Book) => Object.values(b.positions).reduce((s, p) => s + (Math.abs(p.size) * p.entry) / p.lev, 0);

/** Equity plus unrealised PnL at the given prices (missing prices count as flat). */
export const accountValue = (b: Book, prices: Record<string, number>) =>
  b.equity + Object.values(b.positions).reduce((s, p) => s + unrealized(p, prices[p.coin] ?? 0), 0);

/** Σ maintenance margin at the given prices. */
export const maintenanceTotal = (b: Book, prices: Record<string, number>) =>
  Object.values(b.positions).reduce((s, p) => s + Math.abs(p.size) * (prices[p.coin] ?? p.entry) * p.mm, 0);

/** Margin still available for new positions. */
export const marginAvailable = (b: Book, prices: Record<string, number>) => accountValue(b, prices) - marginUsed(b);

/**
 * Approximate cross-margin liquidation price of one position: the price at which account value equals
 * total maintenance, holding every other position at its current price. null when the position cannot
 * be liquidated by its own price alone (a long whose backing exceeds its notional).
 */
export function liquidationPrice(b: Book, coin: string, prices: Record<string, number>): number | null {
  const p = b.positions[coin];
  if (!p) return null;
  const others = Object.values(b.positions).filter((o) => o.coin !== coin);
  const backing = b.equity
    + others.reduce((s, o) => s + unrealized(o, prices[o.coin] ?? 0), 0)
    - others.reduce((s, o) => s + Math.abs(o.size) * (prices[o.coin] ?? o.entry) * o.mm, 0);
  const q = Math.abs(p.size);
  // long: backing + q(P − E) = q·P·mm  →  P = (qE − backing) / (q(1 − mm))
  // short: backing + q(E − P) = q·P·mm →  P = (qE + backing) / (q(1 + mm))
  const liq = p.size > 0 ? (q * p.entry - backing) / (q * (1 - p.mm)) : (q * p.entry + backing) / (q * (1 + p.mm));
  return liq > 0 ? liq : null;
}

/**
 * Applies one market fill of `notional` USD at `price`. Returns a new book. `lev` and `maxLeverage`
 * describe the market; the effective leverage is min(lev, maxLeverage). Opening or adding is refused
 * (book returned unchanged, with `reason`) when the margin needed exceeds what is available.
 */
export function trade(
  b: Book, coin: string, side: Side, notional: number, price: number, ts: number,
  pUp: number | null = null, horizon: string | null = null,
  opts: { lev?: number; maxLeverage?: number; prices?: Record<string, number>; fee?: number; kind?: "order" | "liquidation" } = {},
): Book & { reason?: string } {
  if (!(notional > 0) || !(price > 0)) return b;
  const maxLev = Math.max(1, opts.maxLeverage ?? 1);
  const lev = Math.min(Math.max(1, opts.lev ?? 1), maxLev);
  const fee = opts.fee ?? TAKER_FEE;
  const qty = (side === "long" ? 1 : -1) * (notional / price);
  const pos = b.positions[coin] ?? { coin, size: 0, entry: 0, lev, mm: maintenanceRatio(maxLev) };
  let realized = 0, size = pos.size + qty, entry = pos.entry;
  const adding = pos.size === 0 || Math.sign(pos.size) === Math.sign(qty);
  if (adding) {
    entry = (Math.abs(pos.size) * pos.entry + Math.abs(qty) * price) / Math.abs(size); // average in
  } else {
    const closed = Math.min(Math.abs(qty), Math.abs(pos.size));
    realized = closed * (price - pos.entry) * Math.sign(pos.size);
    if (Math.abs(qty) > Math.abs(pos.size)) entry = price; // flipped: the remainder opens at this price
    if (Math.abs(size) < 1e-12) { size = 0; entry = 0; }
  }
  // margin check on the part that opens new exposure
  const opened = adding ? Math.abs(qty) : Math.max(0, Math.abs(qty) - Math.abs(pos.size));
  if (opened > 0 && opts.kind !== "liquidation") {
    const need = (opened * price) / lev + notional * fee;
    const avail = marginAvailable(b, { ...(opts.prices ?? {}), [coin]: price }) + (adding ? 0 : realized);
    if (need > avail + 1e-9) return { ...b, reason: `needs ${need.toFixed(2)} margin, ${Math.max(0, avail).toFixed(2)} available` };
  }
  const f = notional * fee;
  const positions = { ...b.positions };
  if (size === 0) delete positions[coin]; else positions[coin] = { coin, size, entry, lev: pos.lev, mm: pos.mm };
  return {
    ...b,
    equity: b.equity + realized - f,
    realized: b.realized + realized,
    fees: b.fees + f,
    positions,
    fills: [{ ts, coin, side, price, size: Math.abs(qty), notional, fee: f, realized, pUp, horizon, kind: opts.kind ?? "order" }, ...b.fills].slice(0, 500),
  };
}

/** Closes the whole position in `coin` at `price`. */
export function close(b: Book, coin: string, price: number, ts: number, pUp: number | null = null, horizon: string | null = null, kind: "order" | "liquidation" = "order"): Book {
  const pos = b.positions[coin];
  if (!pos) return b;
  return trade(b, coin, pos.size > 0 ? "short" : "long", Math.abs(pos.size) * price, price, ts, pUp, horizon, { kind });
}

/**
 * Charges `hours` of funding on every open position. `rates` are hourly funding rates (Hyperliquid's
 * `funding` field): longs pay when the rate is positive, shorts receive, and the reverse when negative.
 */
export function accrueFunding(b: Book, rates: Record<string, number>, prices: Record<string, number>, hours: number): Book {
  if (!(hours > 0)) return b;
  let paid = 0;
  for (const p of Object.values(b.positions)) {
    const r = rates[p.coin], px = prices[p.coin];
    if (!Number.isFinite(r) || !(px > 0)) continue;
    paid += p.size * px * r * hours;
  }
  if (!paid) return b;
  return { ...b, equity: b.equity - paid, funding: b.funding + paid };
}

/** If account value is below total maintenance, closes every position at the given prices. */
export function liquidateIfNeeded(b: Book, prices: Record<string, number>, ts: number): Book {
  if (!Object.keys(b.positions).length) return b;
  if (accountValue(b, prices) >= maintenanceTotal(b, prices)) return b;
  let out: Book = b;
  for (const p of Object.values(b.positions)) {
    const px = prices[p.coin];
    if (px > 0) out = close(out, p.coin, px, ts, null, null, "liquidation");
  }
  return { ...out, liquidations: out.liquidations + 1 };
}
