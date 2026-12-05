// Pure helpers: safe to import from browser code (no Node or Solana dependencies).

import type { TermKindView, TermView } from "./types";

const U64_MAX = (1n << 64n) - 1n;

/** "12.5" with 6 decimals -> 12500000n. Throws on anything that is not a plain non-negative decimal. */
export function parseUnits(input: string, decimals: number): bigint {
  const text = input.trim().replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new Error(`"${input}" is not a valid amount`);
  }
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals) {
    throw new Error(`"${input}" has more than ${decimals} decimal places`);
  }
  const value = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
  if (value > U64_MAX) {
    throw new Error(`"${input}" is too large`);
  }
  return value;
}

/** Whole, non-negative integer (metric values, ids, periods). */
export function parseInteger(input: string, label = "value"): bigint {
  const text = input.trim().replace(/,/g, "");
  if (!/^\d+$/.test(text)) {
    throw new Error(`${label} must be a whole number`);
  }
  const value = BigInt(text);
  if (value > U64_MAX) {
    throw new Error(`${label} is too large`);
  }
  return value;
}

/** 12500000n with 6 decimals -> "12.5". */
export function formatUnits(base: string | bigint, decimals: number): string {
  let value = typeof base === "bigint" ? base : BigInt(base);
  const negative = value < 0n;
  if (negative) value = -value;
  const scale = 10n ** BigInt(decimals);
  const whole = (value / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** Money for display: always at least two decimal places ("500.00", "12.50", "0.125"). */
export function formatMoney(base: string | bigint, decimals: number): string {
  const [whole, fraction = ""] = formatUnits(base, decimals).split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

export function formatCount(value: string | bigint): string {
  return BigInt(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function shortKey(address: string, chars = 4): string {
  return address.length <= chars * 2 + 1 ? address : `${address.slice(0, chars)}…${address.slice(-chars)}`;
}

function clusterQuery(cluster: string): string {
  if (cluster === "mainnet-beta" || cluster === "mainnet") return "";
  if (cluster === "localnet") return "?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899";
  return `?cluster=${cluster}`;
}

export function explorerTx(signature: string, cluster = "devnet"): string {
  return `https://explorer.solana.com/tx/${signature}${clusterQuery(cluster)}`;
}

export function explorerAddress(address: string, cluster = "devnet"): string {
  return `https://explorer.solana.com/address/${address}${clusterQuery(cluster)}`;
}

export function termMax(kind: TermKindView): bigint {
  switch (kind.type) {
    case "gatedFlat":
      return BigInt(kind.amount);
    case "thresholdBonus":
      return BigInt(kind.amount);
    case "perUnit":
      return BigInt(kind.cap);
  }
}

export function maxPayout(terms: TermKindView[]): bigint {
  return terms.reduce((sum, kind) => sum + termMax(kind), 0n);
}

export function termTitle(kind: TermKindView): string {
  switch (kind.type) {
    case "gatedFlat":
      return "Gated flat fee";
    case "thresholdBonus":
      return "Threshold bonus";
    case "perUnit":
      return "Per-unit rate";
  }
}

export function termSummary(kind: TermKindView, decimals: number, symbol: string): string {
  switch (kind.type) {
    case "gatedFlat":
      return `${formatUnits(kind.amount, decimals)} ${symbol} once the gate is met`;
    case "thresholdBonus":
      return `${formatUnits(kind.amount, decimals)} ${symbol} once the metric reaches ${formatCount(kind.threshold)}`;
    case "perUnit":
      return `${formatUnits(kind.rate, decimals)} ${symbol} per unit, capped at ${formatUnits(kind.cap, decimals)} ${symbol}`;
  }
}

/** The name agreed at signing, or a description of the rule when the term was not named. */
export function termName(term: { kind: TermKindView; name?: string }): string {
  return term.name || termTitle(term.kind);
}

/** The payout rule as a sentence without amounts repeated elsewhere in the row: "at 100,000 views". */
export function termRule(kind: TermKindView, decimals: number, unit?: string): string {
  switch (kind.type) {
    case "gatedFlat":
      return "Paid once, when the condition is met";
    case "thresholdBonus":
      return `Paid once, at ${formatCount(kind.threshold)} ${unit || "units"}`;
    case "perUnit":
      return `${formatMoney(kind.rate, decimals)} per ${singular(unit) || "unit"}, up to the cap`;
  }
}

function singular(unit?: string): string {
  if (!unit) return "";
  if (unit.length > 4 && unit.endsWith("ies")) return `${unit.slice(0, -3)}y`;
  return unit.length > 3 && unit.endsWith("s") && !unit.endsWith("ss") ? unit.slice(0, -1) : unit;
}

/**
 * Mirrors the on-chain payout rules so the UI can preview a claim before sending it.
 * The program is still the authority — this is only an estimate.
 */
export function estimatePayout(term: TermView, claimedValue: bigint): { payout: bigint; reason?: string } {
  const paid = BigInt(term.paid);
  switch (term.kind.type) {
    case "gatedFlat":
      if (paid > 0n) return { payout: 0n, reason: "This term has already been paid" };
      if (claimedValue < 1n) return { payout: 0n, reason: "The gate has not been met" };
      return { payout: BigInt(term.kind.amount) };
    case "thresholdBonus":
      if (paid > 0n) return { payout: 0n, reason: "This term has already been paid" };
      if (claimedValue < BigInt(term.kind.threshold)) {
        return { payout: 0n, reason: `Below the threshold of ${formatCount(term.kind.threshold)}` };
      }
      return { payout: BigInt(term.kind.amount) };
    case "perUnit": {
      const cap = BigInt(term.kind.cap);
      const earnedRaw = claimedValue * BigInt(term.kind.rate);
      const earned = earnedRaw > cap ? cap : earnedRaw;
      const payout = earned > paid ? earned - paid : 0n;
      return payout > 0n ? { payout } : { payout: 0n, reason: "Nothing new to pay for this cumulative value" };
    }
  }
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s.toString().padStart(2, "0")}s`;
  return `${s}s`;
}
