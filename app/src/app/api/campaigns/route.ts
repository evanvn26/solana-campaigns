import { errorResponse } from "@/lib/server/context";
import { listCampaigns } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    return Response.json({ campaigns: await listCampaigns() });
  } catch (cause) {
    return errorResponse(cause);
  }
}
