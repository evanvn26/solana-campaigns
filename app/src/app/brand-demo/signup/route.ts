import { randomUUID } from "node:crypto";

import { connectorStore, getPostbackSecret } from "@/lib/server/connectors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The fake brand's own backend. A real brand would run this on its own servers.
 *
 * When someone signs up, it creates the account (here: nothing is stored, and the email
 * address is discarded), then reports the conversion to Solana Campaigns server-to-server with
 * its postback secret and its own id for the signup. The visitor's browser never sees the
 * secret and cannot report a conversion itself.
 */
export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    // An empty or invalid body is treated as a signup with no referral.
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ ok: false, error: { message: "Enter a valid email address." } }, { status: 400 });
  }

  const ref = typeof body.ref === "string" && body.ref ? body.ref : null;
  // The brand's own identifier for this signup. Reporting the same id twice is harmless.
  const eventId = randomUUID();
  if (!ref) {
    return Response.json({ ok: true, eventId, tracked: false });
  }

  // In this demo the brand's secret lives in the same data file; a real brand is issued it once.
  const secret = getPostbackSecret(connectorStore());
  try {
    const postback = await fetch(new URL("/api/conversions", request.url), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
      body: JSON.stringify({ ref, eventId }),
    });
    return Response.json({ ok: true, eventId, tracked: postback.ok, postbackStatus: postback.status });
  } catch {
    // The signup itself succeeded; a real brand would queue the postback and retry it with the same eventId.
    return Response.json({ ok: true, eventId, tracked: false, postbackStatus: 0 });
  }
}
