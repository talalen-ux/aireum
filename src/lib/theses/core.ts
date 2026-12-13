import { classify } from "../hyperliquid/universe";
import type { Crowd, Evidence, Post, SourceId, Thesis } from "./types";

/* ---------------- search terms ---------------- */

/** Names people actually use in forums, by bare Hyperliquid symbol. Extend as listings change. */
export const ALIASES: Record<string, string[]> = {
  BTC: ["bitcoin"], ETH: ["ethereum"], SOL: ["solana"], XRP: ["ripple"], BNB: ["binance coin"], DOGE: ["dogecoin"], HYPE: ["hyperliquid"],
  ADA: ["cardano"], AVAX: ["avalanche"], LINK: ["chainlink"], SUI: ["sui network"], TAO: ["bittensor"], LTC: ["litecoin"], TON: ["toncoin"],
  ANT: ["Anthropic"], AAPL: ["Apple"], MSFT: ["Microsoft"], GOOGL: ["Alphabet", "Google"], GOOG: ["Alphabet", "Google"], AMZN: ["Amazon"], META: ["Meta Platforms"],
  NVDA: ["Nvidia"], TSLA: ["Tesla"], NFLX: ["Netflix"], AMD: ["AMD"], INTC: ["Intel"], TSM: ["TSMC"], AVGO: ["Broadcom"], MU: ["Micron"], PLTR: ["Palantir"],
  ORCL: ["Oracle"], COIN: ["Coinbase"], MSTR: ["MicroStrategy", "Strategy"], HOOD: ["Robinhood"], CRCL: ["Circle"], CRWV: ["CoreWeave"], GME: ["GameStop"],
  GOLD: ["gold price", "XAUUSD"], XAU: ["gold price", "XAUUSD"], PAXG: ["gold price"], SILVER: ["silver price", "XAGUSD"], XAG: ["silver price", "XAGUSD"],
  PLATINUM: ["platinum price"], PALLADIUM: ["palladium price"], COPPER: ["copper price"], URANIUM: ["uranium price"],
  OIL: ["crude oil", "WTI"], WTI: ["crude oil", "WTI"], CL: ["crude oil", "WTI"], BRENT: ["Brent crude"], BRENTOIL: ["Brent crude"], NATGAS: ["natural gas"], NG: ["natural gas"],
  SPX: ["S&P 500", "SPY"], SP500: ["S&P 500", "SPY"], US500: ["S&P 500", "SPY"], NDX: ["Nasdaq 100", "QQQ"], US100: ["Nasdaq 100", "QQQ"], XYZ100: ["Nasdaq 100", "QQQ"],
  DJI: ["Dow Jones"], US30: ["Dow Jones"], RUT: ["Russell 2000", "IWM"], VIX: ["VIX"], DXY: ["dollar index", "DXY"], JP225: ["Nikkei"], GER40: ["DAX"],
  EUR: ["EURUSD", "euro dollar"], EURUSD: ["EURUSD"], JPY: ["USDJPY", "yen"], USDJPY: ["USDJPY", "yen"], GBP: ["GBPUSD", "cable"], GBPUSD: ["GBPUSD", "cable"],
};

/** Symbols that are ordinary English words or too short to search alone: only matched as $TICKER or by alias. */
export const AMBIGUOUS = new Set(["ANT", "S", "IO", "AR", "V", "MA", "BA", "OP", "ONE", "ALL", "ARM", "NOW", "APP", "GOLD", "OIL", "CL", "NG", "EUR", "SKY", "LIT", "MON", "PUMP"]);

export interface AssetQuery {
  coin: string;
  name: string;
  /** Phrases sent to the search APIs. */
  terms: string[];
  /** StockTwits stream symbol, or null when StockTwits has no sensible stream. */
  stocktwits: string | null;
  /** Lower-cased phrases a post must contain to count as about this asset. */
  match: string[];
}

export function assetQuery(coin: string, extraTerms: string[] = []): AssetQuery {
  const c = classify(coin);
  const sym = c.name.toUpperCase();
  const aliases = ALIASES[sym] ?? [];
  const cashtag = `$${sym}`;
  const terms = [...new Set([...(AMBIGUOUS.has(sym) || sym.length < 3 ? [] : [sym]), cashtag, ...aliases, ...extraTerms.map((t) => t.trim()).filter(Boolean)])];
  const stocktwits = c.assetClass === "Crypto" ? `${sym}.X` : c.assetClass === "Stocks" ? sym : c.assetClass === "Indices" && /^(SPY|QQQ|IWM|VIX)$/.test(aliases.at(-1) ?? "") ? aliases.at(-1)! : null;
  const match = terms.map((t) => t.toLowerCase());
  return { coin, name: aliases[0] ? `${sym} · ${aliases[0]}` : sym, terms, stocktwits, match };
}

/** True when the post mentions the asset by one of its match phrases (whole-word for bare tickers). */
export function mentions(post: Pick<Post, "title" | "text">, q: AssetQuery): boolean {
  const hay = `${post.title ?? ""}\n${post.text}`.toLowerCase();
  return q.match.some((m) => {
    if (m.startsWith("$")) return new RegExp(`\\${m}(?![a-z0-9])`, "i").test(hay);
    if (/^[a-z0-9]{2,6}$/.test(m)) return new RegExp(`(?<![a-z0-9$])${m}(?![a-z0-9])`, "i").test(hay);
    return hay.includes(m);
  });
}

/* ---------------- source parsers ---------------- */

export const MAX_TEXT = 1500;
const trim = (s: string) => {
  const clean = s.replace(/\r/g, "").trim();
  return clean.length > MAX_TEXT ? { text: clean.slice(0, MAX_TEXT), trimmed: true } : { text: clean, trimmed: false };
};
const iso = (sec: number) => (Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000).toISOString() : null);
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&#x2F;/g, "/");
const stripHtml = (s: string) => decode(s.replace(/<p>/gi, "\n\n").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Reddit listing (search results). */
export function parseRedditListing(json: unknown): Post[] {
  const kids = ((json as Obj)?.data as Obj)?.children;
  if (!Array.isArray(kids)) return [];
  return kids.flatMap((k): Post[] => {
    const d = (k as Obj)?.data as Obj;
    if (!d || !str(d.id)) return [];
    const { text, trimmed } = trim(str(d.selftext));
    return [{ id: `rd:${str(d.id)}`, source: "reddit", url: `https://www.reddit.com${str(d.permalink)}`, author: str(d.author) || null, venue: `r/${str(d.subreddit)}`,
      title: str(d.title) || null, text, createdAt: iso(Number(d.created_utc)), score: Number.isFinite(Number(d.score)) ? Number(d.score) : null, selfTag: null, trimmed }];
  });
}

/** Reddit comments endpoint ([post listing, comment listing]); top-level comments and one level of replies. */
export function parseRedditComments(json: unknown, threadTitle: string | null): Post[] {
  if (!Array.isArray(json) || json.length < 2) return [];
  const out: Post[] = [];
  const walk = (children: unknown, depth: number) => {
    if (!Array.isArray(children) || depth > 1) return;
    for (const k of children) {
      if ((k as Obj)?.kind !== "t1") continue;
      const d = (k as Obj).data as Obj;
      const body = str(d.body);
      if (!body || body === "[deleted]" || body === "[removed]") continue;
      const { text, trimmed } = trim(body);
      out.push({ id: `rc:${str(d.id)}`, source: "reddit", url: `https://www.reddit.com${str(d.permalink)}`, author: str(d.author) || null, venue: `r/${str(d.subreddit)}`,
        title: threadTitle, text, createdAt: iso(Number(d.created_utc)), score: Number.isFinite(Number(d.score)) ? Number(d.score) : null, selfTag: null, trimmed });
      walk(((d.replies as Obj)?.data as Obj)?.children, depth + 1);
    }
  };
  walk(((json[1] as Obj)?.data as Obj)?.children, 0);
  return out;
}

/** StockTwits symbol stream. Keeps the author's own Bullish/Bearish tag. */
export function parseStocktwits(json: unknown, symbol: string): Post[] {
  const msgs = (json as Obj)?.messages;
  if (!Array.isArray(msgs)) return [];
  return msgs.flatMap((m): Post[] => {
    const id = (m as Obj)?.id;
    if (id === undefined) return [];
    const user = (m as Obj).user as Obj | undefined;
    const tag = str((((m as Obj).entities as Obj)?.sentiment as Obj)?.basic).toLowerCase();
    const { text, trimmed } = trim(str((m as Obj).body));
    return [{ id: `st:${id}`, source: "stocktwits", url: `https://stocktwits.com/${str(user?.username)}/message/${id}`, author: str(user?.username) || null, venue: `$${symbol}`,
      title: null, text, createdAt: str((m as Obj).created_at) || null, score: null, selfTag: tag === "bullish" || tag === "bearish" ? tag : null, trimmed }];
  });
}

/** Hacker News via Algolia search (stories and comments). */
export function parseHn(json: unknown): Post[] {
  const hits = (json as Obj)?.hits;
  if (!Array.isArray(hits)) return [];
  return hits.flatMap((h): Post[] => {
    const d = h as Obj;
    const id = str(d.objectID);
    const raw = str(d.comment_text) || str(d.story_text);
    const title = str(d.title) || str(d.story_title) || null;
    if (!id || (!raw && !title)) return [];
    const { text, trimmed } = trim(stripHtml(raw));
    return [{ id: `hn:${id}`, source: "hackernews", url: `https://news.ycombinator.com/item?id=${id}`, author: str(d.author) || null, venue: "Hacker News",
      title, text, createdAt: str(d.created_at) || null, score: Number.isFinite(Number(d.points)) ? Number(d.points) : null, selfTag: null, trimmed }];
  });
}

/** X API v2 recent search. */
export function parseX(json: unknown): Post[] {
  const data = (json as Obj)?.data;
  if (!Array.isArray(data)) return [];
  const users = new Map<string, string>();
  const inc = ((json as Obj).includes as Obj)?.users;
  if (Array.isArray(inc)) for (const u of inc) users.set(str((u as Obj).id), str((u as Obj).username));
  return data.flatMap((t): Post[] => {
    const d = t as Obj;
    const id = str(d.id);
    if (!id) return [];
    const author = users.get(str(d.author_id)) || null;
    const m = (d.public_metrics as Obj) ?? {};
    const { text, trimmed } = trim(str(d.text));
    return [{ id: `x:${id}`, source: "x", url: `https://x.com/${author ?? "i"}/status/${id}`, author, venue: "X", title: null, text,
      createdAt: str(d.created_at) || null, score: Number(m.like_count ?? 0) + Number(m.retweet_count ?? 0), selfTag: null, trimmed }];
  });
}

/** Citations from Claude's web-search answer: each cited passage becomes a post. Uncited text is ignored. */
export function parseWebCitations(content: unknown): Post[] {
  if (!Array.isArray(content)) return [];
  const out = new Map<string, Post>();
  for (const block of content) {
    const cites = (block as Obj)?.citations;
    if ((block as Obj)?.type !== "text" || !Array.isArray(cites)) continue;
    for (const c of cites) {
      const url = str((c as Obj).url), quote = str((c as Obj).cited_text);
      if (!/^https?:\/\//.test(url) || !quote) continue;
      const key = `${url}#${quote.slice(0, 80)}`;
      if (out.has(key)) continue;
      const { text, trimmed } = trim(quote);
      let venue = "web";
      try { venue = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep "web" */ }
      out.set(key, { id: `wb:${out.size + 1}`, source: "web", url, author: null, venue, title: str((c as Obj).title) || null, text, createdAt: null, score: null, selfTag: null, trimmed });
    }
  }
  return [...out.values()];
}

/** Drop duplicates (same id, or same author posting the same text) and keep the newest first. */
export function dedupe(posts: Post[]): Post[] {
  const seen = new Set<string>(), out: Post[] = [];
  for (const p of posts) {
    const k2 = `${p.author ?? ""}|${p.text.slice(0, 120).toLowerCase()}`;
    if (seen.has(p.id) || (p.text && seen.has(k2))) continue;
    seen.add(p.id); if (p.text) seen.add(k2);
    out.push(p);
  }
  return out.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

/* ---------------- extraction integrity ---------------- */

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** A quote counts only if it appears word for word (ignoring case, spacing and curly quotes) in the cited post. */
export function quoteFound(quote: string, post: Pick<Post, "title" | "text">): boolean {
  const q = norm(quote.replace(/^(\.\.\.|…)|(\.\.\.|…)$/g, ""));
  return q.length >= 8 && norm(`${post.title ?? ""} ${post.text}`).includes(q);
}

/** Crowd tier from the share of distinct authors behind a thesis among all authors in the sample. */
export function crowdTier(authors: number, totalAuthors: number): Crowd {
  if (authors <= 1 || totalAuthors <= 0) return "fringe";
  const share = authors / totalAuthors;
  return share >= 0.2 ? "crowded" : share >= 0.08 ? "popular" : share >= 0.03 ? "minority" : "fringe";
}

export type RawThesis = Omit<Thesis, "authors" | "crowd">;

/**
 * Keeps only evidence that points at a real post with a verbatim quote, drops theses left without
 * evidence, and computes the crowd tier from distinct authors. Model text is never trusted on its own.
 */
export function validateTheses(raw: RawThesis[], posts: Post[]): { theses: Thesis[]; dropped: { theses: number; quotes: number } } {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const totalAuthors = new Set(posts.map((p) => p.author ?? p.id)).size;
  let droppedQuotes = 0, droppedTheses = 0;
  const theses: Thesis[] = [];
  for (const t of raw) {
    const evidence: Evidence[] = [];
    for (const e of t.evidence ?? []) {
      const p = byId.get(e.postId);
      if (p && quoteFound(e.quote, p) && !evidence.some((x) => x.postId === e.postId)) evidence.push(e);
      else droppedQuotes++;
    }
    if (!evidence.length) { droppedTheses++; continue; }
    const authors = new Set(evidence.map((e) => byId.get(e.postId)!.author ?? e.postId)).size;
    theses.push({ ...t, evidence, authors, crowd: crowdTier(authors, totalAuthors) });
  }
  theses.sort((a, b) => b.authors - a.authors);
  return { theses, dropped: { theses: droppedTheses, quotes: droppedQuotes } };
}

export const SOURCE_LABEL: Record<SourceId, string> = { reddit: "Reddit", stocktwits: "StockTwits", hackernews: "Hacker News", x: "X", telegram: "Telegram", web: "Web (Claude search)" };
