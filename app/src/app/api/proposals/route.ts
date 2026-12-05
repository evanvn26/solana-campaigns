import { createProposal, declineProposal, listProposals, removeProposal } from "@/lib/server/proposals";
import { BadRequest } from "@/lib/server/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deals waiting for the creator's signature. Off-chain until signed. */
export async function GET(): Promise<Response> {
  return Response.json({ proposals: listProposals() });
}

/**
 * `{ op: "create", ... }` drafts a deal, `{ op: "decline", id }` is the creator saying no,
 * `{ op: "withdraw", id }` removes it. Signing a proposal moves money, so it goes through /api/tx.
 */
export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: { message: "Request body must be JSON." } }, { status: 400 });
  }

  try {
    switch (body.op) {
      case "create":
        return Response.json({ ok: true, proposal: createProposal(body) });
      case "decline":
        return Response.json({ ok: true, proposal: declineProposal(body.id) });
      case "withdraw":
        removeProposal(body.id);
        return Response.json({ ok: true });
      default:
        throw new BadRequest(`Unknown operation "${String(body.op)}"`);
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return Response.json({ ok: false, error: { message } }, { status: cause instanceof BadRequest ? 400 : 500 });
  }
}
