// Human-readable context published next to program instructions, using the SPL Memo program.
//
// The Unchased program stores numbers only: terms have no names, and a claim keeps just the
// hash of its evidence. Rather than keep that context in a database, the app writes it into
// a memo instruction in the same transaction, so it lives on-chain beside the action it describes:
//
//   - create_campaign + memo { deal title, term names, units }, with the CREATOR as a memo signer.
//     The Memo program fails unless every account it is given has signed, so a creator
//     signature on that transaction is proof the creator accepted these exact terms.
//   - submit_claim + memo { evidence text }. Anyone can hash the text and compare it with the
//     evidence hash the program stored on the claim.
//
// Node-side only.

import { PublicKey, TransactionInstruction } from "@solana/web3.js";

export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

const PREFIX = "unchased:1:";

export const MAX_TITLE_CHARS = 60;
export const MAX_TERM_NAME_CHARS = 32;
export const MAX_UNIT_CHARS = 16;
export const MAX_EVIDENCE_CHARS = 280;
/** Keeps the whole transaction comfortably under Solana's 1232-byte limit. */
const MAX_MEMO_BYTES = 500;

export interface DealMemo {
  kind: "deal";
  title: string;
  /** One entry per term, in order. Empty string = not named. */
  termNames: string[];
  /** What the metric counts ("views", "signups"). Empty string = not given. */
  termUnits: string[];
}

export interface EvidenceMemo {
  kind: "evidence";
  text: string;
}

export type UnchasedMemo = DealMemo | EvidenceMemo;

function encode(memo: UnchasedMemo): string {
  const body =
    memo.kind === "deal"
      ? { k: "deal", t: memo.title, n: memo.termNames, u: memo.termUnits }
      : { k: "ev", e: memo.text };
  return PREFIX + JSON.stringify(body);
}

/** Returns null for anything that is not one of our memos (never throws). */
export function decodeMemo(data: Uint8Array): UnchasedMemo | null {
  try {
    const text = Buffer.from(data).toString("utf8");
    if (!text.startsWith(PREFIX)) return null;
    const body = JSON.parse(text.slice(PREFIX.length)) as Record<string, unknown>;
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : "")) : [];
    if (body.k === "deal") {
      return {
        kind: "deal",
        title: typeof body.t === "string" ? body.t : "",
        termNames: strings(body.n),
        termUnits: strings(body.u),
      };
    }
    if (body.k === "ev" && typeof body.e === "string") {
      return { kind: "evidence", text: body.e };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A memo instruction. Every key in `signers` must sign the transaction or the Memo
 * program rejects it — that is what makes a co-signature meaningful.
 */
export function memoIx(memo: UnchasedMemo, signers: PublicKey[] = []): TransactionInstruction {
  const data = Buffer.from(encode(memo), "utf8");
  if (data.length > MAX_MEMO_BYTES) {
    throw new Error(`That text is too long to publish on-chain (${data.length} bytes, limit ${MAX_MEMO_BYTES}).`);
  }
  return new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: signers.map((pubkey) => ({ pubkey, isSigner: true, isWritable: false })),
    data,
  });
}
