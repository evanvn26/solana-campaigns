// Request validation shared by the transaction and proposal handlers.

import { PublicKey } from "@solana/web3.js";

import { parseInteger } from "@/lib/unchased/format";
import type { TermInput } from "@/lib/unchased/types";

/** Thrown for malformed requests (as opposed to transactions the program rejects). */
export class BadRequest extends Error {}

export function requireKey(value: unknown, label: string): PublicKey {
  if (typeof value !== "string" || !value) throw new BadRequest(`${label} is required`);
  try {
    return new PublicKey(value);
  } catch {
    throw new BadRequest(`${label} is not a valid address`);
  }
}

export function requireInt(value: unknown, label: string, min: number, max: number): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) {
    throw new BadRequest(`${label} must be a whole number between ${min} and ${max}`);
  }
  return n;
}

export function requireU64(value: unknown, label: string): bigint {
  if (typeof value !== "string" && typeof value !== "number") throw new BadRequest(`${label} is required`);
  try {
    return parseInteger(String(value), label);
  } catch (cause) {
    throw new BadRequest((cause as Error).message);
  }
}

/** A trimmed string no longer than `max` characters. */
export function requireText(value: unknown, label: string, max: number, { optional = false } = {}): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text && !optional) throw new BadRequest(`${label} is required`);
  if ([...text].length > max) throw new BadRequest(`${label} must be ${max} characters or fewer`);
  return text;
}

export function parseTerms(value: unknown): TermInput[] {
  if (!Array.isArray(value)) throw new BadRequest("terms must be a list");
  // Shape only. Business rules (counts, zero amounts, overflow) are the program's job,
  // so invalid deals reach the chain and come back with the program's own error.
  return value.map((raw, i): TermInput => {
    const term = (raw ?? {}) as Record<string, unknown>;
    const field = (name: string) => requireU64(term[name], `Term ${i + 1} ${name}`).toString();
    switch (term.type) {
      case "gatedFlat":
        return { type: "gatedFlat", amount: field("amount") };
      case "thresholdBonus":
        return { type: "thresholdBonus", threshold: field("threshold"), amount: field("amount") };
      case "perUnit":
        return { type: "perUnit", rate: field("rate"), cap: field("cap") };
      default:
        throw new BadRequest(`Term ${i + 1} has an unknown type`);
    }
  });
}
