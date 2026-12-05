/**
 * Offline consistency check — no network, no keys, no deployed program needed.
 *
 *   npm run selfcheck
 *
 * Confirms that the IDL in app/src/lib/unchased/idl/ and the TypeScript client agree:
 * instruction discriminators and account lists, account layouts, the error table, and
 * the payout preview maths. Run it after `npm run idl:sync` to confirm the IDL that
 * `anchor build` generated still matches what the client sends.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { BN } from "@coral-xyz/anchor";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";

import {
  IDL_ADDRESS,
  campaignPda,
  challengeClaimIx,
  claimPda,
  closeCampaignIx,
  createCampaignIx,
  decodeCampaign,
  decodeClaim,
  finalizeClaimIx,
  getProgram,
  resolveClaimIx,
  submitClaimIx,
  vaultPda,
  type CampaignAccounts,
} from "../app/src/lib/unchased/client";
import { ERROR_CODE_BASE, ERROR_NAMES, describeFailure } from "../app/src/lib/unchased/errors";
import { estimatePayout, formatUnits, parseUnits } from "../app/src/lib/unchased/format";
import idl from "../app/src/lib/unchased/idl/unchased.json";
import type { TermView } from "../app/src/lib/unchased/types";

/* eslint-disable @typescript-eslint/no-explicit-any */

const discriminator = (preimage: string) => [...createHash("sha256").update(preimage).digest().subarray(0, 8)];
let checks = 0;
const check = (label: string, fn: () => void | Promise<void>) =>
  Promise.resolve(fn()).then(() => {
    checks++;
    console.log(`  ✔ ${label}`);
  });

async function main(): Promise<void> {
  const programId = new PublicKey(IDL_ADDRESS);
  const program = getProgram(new Connection("http://127.0.0.1:8899"), programId); // never contacted
  const [brand, creator, arbiter, mint] = [1, 2, 3, 4].map(() => Keypair.generate().publicKey);
  const campaign = campaignPda(programId, brand, 42n);
  const accounts: CampaignAccounts = {
    address: campaign,
    brand,
    creator,
    arbiter,
    mint,
    vault: vaultPda(programId, campaign),
    tokenProgram: TOKEN_PROGRAM_ID,
  };
  const claim = claimPda(programId, campaign, 2, 7);

  console.log("Instructions");
  const expectIx = (name: string, ix: TransactionInstruction, accountCount: number, signer: PublicKey) => {
    assert.deepEqual([...ix.data.subarray(0, 8)], discriminator(`global:${name}`), `${name}: discriminator`);
    assert.equal(ix.keys.length, accountCount, `${name}: account count`);
    assert.ok(ix.programId.equals(programId), `${name}: program id`);
    assert.deepEqual(
      ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()),
      [signer.toBase58()],
      `${name}: exactly one signer`,
    );
    const decoded = (program.coder.instruction as any).decode(ix.data);
    assert.ok(decoded, `${name}: instruction data decodes`);
    return decoded as { name: string; data: any };
  };

  await check("create_campaign", async () => {
    const built = await createCampaignIx(program, {
      brand,
      creator,
      arbiter,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      campaignId: 42n,
      terms: [
        { type: "gatedFlat", amount: "500000000" },
        { type: "thresholdBonus", threshold: "100000", amount: "300000000" },
        { type: "perUnit", rate: "2000000", cap: "400000000" },
      ],
      challengeWindowSecs: 60,
      deadline: 1_900_000_000,
    });
    const decoded = expectIx("create_campaign", built.ix, 9, brand);
    assert.equal(decoded.name, "createCampaign");
    assert.equal(decoded.data.campaignId.toString(), "42");
    assert.equal(decoded.data.terms.length, 3);
    assert.equal(decoded.data.terms[2].perUnit.cap.toString(), "400000000");
    assert.ok(built.campaign.equals(campaign));
  });

  await check("submit_claim", async () => {
    const built = await submitClaimIx(program, campaign, creator, {
      termIndex: 2,
      period: 7,
      claimedValue: 18446744073709551615n,
      evidenceHash: createHash("sha256").update("evidence").digest(),
    });
    const decoded = expectIx("submit_claim", built.ix, 4, creator);
    assert.equal(decoded.data.termIndex, 2);
    assert.equal(decoded.data.period, 7);
    assert.equal(decoded.data.claimedValue.toString(), "18446744073709551615");
    assert.equal(decoded.data.evidenceHash.length, 32);
    assert.ok(built.claim.equals(claim));
  });

  await check("challenge_claim", async () => {
    expectIx("challenge_claim", await challengeClaimIx(program, campaign, claim, brand), 3, brand);
  });
  await check("resolve_claim", async () => {
    const decoded = expectIx("resolve_claim", await resolveClaimIx(program, accounts, claim, arbiter, true), 10, arbiter);
    assert.equal(decoded.data.approve, true);
  });
  await check("finalize_claim", async () => {
    expectIx("finalize_claim", await finalizeClaimIx(program, accounts, claim, creator), 10, creator);
  });
  await check("close_campaign", async () => {
    expectIx("close_campaign", await closeCampaignIx(program, accounts, brand), 8, brand);
  });

  console.log("Accounts");
  await check("Campaign encodes, decodes and fits its allocated space", async () => {
    const raw = {
      brand,
      creator,
      arbiter,
      mint,
      vault: accounts.vault,
      campaignId: new BN(42),
      challengeWindowSecs: new BN(60),
      deadline: new BN(1_900_000_000),
      totalFunded: new BN("1200000000"),
      totalPaid: new BN("500000000"),
      totalRefunded: new BN(0),
      status: { active: {} },
      bump: 255,
      vaultBump: 254,
      terms: [0, 1, 2, 3].map(() => ({
        kind: { thresholdBonus: { threshold: new BN(1), amount: new BN("18446744073709551615") } },
        paid: new BN(0),
        hasPending: true,
      })),
    };
    const bytes: Buffer = await (program.coder.accounts as any).encode("campaign", raw);
    assert.deepEqual([...bytes.subarray(0, 8)], discriminator("account:Campaign"));
    // Must match Campaign::SPACE in lib.rs with the maximum of 4 terms of the largest kind.
    assert.equal(bytes.length, 8 + 32 * 5 + 8 * 6 + 3 + 4 + 4 * 26);
    const view = decodeCampaign(campaign, (program.coder.accounts as any).decode("campaign", bytes));
    assert.equal(view.status, "active");
    assert.equal(view.terms.length, 4);
    assert.equal(view.terms[0].max, "18446744073709551615");
    assert.equal(view.totalFunded, "1200000000");
    // The brand filter used by the app reads the first field after the discriminator.
    assert.ok(new PublicKey(bytes.subarray(8, 40)).equals(brand));
  });

  await check("Claim encodes, decodes and fits its allocated space", async () => {
    const raw = {
      campaign,
      termIndex: 2,
      period: 7,
      claimedValue: new BN(100),
      payout: new BN("200000000"),
      evidenceHash: [...createHash("sha256").update("evidence").digest()],
      submittedAt: new BN(1_800_000_000),
      resolvedAt: new BN(0),
      status: { challenged: {} },
      bump: 253,
    };
    const bytes: Buffer = await (program.coder.accounts as any).encode("claim", raw);
    assert.deepEqual([...bytes.subarray(0, 8)], discriminator("account:Claim"));
    assert.equal(bytes.length, 8 + 32 + 1 + 4 + 8 + 8 + 32 + 8 + 8 + 1 + 1); // Claim::SPACE
    const view = decodeClaim(claim, (program.coder.accounts as any).decode("claim", bytes), 60);
    assert.equal(view.status, "challenged");
    assert.equal(view.windowEndsAt, 1_800_000_060);
    assert.ok(new PublicKey(bytes.subarray(8, 40)).equals(campaign));
  });

  console.log("Errors");
  await check("IDL error table matches the client's error names and codes", () => {
    const errors = (idl as any).errors as { code: number; name: string }[];
    assert.equal(errors.length, ERROR_NAMES.length);
    errors.forEach((error, i) => {
      assert.equal(error.code, ERROR_CODE_BASE + i);
      assert.equal(error.name, ERROR_NAMES[i]);
    });
  });
  await check("program rejections are translated into readable messages", () => {
    const duplicate = describeFailure(
      [
        "Program log: Instruction: SubmitClaim",
        "Program log: AnchorError thrown in programs/unchased/src/lib.rs:150. Error Code: ClaimAlreadyExists. Error Number: 6013. Error Message: A claim already exists for this term and period.",
      ],
      { InstructionError: [1, { Custom: 6013 }] },
    );
    assert.equal(duplicate.name, "ClaimAlreadyExists");
    assert.equal(duplicate.code, 6013);
    assert.match(duplicate.message, /duplicate blocked/);

    const wrongSigner = describeFailure(
      ["Program log: AnchorError caused by account: campaign. Error Code: NotArbiter. Error Number: 6009. Error Message: Only the campaign's arbiter can do this."],
      { InstructionError: [1, { Custom: 6009 }] },
    );
    assert.equal(wrongSigner.name, "NotArbiter");

    const bareCode = describeFailure([], { InstructionError: [1, { Custom: 6021 }] });
    assert.equal(bareCode.name, "ChallengeWindowOpen");
  });

  console.log("Payout preview");
  await check("mirrors the on-chain rules", () => {
    const term = (kind: TermView["kind"], paid = "0"): TermView => ({ index: 0, kind, max: "0", paid, hasPending: false });
    assert.equal(estimatePayout(term({ type: "gatedFlat", amount: "500" }), 1n).payout, 500n);
    assert.equal(estimatePayout(term({ type: "gatedFlat", amount: "500" }), 0n).payout, 0n);
    assert.equal(estimatePayout(term({ type: "gatedFlat", amount: "500" }, "500"), 1n).payout, 0n);
    assert.equal(estimatePayout(term({ type: "thresholdBonus", threshold: "100", amount: "300" }), 99n).payout, 0n);
    assert.equal(estimatePayout(term({ type: "thresholdBonus", threshold: "100", amount: "300" }), 100n).payout, 300n);
    assert.equal(estimatePayout(term({ type: "perUnit", rate: "2", cap: "400" }), 100n).payout, 200n);
    assert.equal(estimatePayout(term({ type: "perUnit", rate: "2", cap: "400" }, "200"), 150n).payout, 100n);
    assert.equal(estimatePayout(term({ type: "perUnit", rate: "2", cap: "400" }, "200"), 18446744073709551615n).payout, 200n);
    assert.equal(estimatePayout(term({ type: "perUnit", rate: "2", cap: "400" }, "400"), 1000n).payout, 0n);
  });
  await check("amount parsing and formatting round-trip", () => {
    assert.equal(parseUnits("1,234.5", 6), 1_234_500_000n);
    assert.equal(formatUnits(1_234_500_000n, 6), "1,234.5");
    assert.equal(formatUnits("0", 6), "0");
    assert.throws(() => parseUnits("1.2345678", 6));
    assert.throws(() => parseUnits("-1", 6));
    assert.throws(() => parseUnits("abc", 6));
  });

  console.log(`\nAll ${checks} checks passed.`);
}

main().catch((cause) => {
  console.error(`\nSelf-check FAILED: ${(cause as Error).message ?? cause}`);
  process.exit(1);
});
