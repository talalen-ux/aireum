export type SourceId = "reddit" | "stocktwits" | "hackernews" | "x" | "telegram" | "web";

/** One forum post or comment, exactly as the source returned it (text may be trimmed, never rewritten). */
export interface Post {
  /** Stable id within a response, e.g. "rd:abc123". */
  id: string;
  source: SourceId;
  url: string;
  author: string | null;
  /** Subreddit, StockTwits stream, site name… */
  venue: string;
  title: string | null;
  text: string;
  createdAt: string | null;
  score: number | null;
  /** Sentiment the author tagged themselves (StockTwits). Never inferred. */
  selfTag: "bullish" | "bearish" | null;
  trimmed: boolean;
}

export interface SourceStatus {
  source: SourceId;
  status: "ok" | "unavailable" | "skipped";
  count: number;
  note?: string;
}

export type Direction = "long" | "short" | "neutral" | "relative";
export type Novelty = "mainstream" | "contrarian" | "far-fetched";
export type Crowd = "crowded" | "popular" | "minority" | "fringe";

export interface Evidence { postId: string; quote: string }

export interface Thesis {
  title: string;
  direction: Direction;
  /** For "relative" theses: the other leg, e.g. "long ANT vs short NVDA". */
  pair: string | null;
  summary: string;
  arguments: string[];
  catalysts: { event: string; date: string | null }[];
  invalidation: string | null;
  horizon: "intraday" | "days" | "weeks" | "months" | "years" | "unstated";
  novelty: Novelty;
  evidence: Evidence[];
  /** Computed server-side from the cited posts, not by the model. */
  authors: number;
  crowd: Crowd;
}

export interface ThesisReport {
  coin: string;
  name: string;
  terms: string[];
  fetchedAt: string;
  sources: SourceStatus[];
  posts: Post[];
  theses: Thesis[];
  extraction: { status: "ok" | "unavailable" | "failed"; note?: string; model?: string; dropped?: { theses: number; quotes: number } };
}
