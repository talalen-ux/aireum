import { describe, expect, it } from "vitest";
import { classify, parseUniverse } from "../hyperliquid/universe";
import { assetQuery, crowdTier, dedupe, mentions, parseHn, parseRedditComments, parseRedditListing, parseStocktwits, parseWebCitations, parseX, quoteFound, validateTheses, type RawThesis } from "./core";
import type { Post } from "./types";

const post = (id: string, text: string, author: string | null = id, extra: Partial<Post> = {}): Post =>
  ({ id, source: "reddit", url: "https://x", author, venue: "r/test", title: null, text, createdAt: null, score: null, selfTag: null, trimmed: false, ...extra });

describe("Hyperliquid universe", () => {
  it("classifies main and builder-exchange coins", () => {
    expect(classify("BTC")).toMatchObject({ dex: "", name: "BTC", assetClass: "Crypto" });
    expect(classify("xyz:ANT")).toMatchObject({ dex: "xyz", name: "ANT", group: "Software & AI", assetClass: "Stocks" });
    expect(classify("xyz:GOLD").assetClass).toBe("Commodities");
    expect(classify("xyz:ZZZZ").group).toBe("Other listed");
  });

  it("parses metaAndAssetCtxs and drops delisted or idle markets", () => {
    const payload = [{ universe: [{ name: "ANT" }, { name: "OLD", isDelisted: true }, { name: "IDLE" }] },
      [{ markPx: "110", prevDayPx: "100", dayNtlVlm: "5e7", funding: "0.0001", openInterest: "1000" }, { markPx: "1", dayNtlVlm: "1" }, { markPx: "2", dayNtlVlm: "0" }]];
    const rows = parseUniverse(payload, "xyz");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ coin: "xyz:ANT", mark: 110, volume24hUsd: 5e7, oiUsd: 110_000 });
    expect(rows[0].change24hPct).toBeCloseTo(10, 10);
  });
});

describe("search terms and relevance", () => {
  it("never searches an ambiguous ticker on its own", () => {
    const q = assetQuery("xyz:ANT");
    expect(q.terms).toEqual(["$ANT", "Anthropic"]);
    expect(q.stocktwits).toBe("ANT");
    expect(mentions(post("a", "Anthropic lockup is Monday"), q)).toBe(true);
    expect(mentions(post("b", "loading $ANT puts"), q)).toBe(true);
    expect(mentions(post("c", "an ant colony and $ANTHEM"), q)).toBe(false);
  });

  it("maps crypto to StockTwits .X streams and keeps extra terms", () => {
    const q = assetQuery("BTC", ["sats"]);
    expect(q.stocktwits).toBe("BTC.X");
    expect(q.terms).toEqual(["BTC", "$BTC", "bitcoin", "sats"]);
    expect(mentions(post("a", "btc to 150k"), q)).toBe(true);
    expect(mentions(post("b", "WBTCX wrapper"), q)).toBe(false);
  });

  it("has no StockTwits stream for commodities", () => {
    expect(assetQuery("xyz:GOLD").stocktwits).toBeNull();
    expect(assetQuery("xyz:GOLD").terms).toContain("gold price");
  });
});

describe("source parsers", () => {
  it("reads Reddit search listings and nested comments", () => {
    const listing = { data: { children: [{ kind: "t3", data: { id: "p1", title: "ANT short thesis", selftext: "Lockup on the 15th", author: "u1", subreddit: "stocks", permalink: "/r/stocks/comments/p1/x/", created_utc: 1765584000, score: 42 } }] } };
    expect(parseRedditListing(listing)[0]).toMatchObject({ id: "rd:p1", venue: "r/stocks", title: "ANT short thesis", score: 42, createdAt: "2025-12-13T00:00:00.000Z" });
    const comments = [{}, { data: { children: [
      { kind: "t1", data: { id: "c1", body: "Index buying absorbs it", author: "u2", subreddit: "stocks", permalink: "/c1", created_utc: 1, score: 3,
        replies: { data: { children: [{ kind: "t1", data: { id: "c2", body: "No it won't", author: "u3", subreddit: "stocks", permalink: "/c2", created_utc: 1, score: 1 } }] } } } },
      { kind: "t1", data: { id: "c3", body: "[deleted]" } }, { kind: "more", data: {} },
    ] } }];
    expect(parseRedditComments(comments, "ANT short thesis").map((p) => p.id)).toEqual(["rc:c1", "rc:c2"]);
  });

  it("keeps StockTwits self-tags and never invents one", () => {
    const j = { messages: [{ id: 9, body: "fading the pop", created_at: "2026-12-12T10:00:00Z", user: { username: "trader" }, entities: { sentiment: { basic: "Bearish" } } }, { id: 10, body: "watching", user: { username: "t2" }, entities: { sentiment: null } }] };
    const ps = parseStocktwits(j, "ANT");
    expect(ps.map((p) => p.selfTag)).toEqual(["bearish", null]);
    expect(ps[0].url).toBe("https://stocktwits.com/trader/message/9");
  });

  it("reads Hacker News hits and strips HTML", () => {
    const ps = parseHn({ hits: [{ objectID: "77", comment_text: "<p>Compute commitments &amp; margins</p>", story_title: "Anthropic IPO", author: "pg", created_at: "2026-12-01T00:00:00Z" }] });
    expect(ps[0]).toMatchObject({ id: "hn:77", title: "Anthropic IPO", text: "Compute commitments & margins" });
  });

  it("reads X recent search with usernames", () => {
    const ps = parseX({ data: [{ id: "1", text: "$ANT to 150", author_id: "u", created_at: "2026-12-12T00:00:00Z", public_metrics: { like_count: 5, retweet_count: 2 } }], includes: { users: [{ id: "u", username: "bull" }] } });
    expect(ps[0]).toMatchObject({ author: "bull", score: 7, url: "https://x.com/bull/status/1" });
  });

  it("turns only cited web passages into posts", () => {
    const content = [
      { type: "text", text: "Uncited claim." },
      { type: "text", text: "One poster says…", citations: [{ type: "web_search_result_location", url: "https://www.reddit.com/r/x/1", title: "t", cited_text: "shorting into the unlock" }, { url: "javascript:x", cited_text: "bad" }] },
    ];
    const ps = parseWebCitations(content);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ source: "web", venue: "reddit.com", text: "shorting into the unlock" });
  });

  it("dedupes repeated ids and copy-pasted posts", () => {
    expect(dedupe([post("a", "same text here"), post("a", "x"), post("b", "same text here", "a")]).map((p) => p.id)).toEqual(["a"]);
  });
});

describe("extraction integrity", () => {
  const posts = [post("p1", "Index funds must buy $12B of ANT on Dec 21, squeeze incoming"), post("p2", "Lockup unlocks 303M shares, I'm short", "bear1"), post("p3", "Agree, short the unlock", "bear2")];
  const base = { pair: null, summary: "", arguments: [] as string[], catalysts: [], invalidation: null, horizon: "days" as const, novelty: "mainstream" as const };

  it("accepts verbatim quotes, ignoring case, spacing and curly quotes", () => {
    expect(quoteFound("index funds  must buy $12b", posts[0])).toBe(true);
    expect(quoteFound("I’m short", post("x", "Lockup unlocks, I'm short now"))).toBe(true);
    expect(quoteFound("funds will buy", posts[0])).toBe(false);
    expect(quoteFound("short", posts[1])).toBe(false); // too short to be evidence
  });

  it("drops fabricated evidence and theses left with none, and counts distinct authors", () => {
    const raw: RawThesis[] = [
      { ...base, title: "Lockup selling", direction: "short", evidence: [{ postId: "p2", quote: "unlocks 303M shares" }, { postId: "p3", quote: "short the unlock" }, { postId: "p9", quote: "ghost post quote" }] },
      { ...base, title: "Invented", direction: "long", evidence: [{ postId: "p1", quote: "a quote nobody wrote" }] },
    ];
    const { theses, dropped } = validateTheses(raw, posts);
    expect(theses).toHaveLength(1);
    expect(theses[0]).toMatchObject({ title: "Lockup selling", authors: 2 });
    expect(theses[0].evidence).toHaveLength(2);
    expect(dropped).toEqual({ theses: 1, quotes: 2 });
  });

  it("tiers crowding by share of distinct authors", () => {
    expect(crowdTier(1, 10)).toBe("fringe");
    expect(crowdTier(30, 100)).toBe("crowded");
    expect(crowdTier(10, 100)).toBe("popular");
    expect(crowdTier(4, 100)).toBe("minority");
    expect(crowdTier(2, 100)).toBe("fringe");
  });
});
