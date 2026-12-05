// Recognising evidence written by the tracked-conversions connector.
// Pure: safe to import from browser code (for labelling a claim's source).

export const TRACKED_SOURCE = "tracked-conversions";

export interface TrackedEvidence {
  /** Code of the tracked link the conversions came through. */
  link: string;
  clicks: number;
  conversions: number;
  /** SHA-256 of the brand's event ids, sorted and joined by newlines. */
  eventsSha256: string;
}

/** Returns null for evidence typed by hand (or anything else). Never throws. */
export function parseTrackedEvidence(text: string | null | undefined): TrackedEvidence | null {
  if (!text) return null;
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    if (body.source !== TRACKED_SOURCE || typeof body.link !== "string") return null;
    return {
      link: body.link,
      clicks: Number(body.clicks) || 0,
      conversions: Number(body.conversions) || 0,
      eventsSha256: typeof body.events_sha256 === "string" ? body.events_sha256 : "",
    };
  } catch {
    return null;
  }
}
