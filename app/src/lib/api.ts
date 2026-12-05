// Browser-side calls to the app's own route handlers.

import type { ActionName, FriendlyError, ProposalView, RoleName, TxResult } from "@/lib/unchased/types";

export interface ActionBody {
  action: ActionName;
  signer?: RoleName;
  campaign?: string;
  claim?: string;
  params?: Record<string, unknown>;
}

export type ActionResult = TxResult & { campaign?: string };

export async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }
  return body as T;
}

/** Never throws: network and server failures come back as `{ ok: false, error }`. */
export async function postAction(body: ActionBody): Promise<ActionResult> {
  try {
    const response = await fetch("/api/tx", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = (await response.json().catch(() => null)) as ActionResult | null;
    if (result && typeof result.ok === "boolean") return result;
    const error: FriendlyError = { message: `The server returned an unexpected response (${response.status}).` };
    return { ok: false, error };
  } catch (cause) {
    return { ok: false, error: { message: `Could not reach the app server: ${(cause as Error).message}` } };
  }
}

export interface ProposalResult {
  ok: boolean;
  error?: FriendlyError;
  proposal?: ProposalView;
}

/** Draft, decline or withdraw a proposed deal. Never throws. */
export async function postProposal(body: { op: "create" | "decline" | "withdraw" } & Record<string, unknown>): Promise<ProposalResult> {
  try {
    const response = await fetch("/api/proposals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = (await response.json().catch(() => null)) as ProposalResult | null;
    if (result && typeof result.ok === "boolean") return result;
    return { ok: false, error: { message: `The server returned an unexpected response (${response.status}).` } };
  } catch (cause) {
    return { ok: false, error: { message: `Could not reach the app server: ${(cause as Error).message}` } };
  }
}
