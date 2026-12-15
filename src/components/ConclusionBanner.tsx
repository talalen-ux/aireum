"use client";
import { useEffect, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { Badge, cn } from "@/components/ui";
import { asText, type Conclusion, type ConclusionInput } from "@/lib/conclusion/core";

interface Resp {
  status: "ok" | "unavailable";
  reason?: string;
  asOf?: number;
  input?: ConclusionInput;
  conclusion?: Conclusion;
  venues?: { name: string; oiUsd: number }[];
  historyVenues?: string[];
  method?: string;
}

const LEV_TONE: Record<Conclusion["leverage"], "bull" | "bear" | "warn" | "dim" | "info"> = {
  flushed: "info",
  building: "warn",
  unwinding: "info",
  "shorts crowding": "warn",
  "longs crowding": "warn",
  neutral: "dim",
};

/**
 * One-glance conclusion over the terminal: who controls the daily trend and what leverage is doing.
 * Refreshes every five minutes. Descriptive, not a forecast: no edge has been measured for it.
 */
export function ConclusionBanner({ coin }: { coin: string }) {
  const [data, setData] = useState<Resp | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setBusy(true);
    fetch(`/api/conclusion?coin=${encodeURIComponent(coin)}`)
      .then((r) => r.json() as Promise<Resp>)
      .then((j) => live && setData(j))
      .catch((e) => live && setData({ status: "unavailable", reason: (e as Error).message }))
      .finally(() => live && setBusy(false));
    const id = setInterval(() => setTick((t) => t + 1), 300_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [coin, tick]);

  if (!data) return <div className="rounded border border-line bg-card px-3 py-2 text-[11px] text-dim">Reading the {coin} daily trend and leverage…</div>;
  if (data.status !== "ok" || !data.conclusion || !data.input)
    return <div className="rounded border border-line bg-card px-3 py-2 text-[11px] text-dim">No conclusion for {coin}: {data.reason ?? "unavailable"}.</div>;

  const c = data.conclusion, i = data.input;
  const down = i.trend.dir === "down";
  const copy = async () => {
    await navigator.clipboard.writeText(asText(c));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const oiSrc = `${(data.venues ?? []).map((v) => v.name).join(" + ")}${data.historyVenues?.length ? `; changes from ${data.historyVenues.join(" + ")}` : ""}`;

  return (
    <div className={cn("rounded border bg-card px-3 py-2", down ? "border-bear/40" : "border-bull/40")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("text-sm font-semibold", down ? "text-bear" : "text-bull")}>{c.headline}</span>
        <Badge tone={LEV_TONE[c.leverage]}>{c.leverage}</Badge>
        <div className="ml-auto flex items-center gap-3 text-[11px] text-dim">
          <span className="tnum">{data.asOf ? new Date(data.asOf).toUTCString().slice(17, 22) + " UTC" : ""}</span>
          <button onClick={() => setTick((t) => t + 1)} className="inline-flex items-center gap-1 hover:text-fg" title="Refresh">
            <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
          </button>
          <button onClick={copy} className="inline-flex items-center gap-1 hover:text-fg" title="Copy as text">
            {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "copied" : "copy"}
          </button>
        </div>
      </div>
      <div className="mt-0.5 text-[12px] text-fg/90">{c.sentence}</div>
      <div className="mt-1.5 grid gap-x-6 gap-y-1 text-[11px] sm:grid-cols-3">
        {c.bullets.map((b) => (
          <div key={b.label}>
            <span className="text-dim">{b.label}: </span>
            <span className="tnum font-medium text-fg">{b.value}</span>
            {b.note ? <div className="text-dim">{b.note}</div> : null}
          </div>
        ))}
      </div>
      <div className="mt-1 text-[10px] text-dim" title={data.method}>
        Trend = Supertrend(10, 3) on daily closes · funding = Hyperliquid, judged against its 11% APR default · OI = {oiSrc} · a description, not a forecast
      </div>
    </div>
  );
}
