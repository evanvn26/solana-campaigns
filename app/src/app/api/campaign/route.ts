import { errorResponse } from "@/lib/server/context";
import { getCampaignDetail } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const address = new URL(request.url).searchParams.get("address");
  if (!address) return errorResponse("address is required", 400);
  try {
    const detail = await getCampaignDetail(address);
    if (!detail) return errorResponse("Campaign not found on this cluster", 404);
    return Response.json(detail);
  } catch (cause) {
    return errorResponse(cause);
  }
}
