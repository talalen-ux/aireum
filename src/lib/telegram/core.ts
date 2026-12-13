/**
 * Public Telegram channels via their web preview (https://t.me/s/<channel>): no account, no API key.
 * Only public channels have a preview; private groups need a member account and are not covered.
 */

export interface TgPost {
  /** "<channel>/<number>", Telegram's own post id. */
  id: string;
  channel: string;
  num: number;
  url: string;
  text: string;
  createdAt: string | null;
  views: string | null;
  hasMedia: boolean;
}

/** Telegram public usernames: 5–32 letters, digits or underscores, starting with a letter. */
export const validChannel = (c: string) => /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(c);

/** Accepts "name", "@name", "t.me/name", "https://t.me/s/name". Returns null for anything else. */
export function normalizeChannel(input: string): string | null {
  const m = input.trim().match(/^(?:https?:\/\/)?(?:t\.me\/(?:s\/)?|@)?([A-Za-z][A-Za-z0-9_]{4,31})\/?$/);
  return m && validChannel(m[1]) ? m[1] : null;
}

const decode = (s: string) => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

export function htmlToText(html: string): string {
  return decode(html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/\n{3,}/g, "\n\n").trim();
}

/** Parses the preview page. Posts come back oldest first, as Telegram lists them. */
export function parseChannelPage(html: string, channel: string): TgPost[] {
  const out: TgPost[] = [];
  const chunks = html.split(/<div class="tgme_widget_message_wrap/).slice(1);
  for (const chunk of chunks) {
    const id = chunk.match(/data-post="([A-Za-z0-9_]+)\/(\d+)"/);
    if (!id || id[1].toLowerCase() !== channel.toLowerCase()) continue;
    const textHtml = chunk.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const time = chunk.match(/<time[^>]*datetime="([^"]+)"/);
    const views = chunk.match(/<span class="tgme_widget_message_views">([^<]+)<\/span>/);
    const num = Number(id[2]);
    out.push({
      id: `${id[1]}/${num}`, channel: id[1], num, url: `https://t.me/${id[1]}/${num}`,
      text: textHtml ? htmlToText(textHtml[1]) : "",
      createdAt: time ? new Date(time[1]).toISOString() : null,
      views: views ? decode(views[1]).trim() : null,
      hasMedia: /tgme_widget_message_(photo|video|document|roundvideo)/.test(chunk),
    });
  }
  return out.sort((a, b) => a.num - b.num);
}

/** Posts newer than the last number seen for their channel. */
export function newerThan(posts: TgPost[], seen: Record<string, number>): TgPost[] {
  return posts.filter((p) => p.num > (seen[p.channel] ?? 0));
}

/**
 * Hyperliquid markets a post names: $TICKER cashtags anywhere, bare tickers only when they are
 * 3+ capital letters and listed, and the forum aliases. Returns bare symbols, upper-case.
 */
export function detectSymbols(text: string, listed: Set<string>, aliases: Record<string, string[]> = {}, ambiguous: Set<string> = new Set()): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\$([A-Za-z][A-Za-z0-9]{0,9})\b/g)) {
    const s = m[1].toUpperCase();
    if (listed.has(s)) found.add(s);
  }
  for (const m of text.matchAll(/(?<![A-Za-z0-9$#])([A-Z][A-Z0-9]{2,9})(?![A-Za-z0-9])/g)) {
    const s = m[1].replace(/(USDT|USDC|USD|PERP)$/, "") || m[1];
    if (listed.has(s) && !ambiguous.has(s)) found.add(s);
  }
  const low = text.toLowerCase();
  for (const [sym, names] of Object.entries(aliases)) {
    if (listed.has(sym) && names.some((n) => n.length >= 4 && new RegExp(`(?<![a-z])${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`).test(low))) found.add(sym);
  }
  return [...found];
}

/* ---------------- trade-call extraction integrity ---------------- */

export type CallKind = "trade_call" | "view" | "news" | "other";

export interface TgCall {
  postId: string;
  kind: CallKind;
  /** Bare Hyperliquid symbol, e.g. "BTC", "ANT", "GOLD". */
  market: string;
  direction: "long" | "short" | "neutral";
  /** Numbers exactly as written in the post. */
  entry: string[];
  targets: string[];
  stop: string | null;
  leverage: string | null;
  summary: string;
  quote: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
const numberIn = (n: string, text: string) => {
  const digits = n.replace(/[^\d.]/g, "");
  return digits.length > 0 && text.replace(/,/g, "").includes(digits.replace(/^0+(?=\d)/, ""));
};

/**
 * Keeps a call only if its post exists, its quote is verbatim, and its market is named in the post
 * (as $TICKER, the bare ticker, or an alias). Price levels that do not appear in the post are removed.
 */
export function validateCalls(raw: TgCall[], posts: TgPost[], symbolsByPost: Map<string, string[]>): { calls: TgCall[]; dropped: number } {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const calls: TgCall[] = [];
  let dropped = 0;
  for (const c of raw) {
    const p = byId.get(c.postId);
    const market = String(c.market ?? "").toUpperCase().replace(/^\$/, "");
    const named = p && (symbolsByPost.get(p.id) ?? []).includes(market);
    const quoteOk = p && norm(c.quote).length >= 6 && norm(p.text).includes(norm(c.quote));
    if (!p || !named || !quoteOk) { dropped++; continue; }
    calls.push({
      ...c, market,
      entry: (c.entry ?? []).filter((n) => numberIn(n, p.text)),
      targets: (c.targets ?? []).filter((n) => numberIn(n, p.text)),
      stop: c.stop && numberIn(c.stop, p.text) ? c.stop : null,
      leverage: c.leverage && norm(p.text).includes(norm(c.leverage)) ? c.leverage : null,
    });
  }
  return { calls, dropped };
}
