"use client";

import { useEffect, useState } from "react";
import type { Markets } from "./core";

export interface XassetPayload { asOf?: string; markets?: Markets; missing?: { id: string; reason: string }[]; error?: string }

let cache: Promise<XassetPayload> | null = null;

/** Loads /api/xasset once per page and shares it across views. */
export function useXasset(): XassetPayload | null {
  const [data, setData] = useState<XassetPayload | null>(null);
  useEffect(() => {
    cache ??= fetch("/api/xasset")
      .then(async (r) => (r.ok ? ((await r.json()) as XassetPayload) : { error: `HTTP ${r.status}` }))
      .catch((e) => ({ error: (e as Error).message }));
    let live = true;
    cache.then((d) => { if (d.error) cache = null; if (live) setData(d); });
    return () => { live = false; };
  }, []);
  return data;
}
