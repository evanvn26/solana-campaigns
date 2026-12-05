import { errorResponse } from "@/lib/server/context";
import { getConfigView } from "@/lib/server/state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    return Response.json(await getConfigView());
  } catch (cause) {
    return errorResponse(cause);
  }
}
