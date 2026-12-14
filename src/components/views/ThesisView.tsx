"use client";

import { useEffect, useMemo, useState } from "react";
import { loadUniverse, type HlMarket } from "@/lib/hyperliquid/universe";
import { useTelegram } from "@/lib/telegram/store";
import { useAtlas } from "@/lib/state/store";
import { SOURCE_LABEL } from "@/lib/theses/core";
import type { Crowd, Direction, Novelty, Post, Thesis, ThesisReport } from "@/lib/theses/types";
import { Badge, Card, cn, fmt, ProvTag, Unavailable } from "../ui";

let universeCache: Promise<HlMarket[]> | null = null;

const CROWD_TONE: Record<Crowd, "bear" | "warn" | "info" | "dim"> = { crowded: "bear", popular: "warn", minority: "info", fringe: "dim" };
const NOVELTY_TONE: Record<Novelty, "dim" | "model" | "warn"> = { mainstream: "dim", contrarian: "model", "far-fetched": "warn" };
const COLUMNS: { id: Direction[]; label: string; tone: string }[] = [
  { id: ["long"], label: "Long", tone: "text-bull" },
  { id: ["short"], label: "Short", tone: "text-bear" },
  { id: ["neutral", "relative"], label: "Neutral & relative", tone: "text-info" },
];

function ThesisCard({ t, posts }: { t: Thesis; posts: Map<string, Post> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-line/70 bg-bg/40 p-2.5 space-y-1.5">
      <div className="flex items-start justify-between gap-2">
        <h4 className="text-[12px] font-semibold leading-snug">{t.title}</h4>
        <div className="flex shrink-0 gap-1">
          <Badge tone={CROWD_TONE[t.crowd]}>{t.crowd} · {t.authors}</Badge>
          <Badge tone={NOVELTY_TONE[t.novelty]}>{t.novelty}</Badge>
        </div>
      </div>
      {t.pair && <p className="text-[11px] text-info">{t.pair}</p>}
      <p className="text-[11px] text-dim leading-relaxed">{t.summary}</p>
      {t.catalysts.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {t.catalysts.map((c, i) => <Badge key={i} tone="info">{c.date ? `${c.date} · ` : ""}{c.event}</Badge>)}
        </div>
      )}
      <p className="text-[10px] text-mute">
        Horizon: {t.horizon} · Proves it wrong: {t.invalidation ?? <span className="italic">nobody says</span>}
      </p>
      <button type="button" onClick={() => setOpen(!open)} className="text-[10px] text-info hover:underline cursor-pointer">
        {open ? "Hide" : "Show"} {t.evidence.length} source{t.evidence.length > 1 ? "s" : ""}{t.arguments.length ? ` and ${t.arguments.length} argument${t.arguments.length > 1 ? "s" : ""}` : ""}
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-line/40 pt-1.5">
          {t.arguments.length > 0 && <ul className="list-disc pl-4 text-[11px] text-dim">{t.arguments.map((a, i) => <li key={i}>{a}</li>)}</ul>}
          {t.evidence.map((e) => {
            const p = posts.get(e.postId);
            return (
              <blockquote key={e.postId} className="border-l-2 border-line pl-2 text-[11px]">
                <span className="text-fg">“{e.quote}”</span>
                {p && <div className="text-[10px] text-mute">{SOURCE_LABEL[p.source]} · {p.venue}{p.author ? ` · @${p.author}` : ""}{p.createdAt ? ` · ${p.createdAt.slice(0, 10)}` : ""} · <a href={p.url} target="_blank" rel="noreferrer" className="text-info hover:underline">open</a></div>}
              </blockquote>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ThesisView() {
  const [universe, setUniverse] = useState<HlMarket[] | null>(null);
  const [uniErr, setUniErr] = useState<string | null>(null);
  const focusCoin = useAtlas((s) => s.focusCoin);
  const [coin, setCoin] = useState(() => useAtlas.getState().focusCoin ?? "BTC");
  useEffect(() => { if (focusCoin) setCoin(focusCoin); }, [focusCoin]);
  const [terms, setTerms] = useState("");
  const [web, setWeb] = useState(false);
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<ThesisReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [novelty, setNovelty] = useState<Novelty | "all">("all");
  const [tab, setTab] = useState<"theses" | "posts">("theses");
  const tgChannels = useTelegram((s) => s.channels);

  useEffect(() => {
    universeCache ??= loadUniverse();
    universeCache.then(setUniverse).catch((e) => { universeCache = null; setUniErr((e as Error).message); });
  }, []);

  const hunt = async (fresh = false) => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ coin: coin.trim(), terms, web: web ? "1" : "0", tg: tgChannels.join(","), ...(fresh ? { fresh: "1" } : {}) });
      const r = await fetch(`/api/theses?${qs}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setReport(j as ThesisReport); setTab((j as ThesisReport).theses.length ? "theses" : "posts");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const postMap = useMemo(() => new Map((report?.posts ?? []).map((p) => [p.id, p])), [report]);
  const shown = (report?.theses ?? []).filter((t) => novelty === "all" || t.novelty === novelty);
  const tags = (report?.posts ?? []).reduce((a, p) => (p.selfTag ? { ...a, [p.selfTag]: a[p.selfTag] + 1 } : a), { bullish: 0, bearish: 0 });
  const market = universe?.find((m) => m.coin === coin);

  return (
    <div className="space-y-3">
      <Card title="Thesis Finder" subtitle="What traders on forums argue about one Hyperliquid market, from the crowded view to the fringe" right={<Badge tone="model">forum opinion · unverified</Badge>}>
        <div className="flex flex-wrap items-end gap-2 text-[11px]">
          <label className="flex flex-col gap-0.5 text-dim">
            Market
            <input list="hl-markets" value={coin} onChange={(e) => setCoin(e.target.value)} placeholder="BTC, xyz:ANT, xyz:GOLD…" className="w-48 rounded border border-line bg-bg px-1.5 py-1 text-fg" />
            <datalist id="hl-markets">
              {(universe ?? []).map((m) => <option key={m.coin} value={m.coin}>{`${m.name} · ${m.group} · ${fmt.usd(m.volume24hUsd)} 24h`}</option>)}
            </datalist>
          </label>
          <label className="flex flex-col gap-0.5 text-dim">
            Extra search terms (comma-separated)
            <input value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="e.g. Claude, Dario Amodei" className="w-64 rounded border border-line bg-bg px-1.5 py-1 text-fg" />
          </label>
          <label className="flex items-center gap-1.5 text-dim pb-1" title="Claude searches forum sites and quotes what it finds. Costs per search and adds about a minute.">
            <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />
            Also search the web with Claude
          </label>
          <button type="button" disabled={loading || !coin.trim()} onClick={() => hunt(false)} className="rounded bg-bull/20 px-3 py-1 font-medium text-bull hover:bg-bull/30 disabled:opacity-50 cursor-pointer">{loading ? "Hunting…" : "Hunt theses"}</button>
          {report && !loading && <button type="button" onClick={() => hunt(true)} className="rounded border border-line px-2 py-1 text-dim hover:text-fg cursor-pointer">Refresh</button>}
        </div>
        <p className="mt-1.5 text-[10px] text-mute">
          {market ? `${market.name} · ${market.group} · mark ${fmt.px(market.mark)} · 24h volume ${fmt.usd(market.volume24hUsd)}. ` : ""}
          {universe ? `${universe.length} Hyperliquid markets listed.` : uniErr ? `Market list unavailable (${uniErr}); type a coin name.` : "Loading Hyperliquid markets…"}
          {" "}Sources: Reddit, StockTwits, Hacker News, your Telegram channels, X (with a key), and optionally the web. A run takes 10–90 seconds.
        </p>
      </Card>

      {error && <Card><Unavailable reason={error} /></Card>}

      {report && (
        <>
          <Card bodyClass="py-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {report.sources.map((s) => (
                <Badge key={s.source} tone={s.status === "ok" ? (s.count ? "info" : "dim") : s.status === "skipped" ? "dim" : "warn"}>
                  <span title={s.note}>{SOURCE_LABEL[s.source]}: {s.status === "ok" ? s.count : s.status}</span>
                </Badge>
              ))}
              {tags.bullish + tags.bearish > 0 && <Badge tone="dim">StockTwits self-tags: {tags.bullish} bullish · {tags.bearish} bearish</Badge>}
              <span className="text-mute">Searched: {report.terms.join(", ")} · {new Date(report.fetchedAt).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
            </div>
            {report.sources.filter((s) => s.note && s.status !== "ok").map((s) => <p key={s.source} className="text-[10px] text-mute">{SOURCE_LABEL[s.source]}: {s.note}</p>)}
            {report.extraction.status !== "ok" && <div className="mt-1.5"><Unavailable reason={`thesis extraction: ${report.extraction.note ?? report.extraction.status}`} /></div>}
            {report.extraction.status === "ok" && (
              <p className="mt-1 text-[10px] text-mute">
                Extracted by {report.extraction.model}. Every quote below was checked word for word against its post
                {report.extraction.dropped && (report.extraction.dropped.quotes || report.extraction.dropped.theses) ? `; ${report.extraction.dropped.quotes} unverifiable quotes and ${report.extraction.dropped.theses} unsupported theses were discarded` : ""}.
                {report.extraction.note ? ` ${report.extraction.note}.` : ""}
              </p>
            )}
          </Card>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {(["theses", "posts"] as const).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} className={cn("rounded px-2 py-0.5 cursor-pointer", tab === t ? "bg-elev text-fg" : "text-mute hover:text-dim")}>
                {t === "theses" ? `Theses (${report.theses.length})` : `Raw posts (${report.posts.length})`}
              </button>
            ))}
            {tab === "theses" && (
              <span className="ml-2 flex gap-1">
                {(["all", "mainstream", "contrarian", "far-fetched"] as const).map((n) => (
                  <button key={n} type="button" onClick={() => setNovelty(n)} className={cn("rounded border px-2 py-0.5 cursor-pointer", novelty === n ? "border-info text-info" : "border-line text-mute")}>{n}</button>
                ))}
              </span>
            )}
          </div>

          {tab === "theses" ? (
            <div className="grid gap-3 lg:grid-cols-3">
              {COLUMNS.map((col) => {
                const list = shown.filter((t) => col.id.includes(t.direction));
                return (
                  <Card key={col.label} title={<span className={col.tone}>{col.label} · {list.length}</span>} right={<ProvTag p="inferred" />} bodyClass="space-y-2">
                    {list.length ? list.map((t, i) => <ThesisCard key={i} t={t} posts={postMap} />) : <p className="text-[11px] text-mute">No {col.label.toLowerCase()} thesis in this sample.</p>}
                  </Card>
                );
              })}
            </div>
          ) : (
            <Card title="Raw posts" subtitle="Exactly as collected, newest first" right={<ProvTag p="observed" />}>
              <div className="max-h-[70vh] overflow-y-auto divide-y divide-line/40">
                {report.posts.map((p) => (
                  <div key={p.id} className="py-1.5 text-[11px]">
                    <div className="text-[10px] text-mute">
                      {SOURCE_LABEL[p.source]} · {p.venue}{p.author ? ` · @${p.author}` : ""}{p.createdAt ? ` · ${p.createdAt.slice(0, 10)}` : ""}{p.score !== null ? ` · score ${p.score}` : ""}
                      {p.selfTag && <Badge tone={p.selfTag === "bullish" ? "bull" : "bear"} className="ml-1">{p.selfTag}</Badge>}
                      {" · "}<a href={p.url} target="_blank" rel="noreferrer" className="text-info hover:underline">open</a>
                    </div>
                    {p.title && <div className="font-medium">{p.title}</div>}
                    <p className="whitespace-pre-wrap text-dim">{p.text}{p.trimmed ? " …" : ""}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}
          <p className="text-[10px] text-mute">
            Crowd tier counts distinct authors behind a thesis in this sample (crowded ≥ 20%, popular ≥ 8%, minority ≥ 3%, otherwise fringe). Novelty is the model&apos;s read of how unusual the argument is.
            Forum posts are unverified opinions and can be coordinated; nothing here is a signal with a measured edge.
          </p>
        </>
      )}
    </div>
  );
}
