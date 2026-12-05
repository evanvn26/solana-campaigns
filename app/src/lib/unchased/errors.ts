// Turns program errors into messages a person can act on.
// Pure module: safe to import from browser code.

import type { FriendlyError } from "./types";

/** Program errors in declaration order; code = 6000 + index. Keep in sync with lib.rs. */
export const ERROR_NAMES = [
  "InvalidTermCount",
  "InvalidTerm",
  "InvalidChallengeWindow",
  "DeadlineInPast",
  "ArbiterNotNeutral",
  "InsufficientBrandFunds",
  "MathOverflow",
  "NotBrand",
  "NotCreator",
  "NotArbiter",
  "CampaignClosed",
  "DeadlinePassed",
  "InvalidTermIndex",
  "ClaimAlreadyExists",
  "TermHasPendingClaim",
  "ConditionNotMet",
  "TermAlreadyPaid",
  "NothingToPay",
  "ClaimNotPending",
  "ClaimNotChallenged",
  "ChallengeWindowClosed",
  "ChallengeWindowOpen",
  "DeadlineNotReached",
  "PendingClaimsExist",
  "TermOverpaid",
  "VaultInvariantViolated",
  "AccountMismatch",
] as const;

export type ProgramErrorName = (typeof ERROR_NAMES)[number];

export const ERROR_CODE_BASE = 6000;

const FRIENDLY: Record<ProgramErrorName, string> = {
  InvalidTermCount: "A campaign needs between 1 and 4 terms.",
  InvalidTerm: "Every amount, threshold, rate and cap must be greater than zero.",
  InvalidChallengeWindow: "The challenge window must be between 1 second and 30 days.",
  DeadlineInPast: "The campaign deadline must be in the future.",
  ArbiterNotNeutral: "The arbiter must be a third party — not the brand or the creator.",
  InsufficientBrandFunds: "The brand wallet does not hold enough tokens to escrow the maximum payout — nothing was moved.",
  MathOverflow: "Those numbers are too large — the calculation would overflow, so it was rejected.",
  NotBrand: "Wrong signer — only this campaign's brand can do that.",
  NotCreator: "Wrong signer — only this campaign's creator can do that.",
  NotArbiter: "Wrong signer — only this campaign's arbiter can do that.",
  CampaignClosed: "This campaign is closed — no further claims or changes.",
  DeadlinePassed: "The campaign deadline has passed — new claims are no longer accepted.",
  InvalidTermIndex: "That term does not exist on this campaign.",
  ClaimAlreadyExists: "Claim already exists for this period — duplicate blocked, nothing is paid twice.",
  TermHasPendingClaim: "This term already has an unresolved claim — wait for it to be paid or resolved first.",
  ConditionNotMet: "The claimed value does not meet this term's condition — no payout is due.",
  TermAlreadyPaid: "This term has already been paid in full — it cannot be paid again.",
  NothingToPay: "Nothing new to pay — this value is already covered, or the term's cap has been reached.",
  ClaimNotPending: "This claim is not pending — it was already challenged, paid or rejected.",
  ClaimNotChallenged: "This claim is not under challenge — there is nothing for the arbiter to resolve.",
  ChallengeWindowClosed: "Too late to challenge — the challenge window has closed.",
  ChallengeWindowOpen: "Too early to finalize — the challenge window is still open.",
  DeadlineNotReached: "The campaign cannot be closed before its deadline.",
  PendingClaimsExist: "The campaign still has unresolved claims — settle them before closing.",
  TermOverpaid: "Blocked — this payout would exceed the term's maximum.",
  VaultInvariantViolated: "Blocked — the escrow vault would no longer cover what is owed.",
  AccountMismatch: "One of the accounts does not belong to this campaign.",
};

export function errorNameFromCode(code: number): ProgramErrorName | undefined {
  return ERROR_NAMES[code - ERROR_CODE_BASE];
}

export function friendlyMessage(name: string): string | undefined {
  return (FRIENDLY as Record<string, string>)[name];
}

const ANCHOR_ERROR_RE = /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/;
const CUSTOM_ERROR_RE = /custom program error: 0x([0-9a-fA-F]+)/;

/** Extract `{ Custom: n }` from a transaction error like `{ InstructionError: [1, { Custom: 6013 }] }`. */
export function customCodeFromTxError(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const instructionError = (err as { InstructionError?: unknown }).InstructionError;
  if (!Array.isArray(instructionError)) return undefined;
  const detail = instructionError[1];
  if (detail && typeof detail === "object" && typeof (detail as { Custom?: unknown }).Custom === "number") {
    return (detail as { Custom: number }).Custom;
  }
  return undefined;
}

/** True when the transaction reached a program and that program rejected it. */
export function isInstructionError(err: unknown): boolean {
  return !!err && typeof err === "object" && "InstructionError" in (err as object);
}

/**
 * Build a readable error from a failed transaction's logs and error object.
 * Works for simulation results and for transactions fetched back from the chain.
 */
export function describeFailure(logs: readonly string[] | null | undefined, err?: unknown): FriendlyError {
  const lines = logs ?? [];

  // 1. Anchor errors (ours and the framework's) are logged in a fixed format.
  for (const line of lines) {
    const match = ANCHOR_ERROR_RE.exec(line);
    if (match) {
      const [, name, number, rawMessage] = match;
      return {
        name,
        code: Number(number),
        message: friendlyMessage(name) ?? `${rawMessage} (${name})`,
      };
    }
  }

  const joined = lines.join("\n");

  // 2. Well-known failures from the System and Token programs.
  if (/already in use/.test(joined)) {
    return { message: "That account already exists — a campaign with this ID was already created." };
  }
  if (/insufficient lamports/.test(joined)) {
    return { message: "The signing wallet does not have enough SOL to pay for rent and fees." };
  }
  if (/Error: insufficient funds/.test(joined)) {
    return { message: "Not enough tokens in the source account — the transfer was refused." };
  }

  // 3. A bare custom error code.
  const code = customCodeFromTxError(err) ?? hexCode(CUSTOM_ERROR_RE.exec(joined)?.[1]);
  if (code !== undefined) {
    const name = errorNameFromCode(code);
    if (name) return { name, code, message: FRIENDLY[name] };
    return { code, message: `The program rejected the transaction (error ${code}).` };
  }

  // 4. Errors raised before any program ran.
  const text = typeof err === "string" ? err : err ? safeStringify(err) : "";
  if (/ProgramAccountNotFound/.test(text) || /program that does not exist/i.test(joined)) {
    return { message: "The Unchased program is not deployed at the configured PROGRAM_ID on this cluster." };
  }
  if (/AccountNotFound/.test(text)) {
    return { message: "The signing wallet has no SOL on this cluster — fund it first (see BUILD.md)." };
  }
  if (/InsufficientFundsForFee|InsufficientFundsForRent/.test(text)) {
    return { message: "The signing wallet does not have enough SOL to pay for rent and fees." };
  }
  if (/BlockhashNotFound/.test(text)) {
    return { message: "The transaction's blockhash expired before it was processed — it is safe to retry." };
  }

  return { message: text ? `Transaction failed: ${text}` : "Transaction failed for an unknown reason." };
}

function hexCode(hex: string | undefined): number | undefined {
  return hex === undefined ? undefined : parseInt(hex, 16);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
