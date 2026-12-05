import { chain, connectorStore, createLink, listLinks } from "@/lib/server/connectors";
import { failure, readJson, requireAddress, requireIndex } from "@/lib/server/connectors/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Tracked links with their live click and conversion counts. `?campaign=<address>` narrows to one campaign. */
export async function GET(request: Request): Promise<Response> {
  try {
    const campaign = new URL(request.url).searchParams.get("campaign") ?? undefined;
    return Response.json({ ok: true, links: listLinks(connectorStore(), campaign) });
  } catch (cause) {
    return failure(cause);
  }
}

/** `{ campaign, termIndex }` → the tracked link for that per-unit term (created once, then reused). */
export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    const campaign = requireAddress(body.campaign, "campaign");
    const termIndex = requireIndex(body.termIndex, "termIndex");
    const link = await createLink(connectorStore(), chain, campaign, termIndex);
    return Response.json({ ok: true, code: link.code, url: link.url, link });
  } catch (cause) {
    return failure(cause);
  }
}
