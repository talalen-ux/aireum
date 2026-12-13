import { newerThan, type TgPost } from "@/lib/telegram/core";
import { channelList, extractCalls, fetchChannel, listedSymbols, symbolsIn } from "@/lib/telegram/server";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * GET /api/telegram?channels=a,b&seen=a:120,b:45&extract=1
 * Latest posts from public Telegram channels (plus any in TELEGRAM_CHANNELS), only those newer than
 * `seen`, with the Hyperliquid markets each names and, with extract=1, the calls Claude finds.
 * On a first load (no `seen` for a channel) only its 5 newest posts are sent for extraction.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const channels = channelList(u.searchParams.get("channels"));
  if (!channels.length) return Response.json({ channels: [], posts: [], calls: [], statuses: [], extraction: { status: "unavailable", note: "no channels configured" } });
  const seen: Record<string, number> = {};
  for (const pair of (u.searchParams.get("seen") ?? "").split(",")) {
    const [c, n] = pair.split(":");
    if (c && Number.isFinite(Number(n))) seen[c] = Number(n);
  }
  const set = await listedSymbols();
  const statuses: { channel: string; status: "ok" | "unavailable"; latest: number | null; note?: string }[] = [];
  const fresh: TgPost[] = [];
  const toExtract: TgPost[] = [];
  await Promise.all(channels.map(async (channel) => {
    try {
      const posts = await fetchChannel(channel);
      const newer = newerThan(posts, seen);
      fresh.push(...newer);
      toExtract.push(...(seen[channel] === undefined ? newer.slice(-5) : newer));
      statuses.push({ channel, status: "ok", latest: posts.at(-1)?.num ?? null });
    } catch (e) {
      statuses.push({ channel, status: "unavailable", latest: null, note: (e as Error).message });
    }
  }));
  const posts = fresh.map((p) => ({ ...p, markets: symbolsIn(p.text, set) })).sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  const extraction = u.searchParams.get("extract") === "1" ? await extractCalls(toExtract, set) : { calls: [], status: "unavailable" as const, note: "extraction not requested", dropped: 0 };
  return Response.json({
    channels, statuses: statuses.sort((a, b) => a.channel.localeCompare(b.channel)), posts, calls: extraction.calls,
    extraction: { status: extraction.status, note: extraction.note, dropped: extraction.dropped }, fetchedAt: new Date().toISOString(),
  });
}
