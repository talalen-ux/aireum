/**
 * The market conclusion: one headline, one sentence and three numbers that say who controls the
 * daily trend and what leverage is doing. Descriptive only: it is not a forecast and carries no
 * measured edge, so it never says "buy" or "sell".
 *
 * Trend: Supertrend(10, 3) on daily candles (ATR by Wilder's smoothing, bands on the bar midpoint).
 * "Day N" counts daily bars since the last flip, the flip day being day 1.
 */

export interface DailyBar { t: number; o: number; h: number; l: number; c: number }

export interface Trend {
  dir: "up" | "down";
  /** days since the flip, the flip day being day 1 */
  day: number;
  /** open time (ms) of the flip day */
  since: number;
  /** the Supertrend line today: the stop that would flip the trend on a daily close */
  flipLevel: number;
  /** close on the day before the flip, to measure the move since */
  closeAtFlip: number;
}

export const ST_PERIOD = 10;
export const ST_MULT = 3;

export function supertrend(bars: DailyBar[], n = ST_PERIOD, m = ST_MULT): Trend | null {
  if (bars.length < n + 2) return null;
  const tr = bars.map((b, i) => (i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c))));
  let atr = tr.slice(0, n).reduce((a, b) => a + b, 0) / n;
  let up = NaN, dn = NaN, dir: 1 | -1 = 1;
  const dirs: (1 | -1 | 0)[] = new Array(bars.length).fill(0);
  const lines: number[] = new Array(bars.length).fill(NaN);
  for (let i = n; i < bars.length; i++) {
    atr = (atr * (n - 1) + tr[i]) / n;
    const mid = (bars[i].h + bars[i].l) / 2;
    const bu = mid + m * atr, bl = mid - m * atr;
    const pc = bars[i - 1].c;
    up = Number.isNaN(up) || bu < up || pc > up ? bu : up;
    dn = Number.isNaN(dn) || bl > dn || pc < dn ? bl : dn;
    if (dir === 1 && bars[i].c < dn) dir = -1;
    else if (dir === -1 && bars[i].c > up) dir = 1;
    dirs[i] = dir;
    lines[i] = dir === 1 ? dn : up;
  }
  const last = bars.length - 1;
  let k = last;
  while (k > n && dirs[k - 1] === dirs[last]) k--;
  return { dir: dirs[last] === 1 ? "up" : "down", day: last - k + 1, since: bars[k].t, flipLevel: lines[last], closeAtFlip: bars[Math.max(0, k - 1)].c };
}

/** Hyperliquid funding is an hourly rate; APR in percent */
export const hourlyToApr = (r: number) => r * 24 * 365 * 100;

export interface ConclusionInput {
  coin: string;
  price: number;
  trend: Trend;
  /** current funding, APR % */
  fundingApr: number | null;
  /** mean funding over the last 14 days, APR % */
  fundingApr14d: number | null;
  /** open interest in USD across the venues summed */
  oiUsd: number | null;
  /** 24h change of open interest, % (venues with history only) */
  oiChg24h: number | null;
  /** change of open interest since the trend flipped, % (venues with history only) */
  oiChgTrend: number | null;
}

export interface Conclusion {
  headline: string;
  sentence: string;
  bullets: { label: string; value: string; note: string }[];
  /** leverage state, for the badge */
  leverage: "flushed" | "building" | "unwinding" | "shorts crowding" | "longs crowding" | "neutral";
}

/**
 * Both Binance and Hyperliquid charge a default 0.01% per 8 hours (10.95% APR) when the perp trades
 * at its index: that is the "nobody is crowded" level, not 0%. Crowding is read as the premium over it.
 */
export const BASE_APR = 10.95;
const CALM = 5; // |APR - BASE_APR| below this: no side is paying a premium
const HOT = 10; // premium over the baseline at which a side is crowding
const NEAR_ZERO_APR = 3; // |APR| below this reads as "near 0%"
const OI_MOVE = 5; // 24h OI change that counts as building or unwinding
const FLUSH = -15; // OI change since the flip that counts as a flush

const pct = (x: number, d = 1) => `${x >= 0 ? "+" : ""}${x.toFixed(d)}%`;
export const usdShort = (x: number) => (x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : `$${Math.round(x).toLocaleString("en-US")}`);
const px = (x: number) => `$${x.toLocaleString("en-US", { maximumFractionDigits: x >= 100 ? 0 : x >= 1 ? 2 : 5 })}`;

function fundingPhrase(f: number | null): string {
  if (f === null) return "unread";
  if (Math.abs(f) < NEAR_ZERO_APR) return "back near zero";
  if (Math.abs(f - BASE_APR) < CALM) return "back at its 11% default";
  return f > BASE_APR ? "still carrying a long premium" : "below its default";
}

export function leverageState(i: Pick<ConclusionInput, "fundingApr" | "oiChg24h" | "oiChgTrend">): Conclusion["leverage"] {
  const prem = i.fundingApr === null ? null : i.fundingApr - BASE_APR, d = i.oiChg24h, t = i.oiChgTrend;
  if (prem !== null && prem <= -HOT && (d ?? 0) >= 2) return "shorts crowding";
  if (prem !== null && prem >= HOT && (d ?? 0) >= 2) return "longs crowding";
  if (d !== null && d >= OI_MOVE) return "building";
  if (d !== null && d <= -OI_MOVE) return "unwinding";
  if (t !== null && t <= FLUSH && (prem === null || prem < CALM)) return "flushed";
  return "neutral";
}

const HEAD: Record<Conclusion["leverage"], string> = {
  flushed: "Leverage Flushed Out",
  building: "Leverage Building",
  unwinding: "Leverage Unwinding",
  "shorts crowding": "Shorts Piling In",
  "longs crowding": "Longs Crowding In",
  neutral: "Leverage Steady",
};

export function compose(i: ConclusionInput): Conclusion {
  const down = i.trend.dir === "down";
  const lev = leverageState(i);
  const trendWord = down ? "Downtrend" : "Uptrend";
  const headline = `${i.coin} ${trendWord} (Day ${i.trend.day}): ${HEAD[lev]}`;

  const control = down ? "Sellers still control the daily trend" : "Buyers still control the daily trend";
  const tail: Record<Conclusion["leverage"], string> = {
    flushed: `speculative excess has cleared, with open interest ${i.oiChgTrend !== null ? `${pct(i.oiChgTrend, 0)} since the trend turned` : "down"} and funding ${fundingPhrase(i.fundingApr)}`,
    building: `new leverage is coming in, with open interest ${pct(i.oiChg24h ?? 0)} in 24 hours`,
    unwinding: `positions are being closed, with open interest ${pct(i.oiChg24h ?? 0)} in 24 hours`,
    "shorts crowding": `shorts are adding and paying to hold, which leaves room for a squeeze`,
    "longs crowding": `longs are adding and paying up to hold, which leaves room for a long squeeze`,
    neutral: `leverage is little changed and funding is ${fundingPhrase(i.fundingApr).replace(/^back /, "")}`,
  };
  const joiner = (down && (lev === "flushed" || lev === "unwinding")) || (!down && lev === "building") ? ", while " : ", and ";
  const sentence = `${control}${joiner}${tail[lev]}.`;

  const bullets: Conclusion["bullets"] = [];
  const moveSince = 100 * (i.price / i.trend.closeAtFlip - 1);
  bullets.push({ label: `${i.coin} Price`, value: px(i.price), note: `Daily ${trendWord}, Day ${i.trend.day} · ${pct(moveSince)} since it turned · flips ${down ? "up" : "down"} on a daily close ${down ? "above" : "below"} ${px(i.trend.flipLevel)}` });

  if (i.fundingApr !== null) {
    const f = i.fundingApr, prem = f - BASE_APR;
    const was = i.fundingApr14d === null ? 0 : i.fundingApr14d - BASE_APR;
    let note: string;
    if (Math.abs(prem) < CALM) note = was >= HOT ? "crowded longs cleared" : was <= -HOT ? "crowded shorts cleared" : "perp at its index: no side paying a premium";
    else if (Math.abs(f) < NEAR_ZERO_APR) note = was >= HOT ? "crowded longs cleared" : "below the 11% default: longs have stepped back";
    else if (prem > 0) note = prem >= HOT ? "longs paying up to hold" : "longs paying a modest premium";
    else note = prem <= -HOT ? "shorts paying to hold" : "shorts leaning, a modest discount";
    const per8h = `${f >= 0 ? "+" : ""}${(f / 1095).toFixed(4)}%/8h`;
    const word = Math.abs(f) < NEAR_ZERO_APR ? `Reset near 0% (${pct(f)} APR)` : Math.abs(prem) < CALM ? `At the baseline (${pct(f)} APR, ${per8h})` : `${pct(f)} APR (${per8h})`;
    bullets.push({ label: "Funding Rate", value: word, note });
  }
  if (i.oiUsd !== null) {
    const parts = [i.oiChg24h !== null ? `${pct(i.oiChg24h)} in 24h` : null, i.oiChgTrend !== null ? `${pct(i.oiChgTrend, 0)} since the trend turned` : null].filter(Boolean);
    bullets.push({ label: "Futures Open Interest", value: usdShort(i.oiUsd), note: parts.join(" · ") });
  }
  return { headline, sentence, bullets, leverage: lev };
}

/** the conclusion as plain text, for copying into a post */
export function asText(c: Conclusion): string {
  return [c.headline, "", c.sentence, "", ...c.bullets.map((b) => `• ${b.label}: ${b.value}${b.note ? ` (${b.note})` : ""}`)].join("\n");
}
