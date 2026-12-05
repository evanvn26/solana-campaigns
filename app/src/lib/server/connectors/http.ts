// Shared plumbing for the connector route handlers.

// BadRequest is what executeAction throws for a malformed claim request.
import { BadRequest } from "../actions";

import { ConnectorError } from "./core";

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new ConnectorError("Request body must be a JSON object.", 400);
}

/** `{ ok: false, error: { message } }` with the right status for the kind of failure. */
export function failure(cause: unknown): Response {
  const message = cause instanceof Error ? cause.message : String(cause);
  const status = cause instanceof ConnectorError ? cause.status : cause instanceof BadRequest ? 400 : 500;
  return Response.json({ ok: false, error: { message } }, { status });
}

/** A base58 Solana address, as text. */
export function requireAddress(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) {
    throw new ConnectorError(`${label} must be a Solana address.`, 400);
  }
  return value;
}

export function requireIndex(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) {
    throw new ConnectorError(`${label} must be a whole number between 0 and 255.`, 400);
  }
  return value;
}
