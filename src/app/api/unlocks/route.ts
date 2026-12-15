import { parseIndex } from "@/lib/unlocks/core";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Scheduled cliff unlocks, 60 days back and 60 ahead, from DefiLlama's unlock index (the public datasets bucket,
 * about 23 MB, which is why this runs server-side and is cached for an hour). Only the fields the unlock rule needs.
 */
export async function GET() {
  try {
    const r = await fetch("https://defillama-datasets.llama.fi/emissionsIndex", { next: { revalidate: 3600 } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = (await r.json()) as { data?: unknown };
    const now = Date.now();
    const events = parseIndex(j.data, now, 60, 60);
    return Response.json({ status: "ok", source: "DefiLlama unlock index (defillama-datasets.llama.fi/emissionsIndex)", protocols: Array.isArray(j.data) ? j.data.length : 0, events, asOf: now });
  } catch (e) {
    return Response.json({ status: "unavailable", reason: (e as Error).message, asOf: Date.now() }, { status: 503 });
  }
}
