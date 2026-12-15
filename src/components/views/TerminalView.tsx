"use client";
import { useEffect, useMemo, useRef } from "react";
import { ExternalLink } from "lucide-react";
import { useAtlas } from "@/lib/state/store";
import { ConclusionBanner } from "@/components/ConclusionBanner";

/**
 * The Arclane trading terminal from the quant repo, embedded as-is from /public/terminal/. Its
 * Hyperliquid signing library is unchanged (verified byte-for-byte against the official SDK there).
 * ATLAS passes the market and an optional prefilled order through the URL, and switches the market
 * with a postMessage once the page is loaded.
 */
export function TerminalView() {
  const focusCoin = useAtlas((s) => s.focusCoin);
  const params = useAtlas((s) => s.terminalParams);
  const frame = useRef<HTMLIFrameElement>(null);

  // the URL is only rebuilt for a prefilled order (it reloads the page); a plain coin change is posted
  const src = useMemo(() => {
    const q = new URLSearchParams();
    q.set("coin", params?.coin ?? focusCoin ?? "BTC");
    if (params?.dir) q.set("dir", params.dir);
    if (params?.lev) q.set("lev", String(params.lev));
    if (params?.margin) q.set("margin", String(Math.round(params.margin)));
    if (params?.limitPx) q.set("px", String(params.limitPx));
    q.set("ladder", "1"); // open the price ladder: click a price to stage a limit order there
    return `/terminal/index.html?${q.toString()}`;
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (focusCoin) frame.current?.contentWindow?.postMessage({ type: "atlas:coin", coin: focusCoin }, window.location.origin);
  }, [focusCoin]);

  return (
    <div className="flex h-[calc(100vh-7rem)] min-h-[600px] flex-col gap-2">
      <ConclusionBanner coin={(params?.coin ?? focusCoin ?? "BTC").replace(/^.*:/, "")} />
      <div className="flex items-center justify-between text-[11px] text-dim">
        <span>
          Arclane terminal · orders sign in your wallet and go to Hyperliquid directly; ATLAS never holds keys. Ladder tab: click a price to stage a limit order there.
          {params?.dir ? <span className="ml-2 text-fg">Prefilled: {params.dir} {params.coin}{params.limitPx ? ` · limit ${params.limitPx}` : ""}{params.lev ? ` · ${params.lev}x` : ""}{params.margin ? ` · $${Math.round(params.margin)} margin` : ""}</span> : null}
        </span>
        <a href={src} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-info hover:underline">
          open in its own tab <ExternalLink size={12} />
        </a>
      </div>
      <iframe ref={frame} src={src} title="Trading terminal" className="w-full flex-1 rounded border border-line bg-bg" allow="clipboard-write" />
    </div>
  );
}
