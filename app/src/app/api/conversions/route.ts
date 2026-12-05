import {
  ConnectorError,
  chain,
  connectorStore,
  conversionRecord,
  fileClaimFromConversions,
  isPostbackAuthorized,
  recordConversion,
} from "@/lib/server/connectors";
import { failure, readJson } from "@/lib/server/connectors/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Conversion postback — the one URL a brand integrates.
 *
 *   POST /api/conversions
 *   Authorization: Bearer <postback secret>
 *   { "ref": "<code from the tracked link>", "eventId": "<the brand's own id for this signup or order>" }
 *
 * Server-to-server only: the secret proves the report comes from the brand, not from the
 * creator who is paid per conversion. Idempotent by eventId, so a retried postback never
 * counts twice. A claim is then filed automatically in the background; add `?wait=1` to
 * wait for it and get the outcome in the response.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const store = connectorStore();
    const presented = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
    if (!isPostbackAuthorized(store, presented)) {
      throw new ConnectorError("Missing or wrong postback secret (send it as 'Authorization: Bearer <secret>').", 401);
    }

    const body = await readJson(request);
    const result = recordConversion(store, body.ref, body.eventId);
    const code = body.ref as string;

    if (result.duplicate) {
      return Response.json({ ok: true, duplicate: true, conversions: result.conversions });
    }

    const filing = fileClaimFromConversions(store, chain, code);
    if (new URL(request.url).searchParams.get("wait") === "1") {
      const claim = await filing;
      return Response.json({ ok: true, duplicate: false, conversions: result.conversions, waiting: claim.status === "waiting", claim });
    }
    // The outcome is stored on the link (see GET /api/links); the brand does not need to wait for it.
    filing.catch(() => undefined);
    return Response.json({ ok: true, duplicate: false, conversions: result.conversions });
  } catch (cause) {
    return failure(cause);
  }
}

/**
 * `?ref=<code>` → the event ids behind a link's count and their SHA-256 digest. A claim's
 * evidence commits to that digest, so the brand can check a claim against its own records
 * before deciding whether to challenge.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const ref = new URL(request.url).searchParams.get("ref");
    if (!ref) throw new ConnectorError("ref is required.", 400);
    return Response.json({ ok: true, ref, ...conversionRecord(connectorStore(), ref) });
  } catch (cause) {
    return failure(cause);
  }
}
