// Write-side of the app: builds one instruction, signs it with a demo role keypair
// held on the server, and sends it. DEMO ONLY — a real deployment would have each
// party sign in their own wallet.

import { createHash } from "node:crypto";

import type { Keypair, TransactionInstruction } from "@solana/web3.js";

import {
  campaignAccounts,
  challengeClaimIx,
  closeCampaignIx,
  createCampaignIx,
  fetchCampaign,
  finalizeClaimIx,
  getChainTime,
  getTokenProgramId,
  resolveClaimIx,
  submitClaimIx,
} from "@/lib/unchased/client";
import { ROLES, loadRoleKeypair, requireMint } from "@/lib/unchased/config";
import { MAX_EVIDENCE_CHARS, memoIx } from "@/lib/unchased/memo";
import { sendInstructions } from "@/lib/unchased/send";
import type { ActionName, RoleName, TxResult } from "@/lib/unchased/types";

import { getContext } from "./context";
import { getProposal, removeProposal } from "./proposals";
import { BadRequest, parseTerms, requireInt, requireKey, requireText, requireU64 } from "./validate";

export { BadRequest };

export interface ActionRequest {
  action: ActionName;
  /** Which demo wallet signs. Defaults to the role that is meant to perform the action. */
  signer?: RoleName;
  campaign?: string;
  claim?: string;
  params?: Record<string, unknown>;
}

export interface ActionResponse extends TxResult {
  /** Set by createCampaign: the new campaign's address. */
  campaign?: string;
}

const DEFAULT_SIGNER: Record<ActionName, RoleName> = {
  createCampaign: "brand",
  submitClaim: "creator",
  challengeClaim: "brand",
  resolveClaim: "arbiter",
  finalizeClaim: "creator", // anyone may finalize
  closeCampaign: "brand",
};

export async function executeAction(request: ActionRequest): Promise<ActionResponse> {
  const { config, connection, program } = getContext();

  if (!config.demoSigning) {
    throw new BadRequest('Server-side demo signing is off. Set DEMO_SIGNING=true in .env.local to enable it.');
  }
  if (!program) throw new BadRequest("PROGRAM_ID is not set in .env.local — deploy the program first.");
  if (!(request.action in DEFAULT_SIGNER)) throw new BadRequest(`Unknown action "${request.action}"`);

  const signerRole = request.signer ?? DEFAULT_SIGNER[request.action];
  if (!ROLES.includes(signerRole)) throw new BadRequest(`Unknown signer "${signerRole}"`);
  const signer = loadRoleKeypair(config, signerRole);

  const mint = requireMint(config);
  const tokenProgram = await getTokenProgramId(connection, mint);
  const params = request.params ?? {};

  let instructions: TransactionInstruction[];
  let payer = signer;
  const extraSigners: Keypair[] = [];
  let createdCampaign: string | undefined;
  let signedProposal: string | undefined;

  if (request.action === "createCampaign" && params.proposalId !== undefined) {
    // The creator signs a proposed deal. One transaction carries both signatures: the brand's
    // (it funds the escrow) and the creator's (required by the memo that names the terms).
    // Either both happen or neither does.
    const proposal = getProposal(params.proposalId);
    if (proposal.status !== "awaitingCreator") throw new BadRequest("The creator declined this proposal.");
    const brand = loadRoleKeypair(config, "brand");
    const creator = loadRoleKeypair(config, "creator");
    const built = await createCampaignIx(program, {
      brand: brand.publicKey,
      creator: creator.publicKey,
      arbiter: loadRoleKeypair(config, "arbiter").publicKey,
      mint,
      tokenProgram,
      campaignId: BigInt(Date.now()),
      terms: proposal.terms,
      challengeWindowSecs: proposal.challengeWindowSecs,
      // Deadlines are measured on the cluster's clock, not this machine's.
      deadline: (await getChainTime(connection)) + proposal.deadlineInSecs,
    });
    const memo = memoIx(
      { kind: "deal", title: proposal.title, termNames: proposal.termNames, termUnits: proposal.termUnits },
      [creator.publicKey],
    );
    instructions = [built.ix, memo];
    payer = brand;
    extraSigners.push(creator);
    createdCampaign = built.campaign.toBase58();
    signedProposal = proposal.id;
  } else if (request.action === "createCampaign") {
    // Direct creation without a creator signature (CLI and API use; the app goes through proposals).
    const deadlineInSecs = requireInt(params.deadlineInSecs, "Deadline", 1, 365 * 24 * 60 * 60);
    const challengeWindowSecs = requireInt(params.challengeWindowSecs, "Challenge window", 0, 365 * 24 * 60 * 60);
    const campaignId = params.campaignId === undefined || params.campaignId === "" ? BigInt(Date.now()) : requireU64(params.campaignId, "Campaign ID");
    const built = await createCampaignIx(program, {
      brand: signer.publicKey,
      creator: loadRoleKeypair(config, "creator").publicKey,
      arbiter: loadRoleKeypair(config, "arbiter").publicKey,
      mint,
      tokenProgram,
      campaignId,
      terms: parseTerms(params.terms),
      challengeWindowSecs,
      deadline: (await getChainTime(connection)) + deadlineInSecs,
    });
    instructions = [built.ix];
    createdCampaign = built.campaign.toBase58();
  } else {
    const campaignKey = requireKey(request.campaign, "campaign");
    const campaign = await fetchCampaign(program, campaignKey);
    if (!campaign) throw new BadRequest("That campaign does not exist on this cluster.");
    const accounts = campaignAccounts(campaign, tokenProgram);

    switch (request.action) {
      case "submitClaim": {
        const evidence = requireText(params.evidence, "Evidence", MAX_EVIDENCE_CHARS, { optional: true });
        const built = await submitClaimIx(program, campaignKey, signer.publicKey, {
          termIndex: requireInt(params.termIndex, "Term", 0, 255),
          period: requireInt(params.period, "Period", 0, 4_294_967_295),
          claimedValue: requireU64(params.claimedValue, "Claimed value"),
          evidenceHash: createHash("sha256").update(evidence).digest(),
        });
        // The program keeps only the hash. Publishing the text beside it lets the brand read the
        // evidence before the window closes, and lets anyone check it against that hash.
        instructions = evidence ? [built.ix, memoIx({ kind: "evidence", text: evidence })] : [built.ix];
        break;
      }
      case "challengeClaim":
        instructions = [await challengeClaimIx(program, campaignKey, requireKey(request.claim, "claim"), signer.publicKey)];
        break;
      case "resolveClaim":
        if (typeof params.approve !== "boolean") throw new BadRequest("approve must be true or false");
        instructions = [await resolveClaimIx(program, accounts, requireKey(request.claim, "claim"), signer.publicKey, params.approve)];
        break;
      case "finalizeClaim":
        instructions = [await finalizeClaimIx(program, accounts, requireKey(request.claim, "claim"), signer.publicKey)];
        break;
      case "closeCampaign":
        instructions = [await closeCampaignIx(program, accounts, signer.publicKey)];
        break;
      default:
        throw new BadRequest(`Unknown action "${request.action}"`);
    }
  }

  const result = await sendInstructions(connection, instructions, payer, extraSigners, {
    cluster: config.cluster,
    // Record rejected transactions on-chain so the timeline shows them with an Explorer link.
    recordFailures: (config.env.RECORD_FAILURES ?? "true").toLowerCase() !== "false",
  });

  if (result.ok && signedProposal) removeProposal(signedProposal);
  return result.ok && createdCampaign ? { ...result, campaign: createdCampaign } : result;
}
