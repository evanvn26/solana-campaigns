/**
 * Unchased program tests. Run with `anchor test` (local validator).
 *
 * Covers the happy path for all three term types and every invariant in BRIEF.md:
 * vault accounting, per-term caps, replay protection, challenge-window timing,
 * closing rules, role checks and checked arithmetic.
 *
 * Timing uses the cluster's Clock sysvar (what the program sees), not wall-clock time.
 * Tests that must act *inside* a window use a long window; tests that must act *after*
 * one use a 2–3 second window and wait for the on-chain clock to pass it.
 */

import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { assert } from "chai";

/* eslint-disable @typescript-eslint/no-explicit-any */

const U64_MAX = new BN("18446744073709551615");
const UNIT = new BN(1_000_000); // 6 decimals
const tokens = (n: number) => new BN(n).mul(UNIT);
const EVIDENCE = Array.from(Buffer.alloc(32, 7));

const gatedFlat = (amount: BN) => ({ gatedFlat: { amount } });
const thresholdBonus = (threshold: BN | number, amount: BN) => ({
  thresholdBonus: { threshold: new BN(threshold), amount },
});
const perUnit = (rate: BN, cap: BN) => ({ perUnit: { rate, cap } });

interface TestCampaign {
  campaign: PublicKey;
  vault: PublicKey;
  deadline: number;
  brand: Keypair;
}

describe("unchased", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const program = anchor.workspace.unchased as Program<any>;
  const payer = (provider.wallet as anchor.Wallet).payer;

  const brand = Keypair.generate();
  const creator = Keypair.generate();
  const arbiter = Keypair.generate();
  const stranger = Keypair.generate();
  const poorBrand = Keypair.generate();

  let mint: PublicKey;
  let brandToken: PublicKey;
  let creatorToken: PublicKey;
  let nextCampaignId = Date.now();

  // --- helpers ---------------------------------------------------------------

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** The on-chain clock, exactly as the program reads it. */
  async function chainNow(): Promise<number> {
    const info = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
    return Number(info!.data.readBigInt64LE(32));
  }

  async function waitUntilChainTime(target: number): Promise<void> {
    while ((await chainNow()) < target) {
      await sleep(400);
    }
  }

  async function tokenBalance(account: PublicKey): Promise<bigint> {
    try {
      return (await getAccount(connection, account)).amount;
    } catch {
      return 0n;
    }
  }

  function claimAddress(campaign: PublicKey, termIndex: number, period: number): PublicKey {
    const periodBytes = Buffer.alloc(4);
    periodBytes.writeUInt32LE(period);
    return PublicKey.findProgramAddressSync(
      [Buffer.from("claim"), campaign.toBuffer(), Buffer.from([termIndex]), periodBytes],
      program.programId,
    )[0];
  }

  async function createCampaign(opts: {
    terms: any[];
    windowSecs?: number;
    deadlineIn?: number;
    deadline?: number;
    brandKp?: Keypair;
    arbiterKey?: PublicKey;
  }): Promise<TestCampaign> {
    const brandKp = opts.brandKp ?? brand;
    const id = new BN(nextCampaignId++);
    const campaign = PublicKey.findProgramAddressSync(
      [Buffer.from("campaign"), brandKp.publicKey.toBuffer(), id.toArrayLike(Buffer, "le", 8)],
      program.programId,
    )[0];
    const vault = PublicKey.findProgramAddressSync([Buffer.from("vault"), campaign.toBuffer()], program.programId)[0];
    const deadline = opts.deadline ?? (await chainNow()) + (opts.deadlineIn ?? 3600);

    await program.methods
      .createCampaign(id, opts.terms, new BN(opts.windowSecs ?? 3600), new BN(deadline))
      .accountsStrict({
        brand: brandKp.publicKey,
        creator: creator.publicKey,
        arbiter: opts.arbiterKey ?? arbiter.publicKey,
        mint,
        campaign,
        vault,
        brandToken: getAssociatedTokenAddressSync(mint, brandKp.publicKey),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([brandKp])
      .rpc();

    return { campaign, vault, deadline, brand: brandKp };
  }

  async function submit(
    c: TestCampaign,
    termIndex: number,
    period: number,
    value: BN | number,
    signer: Keypair = creator,
  ): Promise<PublicKey> {
    const claim = claimAddress(c.campaign, termIndex, period);
    await program.methods
      .submitClaim(termIndex, period, new BN(value), EVIDENCE)
      .accountsStrict({
        creator: signer.publicKey,
        campaign: c.campaign,
        claim,
        systemProgram: SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
    return claim;
  }

  async function challenge(c: TestCampaign, claim: PublicKey, signer: Keypair = brand): Promise<void> {
    await program.methods
      .challengeClaim()
      .accountsStrict({ brand: signer.publicKey, campaign: c.campaign, claim })
      .signers([signer])
      .rpc();
  }

  function payoutAccounts(c: TestCampaign, claim: PublicKey, vault: PublicKey = c.vault) {
    return {
      campaign: c.campaign,
      claim,
      vault,
      mint,
      creator: creator.publicKey,
      creatorToken,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
  }

  async function resolve(c: TestCampaign, claim: PublicKey, approve: boolean, signer: Keypair = arbiter): Promise<void> {
    await program.methods
      .resolveClaim(approve)
      .accountsStrict({ arbiter: signer.publicKey, ...payoutAccounts(c, claim) })
      .signers([signer])
      .rpc();
  }

  async function finalize(c: TestCampaign, claim: PublicKey, signer: Keypair = stranger, vault?: PublicKey): Promise<void> {
    await program.methods
      .finalizeClaim()
      .accountsStrict({ payer: signer.publicKey, ...payoutAccounts(c, claim, vault) })
      .signers([signer])
      .rpc();
  }

  async function close(c: TestCampaign, signer: Keypair = c.brand): Promise<void> {
    await program.methods
      .closeCampaign()
      .accountsStrict({
        brand: signer.publicKey,
        campaign: c.campaign,
        vault: c.vault,
        mint,
        brandToken: getAssociatedTokenAddressSync(mint, signer.publicKey),
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
  }

  const fetchCampaign = (c: TestCampaign): Promise<any> => (program.account as any).campaign.fetch(c.campaign);
  const fetchClaim = (claim: PublicKey): Promise<any> => (program.account as any).claim.fetch(claim);
  const statusOf = (account: any): string => Object.keys(account.status)[0];

  /** Invariant: vault balance == total_funded - total_paid while the campaign is Active. */
  async function assertVaultInvariant(c: TestCampaign): Promise<void> {
    const state = await fetchCampaign(c);
    assert.equal(statusOf(state), "active");
    const expected = state.totalFunded.sub(state.totalPaid);
    assert.equal((await tokenBalance(c.vault)).toString(), expected.toString(), "vault == total_funded - total_paid");
    // Invariant: no term is ever paid more than its maximum.
    for (const term of state.terms) {
      const kind = term.kind.gatedFlat ?? term.kind.thresholdBonus ?? term.kind.perUnit;
      const max: BN = kind.amount ?? kind.cap;
      assert.isTrue(term.paid.lte(max), "term.paid <= term max");
    }
  }

  /** Asserts the promise rejects with one of the named program errors. */
  async function expectError(promise: Promise<unknown>, ...names: string[]): Promise<void> {
    let failure: any;
    try {
      await promise;
    } catch (e) {
      failure = e;
    }
    if (!failure) {
      assert.fail(`expected ${names.join(" or ")}, but the transaction succeeded`);
    }
    const code: string | undefined = failure?.error?.errorCode?.code;
    const logs: string[] = failure?.logs ?? failure?.transactionLogs ?? [];
    const text = `${code ?? ""} ${failure?.message ?? ""} ${logs.join("\n")}`;
    assert.isTrue(
      names.some((name) => code === name || text.includes(name)),
      `expected ${names.join(" or ")}, got: ${text.slice(0, 600)}`,
    );
  }

  // --- setup -----------------------------------------------------------------

  before(async () => {
    const fund = new Transaction();
    for (const kp of [brand, creator, arbiter, stranger, poorBrand]) {
      fund.add(
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: kp.publicKey, lamports: 2 * LAMPORTS_PER_SOL }),
      );
    }
    await provider.sendAndConfirm(fund);

    mint = await createMint(connection, payer, payer.publicKey, null, 6);
    brandToken = (await getOrCreateAssociatedTokenAccount(connection, payer, mint, brand.publicKey)).address;
    await mintTo(connection, payer, mint, brandToken, payer, BigInt(tokens(1_000_000).toString()));
    // A brand wallet that holds only 10 tokens, for the insufficient-funds case.
    const poorToken = (await getOrCreateAssociatedTokenAccount(connection, payer, mint, poorBrand.publicKey)).address;
    await mintTo(connection, payer, mint, poorToken, payer, BigInt(tokens(10).toString()));

    creatorToken = getAssociatedTokenAddressSync(mint, creator.publicKey);
  });

  // --- happy paths -----------------------------------------------------------

  describe("happy paths", () => {
    it("GatedFlat: escrows exactly the max payout, and silence pays after the window", async () => {
      const brandBefore = await tokenBalance(brandToken);
      const terms = [gatedFlat(tokens(500)), thresholdBonus(100_000, tokens(300)), perUnit(tokens(2), tokens(400))];
      const c = await createCampaign({ terms, windowSecs: 2 });

      // Max payout = 500 + 300 + 400, moved from the brand into the vault.
      const maxPayout = tokens(1200);
      const state = await fetchCampaign(c);
      assert.equal(state.totalFunded.toString(), maxPayout.toString());
      assert.equal(state.totalPaid.toString(), "0");
      assert.equal((await tokenBalance(c.vault)).toString(), maxPayout.toString());
      assert.equal((brandBefore - (await tokenBalance(brandToken))).toString(), maxPayout.toString());
      assert.equal(state.brand.toBase58(), brand.publicKey.toBase58());
      assert.equal(state.creator.toBase58(), creator.publicKey.toBase58());
      assert.equal(state.arbiter.toBase58(), arbiter.publicKey.toBase58());
      await assertVaultInvariant(c);

      const creatorBefore = await tokenBalance(creatorToken);
      const claim = await submit(c, 0, 1, 1);
      let claimState = await fetchClaim(claim);
      assert.equal(statusOf(claimState), "pending");
      assert.equal(claimState.payout.toString(), tokens(500).toString());
      assert.isTrue((await fetchCampaign(c)).terms[0].hasPending);
      // Nothing moves on submission.
      await assertVaultInvariant(c);
      assert.equal((await tokenBalance(creatorToken)).toString(), creatorBefore.toString());

      await waitUntilChainTime(claimState.submittedAt.toNumber() + 2);
      await finalize(c, claim, stranger); // anyone can finalize

      claimState = await fetchClaim(claim);
      assert.equal(statusOf(claimState), "paid");
      const after = await fetchCampaign(c);
      assert.equal(after.terms[0].paid.toString(), tokens(500).toString());
      assert.isFalse(after.terms[0].hasPending);
      assert.equal(after.totalPaid.toString(), tokens(500).toString());
      assert.equal(((await tokenBalance(creatorToken)) - creatorBefore).toString(), tokens(500).toString());
      await assertVaultInvariant(c);

      // A gated term pays once only.
      await expectError(submit(c, 0, 2, 1), "TermAlreadyPaid");
    });

    it("ThresholdBonus: below threshold is refused; a challenged claim approved by the arbiter pays", async () => {
      const c = await createCampaign({ terms: [thresholdBonus(100_000, tokens(300))] });

      await expectError(submit(c, 0, 1, 99_999), "ConditionNotMet");

      const creatorBefore = await tokenBalance(creatorToken);
      const claim = await submit(c, 0, 1, 100_000);
      await challenge(c, claim);
      assert.equal(statusOf(await fetchClaim(claim)), "challenged");
      // Funds stay locked while challenged.
      await assertVaultInvariant(c);
      assert.equal((await tokenBalance(creatorToken)).toString(), creatorBefore.toString());

      await resolve(c, claim, true);
      assert.equal(statusOf(await fetchClaim(claim)), "paid");
      const state = await fetchCampaign(c);
      assert.equal(state.terms[0].paid.toString(), tokens(300).toString());
      assert.isFalse(state.terms[0].hasPending);
      assert.equal(((await tokenBalance(creatorToken)) - creatorBefore).toString(), tokens(300).toString());
      await assertVaultInvariant(c);
    });

    it("PerUnit: cumulative claims pay only the difference and never exceed the cap", async () => {
      const c = await createCampaign({ terms: [perUnit(tokens(2), tokens(400))], windowSecs: 2 });
      const creatorBefore = await tokenBalance(creatorToken);

      const payClaim = async (period: number, cumulativeValue: number): Promise<BN> => {
        const claim = await submit(c, 0, period, cumulativeValue);
        const claimState = await fetchClaim(claim);
        await waitUntilChainTime(claimState.submittedAt.toNumber() + 2);
        await finalize(c, claim);
        await assertVaultInvariant(c);
        return claimState.payout;
      };

      // 100 units * 2 = 200
      assert.equal((await payClaim(1, 100)).toString(), tokens(200).toString());
      // 150 units * 2 = 300 earned, 200 already paid -> 100
      assert.equal((await payClaim(2, 150)).toString(), tokens(100).toString());
      // A lower or equal cumulative value earns nothing new.
      await expectError(submit(c, 0, 3, 150), "NothingToPay");
      await expectError(submit(c, 0, 3, 10), "NothingToPay");
      // Over the cap: 10,000 units would be 20,000 but only the remaining 100 is paid.
      assert.equal((await payClaim(3, 10_000)).toString(), tokens(100).toString());

      const state = await fetchCampaign(c);
      assert.equal(state.terms[0].paid.toString(), tokens(400).toString(), "paid == cap");
      assert.equal(state.totalPaid.toString(), tokens(400).toString());
      assert.equal(((await tokenBalance(creatorToken)) - creatorBefore).toString(), tokens(400).toString());
      assert.equal((await tokenBalance(c.vault)).toString(), "0");

      // Cap reached: nothing more can ever be claimed on this term.
      await expectError(submit(c, 0, 4, 1_000_000), "NothingToPay");
    });
  });

  // --- replay protection -----------------------------------------------------

  describe("replay protection", () => {
    it("the same (campaign, term, period) can never be claimed twice", async () => {
      const c = await createCampaign({ terms: [perUnit(tokens(1), tokens(1000))], windowSecs: 2 });

      const claim = await submit(c, 0, 1, 100);
      // Replay while pending.
      await expectError(submit(c, 0, 1, 100), "ClaimAlreadyExists");
      await expectError(submit(c, 0, 1, 500), "ClaimAlreadyExists");

      const claimState = await fetchClaim(claim);
      await waitUntilChainTime(claimState.submittedAt.toNumber() + 2);
      await finalize(c, claim);
      const paidOnce = await tokenBalance(creatorToken);

      // Replay after payment: still blocked, and the original claim is untouched.
      await expectError(submit(c, 0, 1, 500), "ClaimAlreadyExists");
      // A paid claim cannot be finalized again.
      await expectError(finalize(c, claim), "ClaimNotPending");
      assert.equal((await tokenBalance(creatorToken)).toString(), paidOnce.toString(), "no double pay");
      const again = await fetchClaim(claim);
      assert.equal(statusOf(again), "paid");
      assert.equal(again.claimedValue.toString(), "100");
      await assertVaultInvariant(c);

      // Replay after rejection is blocked too.
      const second = await submit(c, 0, 2, 300);
      await challenge(c, second);
      await resolve(c, second, false);
      await expectError(submit(c, 0, 2, 300), "ClaimAlreadyExists");
    });

    it("a term carries only one unresolved claim at a time", async () => {
      const c = await createCampaign({
        terms: [perUnit(tokens(1), tokens(1000)), gatedFlat(tokens(50))],
      });
      const first = await submit(c, 0, 1, 100);
      await expectError(submit(c, 0, 2, 200), "TermHasPendingClaim");
      // Still blocked while challenged.
      await challenge(c, first);
      await expectError(submit(c, 0, 2, 200), "TermHasPendingClaim");
      // Other terms are independent.
      await submit(c, 1, 1, 1);
      // Unknown term.
      await expectError(submit(c, 2, 1, 1), "InvalidTermIndex");
    });
  });

  // --- challenge window ------------------------------------------------------

  describe("challenge window", () => {
    it("no challenge after the window has closed", async () => {
      const c = await createCampaign({ terms: [gatedFlat(tokens(100))], windowSecs: 2 });
      const claim = await submit(c, 0, 1, 1);
      const claimState = await fetchClaim(claim);
      await waitUntilChainTime(claimState.submittedAt.toNumber() + 2);

      await expectError(challenge(c, claim), "ChallengeWindowClosed");
      assert.equal(statusOf(await fetchClaim(claim)), "pending");
      // Silence pays.
      await finalize(c, claim);
      assert.equal(statusOf(await fetchClaim(claim)), "paid");
      // And a paid claim cannot be challenged.
      await expectError(challenge(c, claim), "ClaimNotPending");
    });

    it("no finalize before the window has closed", async () => {
      const c = await createCampaign({ terms: [gatedFlat(tokens(100))], windowSecs: 3600 });
      const creatorBefore = await tokenBalance(creatorToken);
      const claim = await submit(c, 0, 1, 1);

      await expectError(finalize(c, claim), "ChallengeWindowOpen");
      await expectError(finalize(c, claim, creator), "ChallengeWindowOpen");
      assert.equal(statusOf(await fetchClaim(claim)), "pending");
      assert.equal((await tokenBalance(creatorToken)).toString(), creatorBefore.toString());
      await assertVaultInvariant(c);
    });

    it("no finalize on a challenged claim, even after the window; no double resolve", async () => {
      const c = await createCampaign({ terms: [gatedFlat(tokens(100))], windowSecs: 3 });
      const creatorBefore = await tokenBalance(creatorToken);
      const claim = await submit(c, 0, 1, 1);
      await challenge(c, claim);
      // Challenging twice is refused.
      await expectError(challenge(c, claim), "ClaimNotPending");

      const claimState = await fetchClaim(claim);
      await waitUntilChainTime(claimState.submittedAt.toNumber() + 3);
      await expectError(finalize(c, claim), "ClaimNotPending");
      assert.equal((await tokenBalance(creatorToken)).toString(), creatorBefore.toString());

      await resolve(c, claim, true);
      assert.equal(((await tokenBalance(creatorToken)) - creatorBefore).toString(), tokens(100).toString());
      // Already resolved: neither a second approval nor a rejection can run.
      await expectError(resolve(c, claim, true), "ClaimNotChallenged");
      await expectError(resolve(c, claim, false), "ClaimNotChallenged");
      assert.equal(((await tokenBalance(creatorToken)) - creatorBefore).toString(), tokens(100).toString());
      await assertVaultInvariant(c);
    });

    it("a rejected claim moves no funds and frees the term; the arbiter cannot rule on an unchallenged claim", async () => {
      const c = await createCampaign({ terms: [thresholdBonus(1000, tokens(250))] });
      const creatorBefore = await tokenBalance(creatorToken);
      const claim = await submit(c, 0, 1, 5000);

      // Not challenged yet: nothing to resolve.
      await expectError(resolve(c, claim, true), "ClaimNotChallenged");
      await expectError(resolve(c, claim, false), "ClaimNotChallenged");

      await challenge(c, claim);
      await resolve(c, claim, false);

      assert.equal(statusOf(await fetchClaim(claim)), "rejected");
      const state = await fetchCampaign(c);
      assert.equal(state.terms[0].paid.toString(), "0");
      assert.isFalse(state.terms[0].hasPending);
      assert.equal(state.totalPaid.toString(), "0");
      assert.equal((await tokenBalance(creatorToken)).toString(), creatorBefore.toString());
      await assertVaultInvariant(c);

      // A rejected claim can never be paid.
      await expectError(finalize(c, claim), "ClaimNotPending");
      // The creator may file again under a new period.
      await submit(c, 0, 2, 5000);
    });
  });

  // --- roles -----------------------------------------------------------------

  describe("roles", () => {
    it("only the correct role can sign each instruction", async () => {
      const c = await createCampaign({ terms: [gatedFlat(tokens(100)), gatedFlat(tokens(100))], deadlineIn: 12 });

      // submit_claim: creator only
      await expectError(submit(c, 0, 1, 1, stranger), "NotCreator");
      await expectError(submit(c, 0, 1, 1, brand), "NotCreator");
      await expectError(submit(c, 0, 1, 1, arbiter), "NotCreator");

      // challenge_claim: brand only
      const claim = await submit(c, 0, 1, 1);
      await expectError(challenge(c, claim, creator), "NotBrand");
      await expectError(challenge(c, claim, arbiter), "NotBrand");
      await expectError(challenge(c, claim, stranger), "NotBrand");
      await challenge(c, claim);

      // resolve_claim: arbiter only
      await expectError(resolve(c, claim, true, brand), "NotArbiter");
      await expectError(resolve(c, claim, true, creator), "NotArbiter");
      await expectError(resolve(c, claim, false, stranger), "NotArbiter");
      await resolve(c, claim, false);

      // close_campaign: brand only (checked after the deadline so the role check is what fails)
      await waitUntilChainTime(c.deadline);
      await expectError(close(c, creator), "NotBrand");
      await expectError(close(c, arbiter), "NotBrand");
      await expectError(close(c, stranger), "NotBrand");
      await close(c);
    });

    it("the arbiter must be a third party", async () => {
      await expectError(
        createCampaign({ terms: [gatedFlat(tokens(1))], arbiterKey: brand.publicKey }),
        "ArbiterNotNeutral",
      );
      await expectError(
        createCampaign({ terms: [gatedFlat(tokens(1))], arbiterKey: creator.publicKey }),
        "ArbiterNotNeutral",
      );
    });
  });

  // --- closing ---------------------------------------------------------------

  describe("closing", () => {
    it("cannot close before the deadline", async () => {
      const c = await createCampaign({ terms: [gatedFlat(tokens(100))] });
      await expectError(close(c), "DeadlineNotReached");
      await assertVaultInvariant(c);
    });

    it("cannot close with unresolved claims; then refunds the unearned remainder; no claims after close", async () => {
      const brandStart = await tokenBalance(brandToken);
      const c = await createCampaign({
        terms: [gatedFlat(tokens(500)), perUnit(tokens(2), tokens(400)), thresholdBonus(10, tokens(300))],
        windowSecs: 2,
        deadlineIn: 10,
      });
      // Term 0 will be paid; term 1 stays challenged for a while; term 2 is never claimed.
      const paidClaim = await submit(c, 0, 1, 1);
      const disputed = await submit(c, 1, 1, 50);
      await challenge(c, disputed);

      await waitUntilChainTime(c.deadline);

      // Pending (term 0) and challenged (term 1) claims both block closing.
      await expectError(close(c), "PendingClaimsExist");
      await finalize(c, paidClaim); // claims filed before the deadline can still settle after it
      await expectError(close(c), "PendingClaimsExist");
      await resolve(c, disputed, false);

      // New claims are refused after the deadline.
      await expectError(submit(c, 2, 1, 10), "DeadlinePassed");

      await assertVaultInvariant(c);
      await close(c);

      const state = await fetchCampaign(c);
      assert.equal(statusOf(state), "closed");
      assert.equal(state.totalPaid.toString(), tokens(500).toString());
      assert.equal(state.totalRefunded.toString(), tokens(700).toString());
      assert.equal((await tokenBalance(c.vault)).toString(), "0");
      // Brand is out of pocket only what was actually earned.
      assert.equal((brandStart - (await tokenBalance(brandToken))).toString(), tokens(500).toString());

      // Nothing works after close.
      await expectError(submit(c, 2, 1, 10), "CampaignClosed");
      await expectError(close(c), "CampaignClosed");
    });
  });

  // --- arithmetic and validation ---------------------------------------------

  describe("checked arithmetic and validation", () => {
    it("rejects a campaign whose max payout overflows u64", async () => {
      await expectError(
        createCampaign({ terms: [gatedFlat(U64_MAX), gatedFlat(new BN(1))] }),
        "MathOverflow",
      );
      await expectError(
        createCampaign({ terms: [perUnit(new BN(1), U64_MAX), thresholdBonus(1, U64_MAX)] }),
        "MathOverflow",
      );
    });

    it("a u64::MAX per-unit claim pays exactly the cap (no wrap-around)", async () => {
      const c = await createCampaign({ terms: [perUnit(tokens(2), tokens(400))], windowSecs: 2 });
      const creatorBefore = await tokenBalance(creatorToken);
      const claim = await submit(c, 0, 1, U64_MAX);
      const claimState = await fetchClaim(claim);
      assert.equal(claimState.payout.toString(), tokens(400).toString());
      await waitUntilChainTime(claimState.submittedAt.toNumber() + 2);
      await finalize(c, claim);
      assert.equal(((await tokenBalance(creatorToken)) - creatorBefore).toString(), tokens(400).toString());
      await assertVaultInvariant(c);
    });

    it("rejects invalid campaigns before any funds move", async () => {
      const brandBefore = await tokenBalance(brandToken);
      const ok = gatedFlat(tokens(1));

      await expectError(createCampaign({ terms: [] }), "InvalidTermCount");
      await expectError(createCampaign({ terms: [ok, ok, ok, ok, ok] }), "InvalidTermCount");
      await expectError(createCampaign({ terms: [gatedFlat(new BN(0))] }), "InvalidTerm");
      await expectError(createCampaign({ terms: [thresholdBonus(0, tokens(1))] }), "InvalidTerm");
      await expectError(createCampaign({ terms: [perUnit(new BN(0), tokens(1))] }), "InvalidTerm");
      await expectError(createCampaign({ terms: [perUnit(tokens(1), new BN(0))] }), "InvalidTerm");
      await expectError(createCampaign({ terms: [ok], windowSecs: 0 }), "InvalidChallengeWindow");
      await expectError(createCampaign({ terms: [ok], deadline: (await chainNow()) - 10 }), "DeadlineInPast");

      assert.equal((await tokenBalance(brandToken)).toString(), brandBefore.toString());
    });

    it("rejects a campaign the brand cannot fully fund", async () => {
      // poorBrand holds 10 tokens; the deal needs 1,000.
      await expectError(
        createCampaign({ terms: [gatedFlat(tokens(1000))], brandKp: poorBrand }),
        "InsufficientBrandFunds",
      );
      // Exactly affordable works.
      const c = await createCampaign({ terms: [gatedFlat(tokens(10))], brandKp: poorBrand });
      await assertVaultInvariant(c);
    });
  });

  // --- account substitution --------------------------------------------------

  describe("account substitution", () => {
    it("a claim or vault from another campaign is refused", async () => {
      const a = await createCampaign({ terms: [gatedFlat(tokens(100))], windowSecs: 2 });
      const b = await createCampaign({ terms: [gatedFlat(tokens(900))], windowSecs: 2 });
      const claimA = await submit(a, 0, 1, 1);
      const claimState = await fetchClaim(claimA);
      await waitUntilChainTime(claimState.submittedAt.toNumber() + 2);

      // Campaign B's accounts with campaign A's claim.
      await expectError(finalize(b, claimA), "AccountMismatch", "ConstraintSeeds");
      // Campaign A's claim paid out of campaign B's vault.
      await expectError(finalize(a, claimA, stranger, b.vault), "AccountMismatch");
      // Brand of B cannot challenge A's claim through B.
      await expectError(challenge(b, claimA), "AccountMismatch", "ConstraintSeeds");

      await finalize(a, claimA);
      await assertVaultInvariant(a);
      await assertVaultInvariant(b);
    });
  });
});
