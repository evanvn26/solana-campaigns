import { BadRequest, executeAction, type ActionRequest, type ActionResponse } from "@/lib/server/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Signs and sends one program instruction with a demo role keypair.
 * Always answers with a TxResult-shaped body: program rejections are `{ ok: false, error }`
 * with status 200; malformed requests are the same shape with status 400.
 */
export async function POST(request: Request): Promise<Response> {
  let body: ActionRequest;
  try {
    body = (await request.json()) as ActionRequest;
  } catch {
    return Response.json({ ok: false, error: { message: "Request body must be JSON." } } satisfies ActionResponse, {
      status: 400,
    });
  }

  try {
    return Response.json(await executeAction(body));
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const response: ActionResponse = { ok: false, error: { message } };
    return Response.json(response, { status: cause instanceof BadRequest ? 400 : 500 });
  }
}
