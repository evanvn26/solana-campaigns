// Wires the connector logic to this app: the data file on disk and the real chain.
// Route handlers import from here; core.ts stays free of app and Solana imports.

import path from "node:path";

import { PublicKey } from "@solana/web3.js";

import { fetchCampaign, fetchClaims, getChainTime } from "@/lib/unchased/client";
import { findRepoRoot } from "@/lib/unchased/config";

import { executeAction } from "../actions";
import { getContext } from "../context";

import type { ChainPort } from "./core";
import { fileStore, type ConnectorStore } from "./store";

export * from "./core";
export type { ClaimAttempt, ConnectorStore, TrackedLink } from "./store";

/** app/.data/connectors.json (gitignored). */
export function connectorStore(): ConnectorStore {
  return fileStore(path.join(findRepoRoot(), "app", ".data", "connectors.json"));
}

/** The deployed program, read through the app's RPC connection; claims go through `executeAction`. */
export const chain: ChainPort = {
  async getTerm(campaign, termIndex) {
    const { connection, program } = getContext();
    if (!program) throw new Error("PROGRAM_ID is not set in .env.local. Deploy the program first.");
    let key: PublicKey;
    try {
      key = new PublicKey(campaign);
    } catch {
      return null;
    }
    const view = await fetchCampaign(program, key);
    const term = view?.terms[termIndex];
    if (!view || !term) return null;

    const [claims, chainTime] = await Promise.all([
      fetchClaims(program, key, view.challengeWindowSecs),
      getChainTime(connection),
    ]);
    const maxPeriod = claims
      .filter((claim) => claim.termIndex === termIndex)
      .reduce((max, claim) => Math.max(max, claim.period), 0);

    return {
      campaignStatus: view.status,
      deadline: view.deadline,
      chainTime,
      kind: term.kind,
      paid: term.paid,
      hasPending: term.hasPending,
      maxPeriod,
    };
  },

  submitClaim({ campaign, termIndex, period, claimedValue, evidence }) {
    // Signs as the creator demo wallet, exactly like a claim filed by hand.
    return executeAction({
      action: "submitClaim",
      campaign,
      params: { termIndex, period, claimedValue, evidence },
    });
  },
};
