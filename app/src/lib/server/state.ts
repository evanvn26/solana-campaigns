// Read-side of the app. Everything here comes straight from the chain: there is no database.

import { createHash } from "node:crypto";

import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { LAMPORTS_PER_SOL, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";

import {
  fetchCampaign,
  fetchCampaignsByBrand,
  fetchClaims,
  getChainTime,
  getTokenBalance,
  getTokenProgramId,
} from "@/lib/unchased/client";
import { ROLES, rolePublicKey } from "@/lib/unchased/config";
import type { AppConfigView, CampaignDetail, CampaignView, ClaimView, DealMeta, RoleInfo } from "@/lib/unchased/types";

import { getContext } from "./context";
import { buildTimeline, cachedDealMeta, cachedEvidence, resolveDealMeta } from "./timeline";

/** Deal names looked up per list request; the rest are filled in on following polls. */
const MAX_META_LOOKUPS_PER_POLL = 2;

function withMeta(campaign: CampaignView, meta: DealMeta | undefined): CampaignView {
  if (!meta) return { ...campaign, meta: null };
  return {
    ...campaign,
    meta,
    terms: campaign.terms.map((term) => ({
      ...term,
      name: meta.termNames[term.index] || undefined,
      unit: meta.termUnits[term.index] || undefined,
    })),
  };
}

function withEvidence(claim: ClaimView): ClaimView {
  const text = cachedEvidence(claim.address);
  if (text === undefined) return { ...claim, evidence: null };
  const matchesHash = createHash("sha256").update(text).digest("hex") === claim.evidenceHash;
  return { ...claim, evidence: { text, matchesHash } };
}

/** Setup status, role wallets and balances. One batched RPC call. */
export async function getConfigView(): Promise<AppConfigView> {
  const { config, connection } = getContext();
  const problems: string[] = [];

  const roleKeys = ROLES.map((role) => rolePublicKey(config, role));
  if (roleKeys.some((key) => !key)) {
    problems.push("Role keypairs are missing from keys/ — run `npm run setup:devnet`.");
  }
  if (!config.programId) {
    problems.push("PROGRAM_ID is not set in .env.local — deploy the program first (see BUILD.md).");
  }
  if (!config.mint) {
    problems.push("MINT is not set in .env.local — run `npm run setup:devnet`.");
  }
  if (!config.demoSigning) {
    problems.push("DEMO_SIGNING is not \"true\" in .env.local — the app is read-only until it is.");
  }

  let tokenProgram: PublicKey | null = null;
  if (config.mint) {
    try {
      tokenProgram = await getTokenProgramId(connection, config.mint);
    } catch {
      problems.push(`The token mint ${config.mint.toBase58()} does not exist on ${config.cluster}.`);
    }
  }
  const tokenAccounts = roleKeys.map((key) =>
    key && config.mint && tokenProgram ? getAssociatedTokenAddressSync(config.mint, key, true, tokenProgram) : null,
  );

  // Batch: clock, program, role wallets, role token accounts.
  const wanted: PublicKey[] = [SYSVAR_CLOCK_PUBKEY];
  if (config.programId) wanted.push(config.programId);
  for (const key of [...roleKeys, ...tokenAccounts]) if (key) wanted.push(key);
  const infos = await connection.getMultipleAccountsInfo(wanted, "confirmed");
  const byKey = new Map(wanted.map((key, i) => [key.toBase58(), infos[i]]));

  const clock = byKey.get(SYSVAR_CLOCK_PUBKEY.toBase58());
  const chainTime = clock && clock.data.length >= 40 ? Number(clock.data.readBigInt64LE(32)) : Math.floor(Date.now() / 1000);

  let programDeployed = false;
  if (config.programId) {
    programDeployed = !!byKey.get(config.programId.toBase58())?.executable;
    if (!programDeployed) {
      problems.push(`No program is deployed at PROGRAM_ID ${config.programId.toBase58()} on ${config.cluster}.`);
    }
  }

  const roles: RoleInfo[] = ROLES.map((role, i) => {
    const key = roleKeys[i];
    if (!key) return { role, address: null, sol: null, tokens: null };
    const wallet = byKey.get(key.toBase58());
    const sol = (wallet?.lamports ?? 0) / LAMPORTS_PER_SOL;
    if (sol < 0.01) {
      problems.push(`The ${role} wallet has almost no SOL for fees — run \`npm run setup:devnet\`.`);
    }
    const tokenAccount = tokenAccounts[i];
    const tokenInfo = tokenAccount ? byKey.get(tokenAccount.toBase58()) : null;
    // SPL token account layout: mint (32) | owner (32) | amount (u64 LE) | …
    const tokens = tokenInfo && tokenInfo.data.length >= 72 ? tokenInfo.data.readBigUInt64LE(64).toString() : "0";
    return { role, address: key.toBase58(), sol, tokens: config.mint ? tokens : null };
  });

  return {
    cluster: config.cluster,
    rpcUrl: config.rpcUrl,
    programId: config.programId?.toBase58() ?? null,
    programDeployed,
    mint: config.mint?.toBase58() ?? null,
    tokenSymbol: config.tokenSymbol,
    tokenDecimals: config.tokenDecimals,
    demoSigning: config.demoSigning,
    roles,
    chainTime,
    problems,
  };
}

/** Every campaign created by the demo brand wallet, newest first. */
export async function listCampaigns(): Promise<CampaignView[]> {
  const { config, connection, program } = getContext();
  const brand = rolePublicKey(config, "brand");
  if (!program || !brand) return [];
  const campaigns = await fetchCampaignsByBrand(program, brand);

  const unnamed = campaigns.filter((campaign) => !cachedDealMeta(campaign.address)).slice(0, MAX_META_LOOKUPS_PER_POLL);
  await Promise.all(unnamed.map((campaign) => resolveDealMeta(connection, program, config.cluster, campaign)));

  return campaigns.map((campaign) => withMeta(campaign, cachedDealMeta(campaign.address)));
}

export async function getCampaignDetail(address: string): Promise<CampaignDetail | null> {
  const { config, connection, program } = getContext();
  if (!program) throw new Error("PROGRAM_ID is not set in .env.local");

  let key: PublicKey;
  try {
    key = new PublicKey(address);
  } catch {
    throw new Error(`"${address}" is not a valid address`);
  }

  const campaign = await fetchCampaign(program, key);
  if (!campaign) return null;

  const [claims, vaultBalance, chainTime] = await Promise.all([
    fetchClaims(program, key, campaign.challengeWindowSecs),
    getTokenBalance(connection, new PublicKey(campaign.vault)),
    getChainTime(connection),
  ]);
  const timeline = await buildTimeline(connection, program, config.cluster, campaign, claims);

  // Building the timeline reads the memos, so names and evidence are attached afterwards.
  return {
    campaign: withMeta(campaign, cachedDealMeta(campaign.address)),
    claims: claims.map(withEvidence),
    vaultBalance: vaultBalance.toString(),
    timeline,
    chainTime,
  };
}
