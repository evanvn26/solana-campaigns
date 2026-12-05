// Campaign timeline, rebuilt from the chain: every transaction that touched the campaign
// account, decoded into "who did what, and did it work".

import { Connection, PublicKey, type ConfirmedSignatureInfo, type VersionedTransactionResponse } from "@solana/web3.js";

import type { UnchasedProgram } from "@/lib/unchased/client";
import { describeFailure } from "@/lib/unchased/errors";
import { explorerTx } from "@/lib/unchased/format";
import { MEMO_PROGRAM_ID, decodeMemo } from "@/lib/unchased/memo";
import type { ActionName, CampaignView, ClaimView, DealMeta, RoleName, TimelineEvent } from "@/lib/unchased/types";

const HISTORY_LIMIT = 60;
/** New transactions decoded per poll; the rest are filled in on following polls. */
const MAX_NEW_PER_POLL = 10;

// Confirmed transactions never change, so decoded events are kept in memory.
// This is only a cache of chain data — restarting the server loses nothing.
const decodedCache = new Map<string, TimelineEvent>();

// Context read from memos (see memo.ts), kept for the same reason.
/** By campaign address. */
const dealMetaCache = new Map<string, DealMeta>();
/** Evidence text by claim address. */
const evidenceCache = new Map<string, string>();

/** undefined until the campaign's creation transaction has been read. */
export function cachedDealMeta(campaign: string): DealMeta | undefined {
  return dealMetaCache.get(campaign);
}

export function cachedEvidence(claim: string): string | undefined {
  return evidenceCache.get(claim);
}

const KNOWN_ACTIONS: ActionName[] = [
  "createCampaign",
  "submitClaim",
  "challengeClaim",
  "resolveClaim",
  "finalizeClaim",
  "closeCampaign",
];

/** Position of the claim account in each instruction's account list (see the IDL). */
const CLAIM_ACCOUNT_INDEX: Partial<Record<ActionName, number>> = {
  submitClaim: 2,
  challengeClaim: 2,
  resolveClaim: 2,
  finalizeClaim: 2,
};

function roleOf(address: string, campaign: CampaignView): RoleName | "other" {
  if (address === campaign.brand) return "brand";
  if (address === campaign.creator) return "creator";
  if (address === campaign.arbiter) return "arbiter";
  return "other";
}

function tokenAmountAt(
  balances: NonNullable<VersionedTransactionResponse["meta"]>["preTokenBalances"],
  accountIndex: number,
): bigint {
  const entry = balances?.find((b) => b.accountIndex === accountIndex);
  return entry ? BigInt(entry.uiTokenAmount.amount) : 0n;
}

function decodeTransaction(
  tx: VersionedTransactionResponse,
  info: ConfirmedSignatureInfo,
  program: UnchasedProgram,
  cluster: string,
  campaign: CampaignView,
  claimsByAddress: Map<string, ClaimView>,
): TimelineEvent {
  const message = tx.transaction.message;
  const keys = message.staticAccountKeys;
  const programIndex = keys.findIndex((key) => key.equals(program.programId));
  const instruction = message.compiledInstructions.find((ix) => ix.programIdIndex === programIndex);

  const event: TimelineEvent = {
    signature: info.signature,
    explorerUrl: explorerTx(info.signature, cluster),
    slot: tx.slot,
    blockTime: tx.blockTime ?? info.blockTime ?? null,
    action: "unknown",
    actor: keys.length > 0 ? roleOf(keys[0].toBase58(), campaign) : "other",
    ok: !tx.meta?.err,
  };

  if (tx.meta?.err) {
    event.error = describeFailure(tx.meta.logMessages, tx.meta.err);
  }

  if (instruction) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let decoded: { name: string; data: any } | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      decoded = (program.coder.instruction as any).decode(Buffer.from(instruction.data));
    } catch {
      decoded = null;
    }

    if (decoded && (KNOWN_ACTIONS as string[]).includes(decoded.name)) {
      const action = decoded.name as ActionName;
      event.action = action;

      if (action === "submitClaim") {
        event.termIndex = decoded.data.termIndex;
        event.period = decoded.data.period;
        event.claimedValue = decoded.data.claimedValue?.toString();
      }
      if (action === "resolveClaim") {
        event.approve = !!decoded.data.approve;
      }

      const claimPosition = CLAIM_ACCOUNT_INDEX[action];
      if (claimPosition !== undefined && event.termIndex === undefined) {
        const claimKey = keys[instruction.accountKeyIndexes[claimPosition]];
        const claim = claimKey ? claimsByAddress.get(claimKey.toBase58()) : undefined;
        if (claim) {
          event.termIndex = claim.termIndex;
          event.period = claim.period;
        }
      }
    }
  }

  // Context published in a memo beside the instruction.
  if (instruction && event.ok) {
    const memoIndex = keys.findIndex((key) => key.equals(MEMO_PROGRAM_ID));
    const memoInstruction = memoIndex >= 0 ? message.compiledInstructions.find((ix) => ix.programIdIndex === memoIndex) : undefined;
    const memo = memoInstruction ? decodeMemo(memoInstruction.data) : null;

    if (event.action === "createCampaign") {
      // Signer accounts come first in a transaction's key list.
      const creatorIndex = keys.findIndex((key) => key.toBase58() === campaign.creator);
      dealMetaCache.set(campaign.address, {
        title: memo?.kind === "deal" ? memo.title : "",
        termNames: memo?.kind === "deal" ? memo.termNames : [],
        termUnits: memo?.kind === "deal" ? memo.termUnits : [],
        creatorSigned: creatorIndex >= 0 && creatorIndex < message.header.numRequiredSignatures,
        signature: info.signature,
      });
    }
    if (event.action === "submitClaim" && memo?.kind === "evidence") {
      const claimKey = keys[instruction.accountKeyIndexes[CLAIM_ACCOUNT_INDEX.submitClaim ?? 2]];
      if (claimKey) evidenceCache.set(claimKey.toBase58(), memo.text);
    }
  }

  // How much the escrow vault moved in this transaction.
  const vaultIndex = keys.findIndex((key) => key.toBase58() === campaign.vault);
  if (vaultIndex >= 0 && tx.meta && !tx.meta.err) {
    const delta = tokenAmountAt(tx.meta.postTokenBalances, vaultIndex) - tokenAmountAt(tx.meta.preTokenBalances, vaultIndex);
    if (delta !== 0n) event.vaultDelta = delta.toString();
  }

  return event;
}

/** Newest first. */
export async function buildTimeline(
  connection: Connection,
  program: UnchasedProgram,
  cluster: string,
  campaign: CampaignView,
  claims: ClaimView[],
): Promise<TimelineEvent[]> {
  const signatures = await connection.getSignaturesForAddress(
    new PublicKey(campaign.address),
    { limit: HISTORY_LIMIT },
    "confirmed",
  );
  const claimsByAddress = new Map(claims.map((claim) => [claim.address, claim]));

  const undecoded = signatures.filter((info) => !decodedCache.has(info.signature));
  let missing = undecoded.slice(0, MAX_NEW_PER_POLL);
  // The oldest transaction created the campaign and carries the deal's names: read it first.
  const oldest = undecoded[undecoded.length - 1];
  if (oldest && !dealMetaCache.has(campaign.address) && !missing.includes(oldest)) {
    missing = [oldest, ...missing.slice(0, MAX_NEW_PER_POLL - 1)];
  }
  await Promise.all(
    missing.map(async (info) => {
      try {
        const tx = await connection.getTransaction(info.signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
        if (tx) {
          decodedCache.set(info.signature, decodeTransaction(tx, info, program, cluster, campaign, claimsByAddress));
        }
      } catch {
        // Leave it undecoded; the next poll retries.
      }
    }),
  );

  return signatures.map(
    (info): TimelineEvent =>
      decodedCache.get(info.signature) ?? {
        // Not decoded yet (rate limit or just landed): show what the signature list already tells us.
        signature: info.signature,
        explorerUrl: explorerTx(info.signature, cluster),
        slot: info.slot,
        blockTime: info.blockTime ?? null,
        action: "unknown",
        actor: "other",
        ok: !info.err,
      },
  );
}

/**
 * Read just the creation transaction of a campaign, for its deal name. Used by the deal list,
 * which does not build a full timeline. Returns undefined when it could not be read this time.
 */
export async function resolveDealMeta(
  connection: Connection,
  program: UnchasedProgram,
  cluster: string,
  campaign: CampaignView,
): Promise<DealMeta | undefined> {
  const cached = dealMetaCache.get(campaign.address);
  if (cached) return cached;
  try {
    const signatures = await connection.getSignaturesForAddress(
      new PublicKey(campaign.address),
      { limit: HISTORY_LIMIT },
      "confirmed",
    );
    const oldest = signatures[signatures.length - 1];
    if (!oldest) return undefined;
    const tx = await connection.getTransaction(oldest.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (tx) decodedCache.set(oldest.signature, decodeTransaction(tx, oldest, program, cluster, campaign, new Map()));
  } catch {
    // Rate limited or not available yet; the next poll retries.
  }
  return dealMetaCache.get(campaign.address);
}
