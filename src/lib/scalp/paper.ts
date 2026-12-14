/**
 * Paper position book for scaling in and out in fixed steps (e.g. 1% of equity per click).
 * Sizes are in coin units; a positive size is long, negative is short. Taker fees are charged on
 * every fill. Adding on the same side averages the entry; trading against the position realises
 * PnL on the closed part, and a trade bigger than the position flips it.
 */

export type Side = "long" | "short";
export const TAKER_FEE = 0.00045; // Hyperliquid base-tier taker fee, 0.045%

export interface Position { coin: string; size: number; entry: number }
export interface Fill { ts: number; coin: string; side: Side; price: number; size: number; notional: number; fee: number; realized: number; pUp: number | null; horizon: string | null }
export interface Book { equity: number; realized: number; fees: number; positions: Record<string, Position>; fills: Fill[] }

export const newBook = (equity = 10_000): Book => ({ equity, realized: 0, fees: 0, positions: {}, fills: [] });

/** Applies one market fill of `notional` USD at `price`. Returns a new book. */
export function trade(b: Book, coin: string, side: Side, notional: number, price: number, ts: number, pUp: number | null = null, horizon: string | null = null, fee = TAKER_FEE): Book {
  if (!(notional > 0) || !(price > 0)) return b;
  const qty = (side === "long" ? 1 : -1) * (notional / price);
  const pos = b.positions[coin] ?? { coin, size: 0, entry: 0 };
  let realized = 0, size = pos.size + qty, entry = pos.entry;
  if (pos.size === 0 || Math.sign(pos.size) === Math.sign(qty)) {
    entry = (Math.abs(pos.size) * pos.entry + Math.abs(qty) * price) / Math.abs(size); // average in
  } else {
    const closed = Math.min(Math.abs(qty), Math.abs(pos.size));
    realized = closed * (price - pos.entry) * Math.sign(pos.size);
    if (Math.abs(qty) > Math.abs(pos.size)) entry = price; // flipped: the remainder opens at this price
    if (Math.abs(size) < 1e-12) { size = 0; entry = 0; }
  }
  const f = notional * fee;
  const positions = { ...b.positions };
  if (size === 0) delete positions[coin]; else positions[coin] = { coin, size, entry };
  return {
    equity: b.equity + realized - f,
    realized: b.realized + realized,
    fees: b.fees + f,
    positions,
    fills: [{ ts, coin, side, price, size: Math.abs(qty), notional, fee: f, realized, pUp, horizon }, ...b.fills].slice(0, 500),
  };
}

/** Closes the whole position in `coin` at `price`. */
export function close(b: Book, coin: string, price: number, ts: number, pUp: number | null = null, horizon: string | null = null): Book {
  const pos = b.positions[coin];
  if (!pos) return b;
  return trade(b, coin, pos.size > 0 ? "short" : "long", Math.abs(pos.size) * price, price, ts, pUp, horizon);
}

export const unrealized = (p: Position | undefined, price: number) => (p && price > 0 ? p.size * (price - p.entry) : 0);
