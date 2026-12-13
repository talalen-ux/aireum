import { describe, expect, it } from "vitest";
import { ALIASES, AMBIGUOUS } from "../theses/core";
import { detectSymbols, htmlToText, newerThan, normalizeChannel, parseChannelPage, validateCalls, type TgCall } from "./core";

// Shape of https://t.me/s/<channel> as Telegram serves it (trimmed to the parts the parser reads).
const msg = (channel: string, n: number, html: string, time: string, extra = "") => `
<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="${channel}/${n}" data-view="x">
${extra}<div class="tgme_widget_message_text js-message_text" dir="auto">${html}</div>
<div class="tgme_widget_message_footer compact js-message_footer"><div class="tgme_widget_message_info short js-message_info">
<span class="tgme_widget_message_views">12.4K</span><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/${channel}/${n}"><time datetime="${time}" class="time">10:00</time></a></span>
</div></div></div></div>`;
const page = (channel: string, body: string) => `<html><div class="tgme_channel_info">x</div>${body}</html>`;

describe("channel names", () => {
  it("accepts the usual forms and rejects anything else", () => {
    expect(normalizeChannel("@WatcherGuru")).toBe("WatcherGuru");
    expect(normalizeChannel("https://t.me/s/TreeNewsFeed")).toBe("TreeNewsFeed");
    expect(normalizeChannel("t.me/bwenews/")).toBe("bwenews");
    expect(normalizeChannel("abc")).toBeNull();
    expect(normalizeChannel("https://evil.com/x")).toBeNull();
    expect(normalizeChannel("../etc/passwd")).toBeNull();
  });
});

describe("preview page parser", () => {
  it("reads id, text, time, views and media, oldest first", () => {
    const html = page("WatcherGuru", msg("WatcherGuru", 902, "JUST IN: <b>$BTC</b> breaks $100,000<br/>Source: x &amp; y", "2026-12-13T14:40:05+00:00") +
      msg("WatcherGuru", 901, "", "2026-12-13T14:30:00+00:00", '<a class="tgme_widget_message_photo_wrap"></a>') + msg("Other", 5, "not ours", "2026-12-13T14:00:00+00:00"));
    const posts = parseChannelPage(html, "WatcherGuru");
    expect(posts.map((p) => p.num)).toEqual([901, 902]);
    expect(posts[1]).toMatchObject({ id: "WatcherGuru/902", url: "https://t.me/WatcherGuru/902", text: "JUST IN: $BTC breaks $100,000\nSource: x & y", createdAt: "2026-12-13T14:40:05.000Z", views: "12.4K", hasMedia: false });
    expect(posts[0].hasMedia).toBe(true);
    expect(newerThan(posts, { WatcherGuru: 901 }).map((p) => p.num)).toEqual([902]);
  });

  it("decodes numeric entities and emoji", () => {
    expect(htmlToText("&#x1F6A8; gold &#62; $2,700<br>")).toBe("🚨 gold > $2,700");
  });
});

describe("market detection", () => {
  const listed = new Set(["BTC", "ETH", "ANT", "GOLD", "HYPE", "NVDA", "OIL"]);
  it("finds cashtags, listed tickers, pair suffixes and aliases, but not ambiguous bare words", () => {
    expect(detectSymbols("Longing $ANT and BTCUSDT here", listed, ALIASES, AMBIGUOUS).sort()).toEqual(["ANT", "BTC"]);
    expect(detectSymbols("Anthropic beats estimates; Nvidia slides", listed, ALIASES, AMBIGUOUS).sort()).toEqual(["ANT", "NVDA"]);
    expect(detectSymbols("GOLD and OIL rally", listed, ALIASES, AMBIGUOUS)).toEqual([]);
    expect(detectSymbols("crude oil spikes", listed, ALIASES, AMBIGUOUS)).toEqual(["OIL"]);
    expect(detectSymbols("$XYZ unknown, BTCs", listed, ALIASES, AMBIGUOUS)).toEqual([]);
  });
});

describe("call validation", () => {
  const posts = [{ id: "c/1", channel: "c", num: 1, url: "", text: "LONG $BTC entry 98,500 - 99,000, TP 105000 / 110000, SL 95k, 10x", createdAt: null, views: null, hasMedia: false }];
  const syms = new Map([["c/1", ["BTC"]]]);
  const call = (o: Partial<TgCall>): TgCall => ({ postId: "c/1", kind: "trade_call", market: "BTC", direction: "long", entry: ["98,500", "99,000"], targets: ["105000", "110000"], stop: "95k", leverage: "10x", summary: "s", quote: "LONG $BTC entry 98,500", ...o });

  it("keeps a call whose quote, market and levels are all in the post", () => {
    const { calls, dropped } = validateCalls([call({})], posts, syms);
    expect(dropped).toBe(0);
    expect(calls[0]).toMatchObject({ entry: ["98,500", "99,000"], targets: ["105000", "110000"], stop: "95k", leverage: "10x" });
  });

  it("removes levels the post never states and drops calls on unnamed markets or invented quotes", () => {
    const { calls, dropped } = validateCalls([call({ targets: ["105000", "120000"], stop: "90000" }), call({ market: "ETH" }), call({ quote: "strong buy signal" })], posts, syms);
    expect(dropped).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].targets).toEqual(["105000"]);
    expect(calls[0].stop).toBeNull();
  });
});
