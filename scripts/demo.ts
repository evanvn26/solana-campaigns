/**
 * End-to-end walkthrough on devnet: the happy path for all three term types plus the
 * failure cases, with every transaction printed as an Explorer link.
 *
 *   npm run demo
 *
 * Rejected transactions are sent on purpose (after simulation tells us why they fail) so
 * that each failure is recorded on-chain and has its own Explorer link.
 *
 * Needs: `npm run setup:devnet` done, the program deployed, PROGRAM_ID set in .env.local.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";

import {
  campaignAccounts,
  challengeClaimIx,
  closeCampaignIx,
  createCampaignIx,
  fetchCampaign,
  finalizeClaimIx,
  getChainTime,
  getProgram,
  getTokenBalance,
  getTokenProgramId,
  resolveClaimIx,
  submitClaimIx,
  waitForChainTime,
  type CampaignAccounts,
} from "../app/src/lib/unchased/client";
import { loadConfig, loadRoleKeypair, requireMint, requireProgramId } from "../app/src/lib/unchased/config";
import { explorerAddress, formatUnits, parseUnits } from "../app/src/lib/unchased/format";
import { sendInstructions } from "../app/src/lib/unchased/send";
import type { TermInput, TxResult } from "../app/src/lib/unchased/types";

interface StepRecord {
  label: string;
  outcome: "ok" | "rejected";
  url?: string;
  note?: string;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const programId = requireProgramId(config);
  const mint = requireMint(config);
  const connection = new Connection(config.rpcUrl, "confirmed");
  const program = getProgram(connection, programId);

  const brand = loadRoleKeypair(config, "brand");
  const creator = loadRoleKeypair(config, "creator");
  const arbiter = loadRoleKeypair(config, "arbiter");

  const programInfo = await connection.getAccountInfo(programId);
  if (!programInfo?.executable) {
    throw new Error(`No program deployed at PROGRAM_ID ${programId.toBase58()} on ${config.cluster} (see BUILD.md)`);
  }

  const tokenProgram = await getTokenProgramId(connection, mint);
  const decimals = config.tokenDecimals;
  const symbol = config.tokenSymbol;
  const units = (amount: string) => parseUnits(amount, decimals).toString();
  const show = (base: string | bigint) => `${formatUnits(base, decimals)} ${symbol}`;

  const windowSecs = Number(config.env.DEMO_WINDOW_SECS || "10");
  const deadlineSecs = Number(config.env.DEMO_DEADLINE_SECS || "180");

  const brandToken = getAssociatedTokenAddressSync(mint, brand.publicKey, false, tokenProgram);
  const creatorToken = getAssociatedTokenAddressSync(mint, creator.publicKey, false, tokenProgram);

  const records: StepRecord[] = [];
  const send = (ix: TransactionInstruction, signer: Keypair): Promise<TxResult> =>
    sendInstructions(connection, [ix], signer, [], { cluster: config.cluster, recordFailures: true });

  /** A step that must succeed. */
  async function ok(label: string, ix: TransactionInstruction, signer: Keypair): Promise<void> {
    const result = await send(ix, signer);
    if (!result.ok) {
      throw new Error(`"${label}" should have succeeded but failed: ${result.error?.message}\n  ${result.explorerUrl ?? ""}`);
    }
    console.log(`  ✔ ${label}\n      ${result.explorerUrl}`);
    records.push({ label, outcome: "ok", url: result.explorerUrl });
  }

  /** A step the program must reject. `expected` is the program error name (omit for non-Anchor errors). */
  async function rejected(label: string, expected: string | null, ix: TransactionInstruction, signer: Keypair): Promise<void> {
    const result = await send(ix, signer);
    if (result.ok) {
      throw new Error(`"${label}" should have been rejected but SUCCEEDED: ${result.explorerUrl}`);
    }
    if (expected && result.error?.name !== expected) {
      throw new Error(`"${label}" was rejected for the wrong reason: expected ${expected}, got ${result.error?.name ?? "?"} — ${result.error?.message}`);
    }
    console.log(`  ✘ ${label} — rejected as expected${expected ? ` [${expected}]` : ""}`);
    console.log(`      "${result.error?.message}"`);
    if (result.explorerUrl) console.log(`      ${result.explorerUrl}`);
    records.push({ label, outcome: "rejected", url: result.explorerUrl, note: result.error?.message });
  }

  async function waitUntil(target: number, what: string): Promise<void> {
    await waitForChainTime(connection, target, (remaining) => {
      process.stdout.write(`\r  … waiting for ${what}: ${remaining}s   `);
    });
    process.stdout.write(`\r  … ${what} reached.${" ".repeat(30)}\n`);
  }

  const evidence = (text: string) => createHash("sha256").update(text).digest();

  // ---------------------------------------------------------------------------
  console.log(`Solana Campaigns demo on ${config.cluster}`);
  console.log(`  program  ${explorerAddress(programId.toBase58(), config.cluster)}`);
  console.log(`  brand    ${brand.publicKey.toBase58()}`);
  console.log(`  creator  ${creator.publicKey.toBase58()}`);
  console.log(`  arbiter  ${arbiter.publicKey.toBase58()}`);
  console.log(`  challenge window ${windowSecs}s, deadline in ${deadlineSecs}s\n`);

  const terms: TermInput[] = [
    { type: "gatedFlat", amount: units("500") }, // 0: go-live fee
    { type: "thresholdBonus", threshold: "100000", amount: units("300") }, // 1: 100k views bonus
    { type: "perUnit", rate: units("2"), cap: units("400") }, // 2: 2 per signup, capped at 400
  ];
  const maxPayout = BigInt(units("1200"));

  const brandStart = await getTokenBalance(connection, brandToken);
  const creatorStart = await getTokenBalance(connection, creatorToken);
  if (brandStart < maxPayout) {
    throw new Error(`Brand holds ${show(brandStart)} but the demo escrows ${show(maxPayout)} — run \`npm run setup:devnet\``);
  }

  const campaignId = BigInt(Date.now());
  const deadline = (await getChainTime(connection)) + deadlineSecs;
  const createParams = {
    brand: brand.publicKey,
    creator: creator.publicKey,
    arbiter: arbiter.publicKey,
    mint,
    tokenProgram,
    campaignId,
    terms,
    challengeWindowSecs: windowSecs,
    deadline,
  };
  const created = await createCampaignIx(program, createParams);
  const campaign = created.campaign;
  let accounts: CampaignAccounts;

  /** Re-read the chain and check the vault invariant: vault == total_funded - total_paid. */
  async function checkpoint(): Promise<void> {
    const state = await fetchCampaign(program, campaign);
    if (!state) throw new Error("campaign account not found");
    const vault = await getTokenBalance(connection, new PublicKey(state.vault));
    const expected = BigInt(state.totalFunded) - BigInt(state.totalPaid);
    if (state.status === "active" && vault !== expected) {
      throw new Error(`INVARIANT BROKEN: vault ${vault} != funded ${state.totalFunded} - paid ${state.totalPaid}`);
    }
    console.log(
      `      state: vault ${show(vault)} | funded ${show(state.totalFunded)} | paid ${show(state.totalPaid)} | ${state.status}`,
    );
  }

  const submit = async (signer: Keypair, termIndex: number, period: number, value: bigint, note: string) =>
    submitClaimIx(program, campaign, signer.publicKey, {
      termIndex,
      period,
      claimedValue: value,
      evidenceHash: evidence(note),
    });

  // --- 1. Create and fund ------------------------------------------------------
  console.log("1. Brand creates the campaign and escrows the maximum payout");
  await ok(`create campaign, escrow ${show(maxPayout)}`, created.ix, brand);
  console.log(`      campaign ${explorerAddress(campaign.toBase58(), config.cluster)}`);
  console.log(`      vault    ${explorerAddress(created.vault.toBase58(), config.cluster)}`);
  await checkpoint();
  accounts = campaignAccounts((await fetchCampaign(program, campaign))!, tokenProgram);
  await rejected("create the same campaign ID again", null, (await createCampaignIx(program, createParams)).ix, brand);

  // --- 2. Gated flat fee: silence pays -----------------------------------------
  console.log("\n2. Go-live fee (gated flat) — the brand stays silent, so it pays");
  await rejected("brand tries to file a claim (wrong signer)", "NotCreator", (await submit(brand, 0, 1, 1n, "x")).ix, brand);
  const gate = await submit(creator, 0, 1, 1n, "https://example.com/video-went-live");
  await ok("creator claims the go-live fee (term 0, period 1)", gate.ix, creator);
  const gateSubmittedAt = await getChainTime(connection);
  await rejected(
    "finalize before the challenge window closes",
    "ChallengeWindowOpen",
    await finalizeClaimIx(program, accounts, gate.claim, creator.publicKey),
    creator,
  );
  await rejected(
    "REPEATED REQUEST: same claim again",
    "ClaimAlreadyExists",
    (await submit(creator, 0, 1, 1n, "https://example.com/video-went-live")).ix,
    creator,
  );
  await waitUntil(gateSubmittedAt + windowSecs + 1, "challenge window to close");
  await rejected(
    "brand challenges after the window",
    "ChallengeWindowClosed",
    await challengeClaimIx(program, campaign, gate.claim, brand.publicKey),
    brand,
  );
  await ok("finalize — 500 released to the creator", await finalizeClaimIx(program, accounts, gate.claim, creator.publicKey), creator);
  await checkpoint();
  await rejected(
    "REPEATED REQUEST: replay the paid claim",
    "ClaimAlreadyExists",
    (await submit(creator, 0, 1, 1n, "replay")).ix,
    creator,
  );
  await rejected(
    "claim the go-live fee again under a new period",
    "TermAlreadyPaid",
    (await submit(creator, 0, 2, 1n, "again")).ix,
    creator,
  );

  // --- 3. Threshold bonus: challenged, arbiter approves -------------------------
  console.log("\n3. Views bonus (threshold) — challenged, then approved by the arbiter");
  await rejected(
    "FAILED PAYMENT: claim with 80,000 views (needs 100,000)",
    "ConditionNotMet",
    (await submit(creator, 1, 1, 80_000n, "80k views")).ix,
    creator,
  );
  const views = await submit(creator, 1, 1, 120_000n, "https://example.com/analytics-120k");
  await ok("creator claims the bonus with 120,000 views (term 1, period 1)", views.ix, creator);
  await ok("brand challenges the claim — funds stay locked", await challengeClaimIx(program, campaign, views.claim, brand.publicKey), brand);
  await checkpoint();
  await rejected(
    "brand tries to rule on its own challenge (wrong signer)",
    "NotArbiter",
    await resolveClaimIx(program, accounts, views.claim, brand.publicKey, false),
    brand,
  );
  await rejected(
    "finalize a challenged claim",
    "ClaimNotPending",
    await finalizeClaimIx(program, accounts, views.claim, creator.publicKey),
    creator,
  );
  await ok("arbiter approves — 300 released", await resolveClaimIx(program, accounts, views.claim, arbiter.publicKey, true), arbiter);
  await checkpoint();

  // --- 4. Per-unit: cumulative, capped, one rejected -----------------------------
  console.log("\n4. Signups (per unit) — cumulative claims, one rejected by the arbiter");
  const signups1 = await submit(creator, 2, 1, 100n, "100 signups");
  await ok("creator claims 100 signups → 200 (term 2, period 1)", signups1.ix, creator);
  const signups1At = await getChainTime(connection);
  await rejected(
    "second claim on the same term while one is unresolved",
    "TermHasPendingClaim",
    (await submit(creator, 2, 2, 150n, "150 signups")).ix,
    creator,
  );
  await waitUntil(signups1At + windowSecs + 1, "challenge window to close");
  await ok("finalize — 200 released", await finalizeClaimIx(program, accounts, signups1.claim, creator.publicKey), creator);
  await checkpoint();

  const inflated = await submit(creator, 2, 2, 1000n, "1000 signups (disputed)");
  await ok("creator claims 1,000 signups → capped at 400 total, 200 new (period 2)", inflated.ix, creator);
  await ok("brand challenges", await challengeClaimIx(program, campaign, inflated.claim, brand.publicKey), brand);
  await ok("arbiter rejects — nothing is paid", await resolveClaimIx(program, accounts, inflated.claim, arbiter.publicKey, false), arbiter);
  await checkpoint();

  const signups3 = await submit(creator, 2, 3, 150n, "150 signups");
  await ok("creator claims 150 signups cumulative → 100 new (period 3)", signups3.ix, creator);
  const signups3At = await getChainTime(connection);
  await waitUntil(signups3At + windowSecs + 1, "challenge window to close");
  await ok("finalize — 100 released", await finalizeClaimIx(program, accounts, signups3.claim, creator.publicKey), creator);
  await checkpoint();

  // --- 5. Close and refund -------------------------------------------------------
  console.log("\n5. Campaign end — unearned escrow goes back to the brand");
  await rejected("close before the deadline", "DeadlineNotReached", await closeCampaignIx(program, accounts, brand.publicKey), brand);

  let lastPending: { claim: PublicKey; at: number } | null = null;
  if ((await getChainTime(connection)) < deadline - 10) {
    const late = await submit(creator, 2, 4, 175n, "175 signups");
    await ok("creator claims 175 signups cumulative → 50 new (period 4)", late.ix, creator);
    lastPending = { claim: late.claim, at: await getChainTime(connection) };
  } else {
    console.log("  (skipping the close-with-pending case: the deadline is too close — raise DEMO_DEADLINE_SECS)");
  }

  await waitUntil(Math.max(deadline, lastPending ? lastPending.at + windowSecs + 1 : 0) + 1, "campaign deadline");
  await rejected("creator files a claim after the deadline", "DeadlinePassed", (await submit(creator, 2, 5, 200n, "late")).ix, creator);
  if (lastPending) {
    await rejected("close while a claim is unresolved", "PendingClaimsExist", await closeCampaignIx(program, accounts, brand.publicKey), brand);
    await ok("finalize the last claim — 50 released", await finalizeClaimIx(program, accounts, lastPending.claim, creator.publicKey), creator);
    await checkpoint();
  }
  await rejected("creator tries to close the campaign (wrong signer)", "NotBrand", await closeCampaignIx(program, accounts, creator.publicKey), creator);
  await ok("brand closes the campaign — remainder refunded", await closeCampaignIx(program, accounts, brand.publicKey), brand);
  await checkpoint();
  await rejected("claim after close", "CampaignClosed", (await submit(creator, 2, 6, 200n, "after close")).ix, creator);
  await rejected("close twice", "CampaignClosed", await closeCampaignIx(program, accounts, brand.publicKey), brand);

  // --- Summary -------------------------------------------------------------------
  const finalState = (await fetchCampaign(program, campaign))!;
  const brandEnd = await getTokenBalance(connection, brandToken);
  const creatorEnd = await getTokenBalance(connection, creatorToken);
  const creatorGain = creatorEnd - creatorStart;
  const brandSpent = brandStart - brandEnd;

  console.log("\nResult");
  console.log(`  escrowed        ${show(finalState.totalFunded)}`);
  console.log(`  paid to creator ${show(finalState.totalPaid)}  (creator wallet +${show(creatorGain)})`);
  console.log(`  refunded        ${show(finalState.totalRefunded)}  (brand wallet -${show(brandSpent)} net)`);
  if (creatorGain === BigInt(finalState.totalPaid) && brandSpent === BigInt(finalState.totalPaid)) {
    console.log("  ✔ balances reconcile: the brand paid exactly what the creator earned");
  } else {
    console.log("  ! wallet balances moved by a different amount than this campaign paid —");
    console.log("    expected only if these wallets were used elsewhere (e.g. the web app) during the run");
  }

  const onDevnet = config.cluster === "devnet";
  const proof = [
    `# ${onDevnet ? "Devnet proof" : `Demo run on ${config.cluster} (not devnet)`} — ${new Date().toISOString()}`,
    "",
    ...(onDevnet
      ? []
      : [`These links only open while the validator at ${config.rpcUrl} is running on this machine.`, ""]),
    `- Program: ${explorerAddress(programId.toBase58(), config.cluster)}`,
    `- Campaign: ${explorerAddress(campaign.toBase58(), config.cluster)}`,
    `- Vault: ${explorerAddress(finalState.vault, config.cluster)}`,
    "",
    "| # | Step | Outcome | Transaction |",
    "|---|------|---------|-------------|",
    ...records.map(
      (r, i) =>
        `| ${i + 1} | ${r.label} | ${r.outcome === "ok" ? "confirmed" : `rejected — ${r.note ?? ""}`} | ${r.url ? `[Explorer](${r.url})` : "not sent"} |`,
    ),
    "",
  ].join("\n");
  const proofName = onDevnet ? "demo-proof.md" : `demo-proof.${config.cluster}.md`;
  fs.writeFileSync(path.join(config.root, proofName), proof);
  console.log(
    onDevnet
      ? `\nWrote ${records.length} transaction links to ${proofName} — paste the ones you want into the README's "Devnet proof" section.`
      : `\nWrote ${records.length} transaction links to ${proofName}. They are ${config.cluster} links, not devnet proof.`,
  );
}

main().catch((cause) => {
  console.error(`\nDemo stopped: ${(cause as Error).message ?? cause}`);
  process.exit(1);
});
