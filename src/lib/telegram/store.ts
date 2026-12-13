"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { normalizeChannel, type TgCall, type TgPost } from "./core";

export type FeedPost = TgPost & { markets: string[]; receivedAt: number };
interface Status { channel: string; status: "ok" | "unavailable"; latest: number | null; note?: string }

interface TgState {
  channels: string[];
  extract: boolean;
  notify: boolean;
  posts: FeedPost[];
  calls: TgCall[];
  seen: Record<string, number>;
  statuses: Status[];
  /** Channels actually polled: this browser's list plus the server's TELEGRAM_CHANNELS. */
  active: string[];
  extraction: { status: string; note?: string; dropped?: number } | null;
  lastPoll: number | null;
  error: string | null;
  unread: number;
  setChannels(text: string): { added: string[]; rejected: string[] };
  setExtract(v: boolean): void;
  setNotify(v: boolean): void;
  markRead(): void;
  poll(): Promise<void>;
}

const KEY = "atlas:telegram";
const load = (): Pick<TgState, "channels" | "extract" | "notify"> => {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { channels: Array.isArray(j.channels) ? j.channels.filter((c: string) => normalizeChannel(c)) : [], extract: j.extract !== false, notify: !!j.notify };
  } catch { return { channels: [], extract: true, notify: false }; }
};
const save = (s: Pick<TgState, "channels" | "extract" | "notify">) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ } };

let inflight = false;

export const useTelegram = create<TgState>((set, get) => ({
  channels: [], extract: true, notify: false,
  posts: [], calls: [], seen: {}, statuses: [], active: [], extraction: null, lastPoll: null, error: null, unread: 0,
  setChannels(text) {
    const parts = text.split(/[\s,]+/).filter(Boolean);
    const added: string[] = [], rejected: string[] = [];
    for (const p of parts) { const c = normalizeChannel(p); if (c) added.push(c); else rejected.push(p); }
    const channels = [...new Set(added)].slice(0, 40);
    set({ channels });
    save({ channels, extract: get().extract, notify: get().notify });
    return { added: channels, rejected };
  },
  setExtract(extract) { set({ extract }); save({ channels: get().channels, extract, notify: get().notify }); },
  setNotify(notify) {
    if (notify && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
    set({ notify }); save({ channels: get().channels, extract: get().extract, notify });
  },
  markRead() { set({ unread: 0 }); },
  async poll() {
    const s = get();
    if (inflight) return;
    inflight = true;
    try {
      const qs = new URLSearchParams({ channels: s.channels.join(","), seen: Object.entries(s.seen).map(([c, n]) => `${c}:${n}`).join(","), extract: s.extract ? "1" : "0" });
      const r = await fetch(`/api/telegram?${qs}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      const now = Date.now();
      const firstLoad = s.lastPoll === null;
      const incoming = ((j.posts ?? []) as Omit<FeedPost, "receivedAt">[]).filter((p) => !s.posts.some((q) => q.id === p.id)).map((p) => ({ ...p, receivedAt: now }));
      const newCalls = ((j.calls ?? []) as TgCall[]).filter((c) => !s.calls.some((q) => q.postId === c.postId && q.market === c.market && q.direction === c.direction));
      const seen = { ...s.seen };
      for (const st of (j.statuses ?? []) as Status[]) if (st.latest !== null) seen[st.channel] = Math.max(seen[st.channel] ?? 0, st.latest);
      set({
        posts: [...incoming, ...s.posts].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")).slice(0, 500),
        calls: [...newCalls, ...s.calls].slice(0, 1000),
        seen, statuses: j.statuses ?? [], active: j.channels ?? [], extraction: j.extraction ?? null, lastPoll: now, error: null,
        unread: firstLoad ? s.unread : s.unread + incoming.length,
      });
      if (!firstLoad && s.notify && typeof Notification !== "undefined" && Notification.permission === "granted") {
        for (const c of newCalls.filter((c) => c.kind === "trade_call").slice(0, 3)) {
          new Notification(`${c.direction.toUpperCase()} ${c.market} · ${c.postId.split("/")[0]}`, { body: c.summary, tag: c.postId });
        }
      }
    } catch (e) {
      set({ error: (e as Error).message, lastPoll: Date.now() });
    } finally {
      inflight = false;
    }
  },
}));

export const POLL_MS = 15_000;

/** Mount once at the app root: loads saved channels and polls every 15 s (browser list plus server TELEGRAM_CHANNELS). */
export function useTelegramPoller() {
  const channels = useTelegram((s) => s.channels);
  useEffect(() => { useTelegram.setState(load()); }, []);
  useEffect(() => {
    // Polls even with no channels saved in this browser: the server may have TELEGRAM_CHANNELS set.
    const poll = () => void useTelegram.getState().poll();
    poll();
    const id = setInterval(poll, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") poll(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVisible); };
  }, [channels]);
}
