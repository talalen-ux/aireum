"use client";

import { useEffect, useMemo, useState } from "react";
import { useAtlas } from "@/lib/state/store";
import { POLL_MS, useTelegram } from "@/lib/telegram/store";
import type { TgCall } from "@/lib/telegram/core";
import { Badge, Card, cn, ProvTag, Unavailable } from "../ui";

const ago = (iso: string | null) => {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 60 ? `${Math.round(s)}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

function CallLine({ c }: { c: TgCall }) {
  const tone = c.direction === "long" ? "bull" : c.direction === "short" ? "bear" : "dim";
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <Badge tone={tone}>{c.direction.toUpperCase()} {c.market}</Badge>
      <Badge tone={c.kind === "trade_call" ? "warn" : "dim"}>{c.kind.replace("_", " ")}</Badge>
      {c.entry.length > 0 && <span className="tnum text-dim">entry {c.entry.join(" / ")}</span>}
      {c.targets.length > 0 && <span className="tnum text-bull">targets {c.targets.join(" / ")}</span>}
      {c.stop && <span className="tnum text-bear">stop {c.stop}</span>}
      {c.leverage && <span className="text-warn">{c.leverage}</span>}
      <span className="text-mute">· {c.summary}</span>
    </div>
  );
}

export function TelegramView() {
  const s = useTelegram();
  const setView = useAtlas((x) => x.setView);
  const [draft, setDraft] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [onlyCalls, setOnlyCalls] = useState(false);
  const [market, setMarket] = useState("");
  const [, tick] = useState(0);

  useEffect(() => { setDraft(s.channels.join("\n")); }, [s.channels]);
  useEffect(() => { s.markRead(); const id = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(id); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const callsByPost = useMemo(() => {
    const m = new Map<string, TgCall[]>();
    for (const c of s.calls) m.set(c.postId, [...(m.get(c.postId) ?? []), c]);
    return m;
  }, [s.calls]);
  const posts = s.posts.filter((p) => (!onlyCalls || callsByPost.has(p.id)) && (!market || p.markets.includes(market.toUpperCase())));
  const markets = useMemo(() => [...new Set(s.posts.flatMap((p) => p.markets))].sort(), [s.posts]);

  const save = () => {
    const { added, rejected } = s.setChannels(draft);
    setMsg(`${added.length} channel${added.length === 1 ? "" : "s"} saved${rejected.length ? `; not valid public channel names: ${rejected.join(", ")}` : ""}.`);
  };

  return (
    <div className="space-y-3">
      <Card title="Telegram channels" subtitle={`Public channels, read from Telegram's web preview every ${POLL_MS / 1000} s while ATLAS is open. No account or API key.`} right={<Badge tone="model">channel posts · unverified</Badge>}>
        <div className="grid gap-3 md:grid-cols-[320px_1fr]">
          <div className="space-y-1.5">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={6} placeholder={"One per line:\nchannelname\n@channelname\nhttps://t.me/channelname"} className="w-full rounded border border-line bg-bg px-2 py-1 text-[11px] text-fg font-mono" />
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <button type="button" onClick={save} className="rounded bg-bull/20 px-3 py-1 font-medium text-bull hover:bg-bull/30 cursor-pointer">Save channels</button>
              <button type="button" onClick={() => void s.poll()} className="rounded border border-line px-2 py-1 text-dim hover:text-fg disabled:opacity-50 cursor-pointer">Check now</button>
            </div>
            {msg && <p className="text-[10px] text-mute">{msg}</p>}
            <label className="flex items-center gap-1.5 text-[11px] text-dim"><input type="checkbox" checked={s.extract} onChange={(e) => s.setExtract(e.target.checked)} /> Extract trade calls with Claude</label>
            <label className="flex items-center gap-1.5 text-[11px] text-dim"><input type="checkbox" checked={s.notify} onChange={(e) => s.setNotify(e.target.checked)} /> Desktop notification for new trade calls</label>
          </div>
          <div className="space-y-1 text-[11px]">
            {!s.active.length && !s.channels.length ? <Unavailable reason="no channels yet: paste the list on the left, or set TELEGRAM_CHANNELS on the server" /> : (
              <>
                <div className="flex flex-wrap gap-1">
                  {s.statuses.map((st) => (
                    <a key={st.channel} href={`https://t.me/s/${st.channel}`} target="_blank" rel="noreferrer" title={st.note}>
                      <Badge tone={st.status === "ok" ? "info" : "warn"}>{st.channel}{st.status === "ok" ? ` · #${st.latest ?? "—"}` : " · unavailable"}</Badge>
                    </a>
                  ))}
                </div>
                {s.statuses.filter((st) => st.note).map((st) => <p key={st.channel} className="text-[10px] text-mute">{st.channel}: {st.note}</p>)}
                <p className="text-[10px] text-mute">
                  Last check: {s.lastPoll ? ago(new Date(s.lastPoll).toISOString()) : "not yet"}{s.error ? ` · error: ${s.error}` : ""}
                  {s.extraction && s.extraction.status !== "ok" ? ` · call extraction ${s.extraction.status}${s.extraction.note ? `: ${s.extraction.note}` : ""}` : ""}
                </p>
                <p className="text-[10px] text-mute">
                  A new post shows up here within about {POLL_MS / 1000} seconds. Browsers slow timers in background tabs, so keep ATLAS in a visible tab for the fastest updates.
                  Calls are checked against the post: the quote must be verbatim, the market must be named in the post, and price levels not written in the post are removed.
                </p>
              </>
            )}
          </div>
        </div>
      </Card>

      {s.posts.length > 0 && (
        <Card title={`Feed · ${posts.length} posts · ${s.calls.length} calls`} right={<><ProvTag p="observed" /><ProvTag p="inferred" /></>}
          subtitle={<span className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1"><input type="checkbox" checked={onlyCalls} onChange={(e) => setOnlyCalls(e.target.checked)} /> only posts with calls</label>
            <select value={market} onChange={(e) => setMarket(e.target.value)} className="rounded border border-line bg-bg px-1 text-fg"><option value="">all markets</option>{markets.map((m) => <option key={m}>{m}</option>)}</select>
          </span>}>
          <div className="max-h-[70vh] overflow-y-auto divide-y divide-line/40">
            {posts.map((p) => (
              <div key={p.id} className={cn("py-2 space-y-1", Date.now() - p.receivedAt < 60_000 && "bg-bull/5")}>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-mute">
                  <span className="font-medium text-dim">{p.channel}</span>
                  <span>{p.createdAt?.replace("T", " ").slice(0, 19)} UTC · {ago(p.createdAt)}</span>
                  {p.views && <span>· {p.views} views</span>}
                  {p.markets.map((m) => <button key={m} type="button" onClick={() => setMarket(m)} className="cursor-pointer"><Badge tone="info">{m}</Badge></button>)}
                  <a href={p.url} target="_blank" rel="noreferrer" className="text-info hover:underline">open</a>
                </div>
                {(callsByPost.get(p.id) ?? []).map((c, i) => <CallLine key={i} c={c} />)}
                <p className="whitespace-pre-wrap text-[11px] text-dim">{p.text || (p.hasMedia ? "[media without caption]" : "[no text]")}</p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10px] text-mute">
            Channel posts are claims by their authors. Signal channels can be paid promotions or coordinated. Nothing here is a measured edge. Use the <button type="button" onClick={() => setView("theses")} className="text-info hover:underline cursor-pointer">Thesis Finder</button> to see these channels alongside the forums.
          </p>
        </Card>
      )}
    </div>
  );
}
