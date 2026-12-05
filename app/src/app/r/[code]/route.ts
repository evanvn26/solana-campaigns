import { connectorStore, recordClick } from "@/lib/server/connectors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Tracked redirect: count the click, then send the visitor on to the brand's site with the ref attached. */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }): Promise<Response> {
  const { code } = await params;
  const link = recordClick(connectorStore(), code);
  if (!link) {
    return new Response("This link is not recognised.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const destination = new URL("/brand-demo", request.url);
  destination.searchParams.set("ref", link.code);
  // 302 and no-store: every visit must reach this handler to be counted.
  return new Response(null, { status: 302, headers: { location: destination.toString(), "cache-control": "no-store" } });
}
