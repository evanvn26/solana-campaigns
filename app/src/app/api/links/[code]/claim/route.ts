import { chain, connectorStore, fileClaimFromConversions } from "@/lib/server/connectors";
import { failure } from "@/lib/server/connectors/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * File a claim now for everything this link has converted so far. Used to retry after a
 * previous claim has settled, since nothing on-chain runs on a schedule.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ code: string }> }): Promise<Response> {
  try {
    const { code } = await params;
    const claim = await fileClaimFromConversions(connectorStore(), chain, code);
    return Response.json({ ok: true, waiting: claim.status === "waiting", claim });
  } catch (cause) {
    return failure(cause);
  }
}
