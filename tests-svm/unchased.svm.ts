/**
 * Runs the compiled Unchased program inside an in-process Solana runtime (solana-bankrun).
 * No validator, no devnet, no SOL, no waiting: the clock is set directly.
 *
 *   npm run test:svm          (Linux or macOS; bankrun has no Windows build — use WSL)
 *
 * It executes the real program binary against the real SPL Token, Token-2022 and
 * Associated Token programs, and covers the same cases as tests/unchased.ts plus exact
 * window/deadline boundaries, Token-2022, and stray tokens sent to the vault.
 *
 * Binary used: target/deploy/unchased.so if you have built locally, otherwise the
 * committed tests-svm/fixtures/unchased.so (see fixtures/README.md).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  MINT_SIZE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { Clock, start, type BanksClient, type ProgramTestContext } from "solana-bankrun";

import {
  IDL_ADDRESS,
  challengeClaimIx,
  closeCampaignIx,
  createCampaignIx,
  decodeCampaign,
  decodeClaim,
  finalizeClaimIx,
  getProgram,
  resolveClaimIx,
  submitClaimIx,
  type CampaignAccounts,
} from "../app/src/lib/unchased/client";
import { findRepoRoot } from "../app/src/lib/unchased/config";
import { describeFailure } from "../app/src/lib/unchased/errors";
import type { CampaignView, ClaimView, FriendlyError, TermInput } from "../app/src/lib/unchased/types";

/* eslint-disable @typescript-eslint/no-explicit-any */

const U64_MAX = 18446744073709551615n;
const UNIT = 1_000_000n; // 6 decimals
const tokens = (n: number | bigint) => (BigInt(n) * UNIT).toString();
const EVIDENCE = new Uint8Array(32).fill(7);
const START_TIME = 1_800_000_000;

const gatedFlat = (amount: string): TermInput => ({ type: "gatedFlat", amount });
const thresholdBonus = (threshold: number | bigint, amount: string): TermInput => ({
  type: "thresholdBonus",
  threshold: threshold.toString(),
  amount,
});
const perUnit = (rate: string, cap: string): TermInput => ({ type: "perUnit", rate, cap });

// --- VM and program -------------------------------------------------------------

const root = findRepoRoot();
const localBuild = path.join(root, "target", "deploy", "unchased.so");
const fixture = path.join(root, "tests-svm", "fixtures", "unchased.so");
const binary = fs.existsSync(localBuild) ? localBuild : fixture;
const programId = new PublicKey(IDL_ADDRESS);

// The program handle is only used to encode instructions and decode accounts; it never connects.
const program = getProgram(new Connection("http://127.0.0.1:8899"), programId);

let context: ProgramTestContext;
let client: BanksClient;
let payer: Keypair;
let baseClock: Clock;
let currentTime = START_TIME;

const brand = Keypair.generate();
const creator = Keypair.generate();
const arbiter = Keypair.generate();
const stranger = Keypair.generate();
const poorBrand = Keypair.generate();

async function startVm(): Promise<void> {
  process.env.BPF_OUT_DIR = path.dirname(binary); // where bankrun looks for unchased.so
  process.env.RUST_LOG ??= "error"; // keep the runtime's own logging quiet
  context = await start([{ name: "unchased", programId }], []);
  client = context.banksClient;
  payer = context.payer;
  baseClock = await client.getClock();
  setTime(START_TIME);
  for (const kp of [brand, creator, arbiter, stranger, poorBrand]) {
    context.setAccount(kp.publicKey, {
      lamports: 100 * LAMPORTS_PER_SOL,
      data: new Uint8Array(0),
      owner: SystemProgram.programId,
      executable: false,
    });
  }
}

/** The on-chain clock (Clock sysvar), which only moves when a test sets it. */
const now = (): number => currentTime;
function setTime(unixSeconds: number): void {
  currentTime = unixSeconds;
  context.setClock(
    new Clock(baseClock.slot, baseClock.epochStartTimestamp, baseClock.epoch, baseClock.leaderScheduleEpoch, BigInt(unixSeconds)),
  );
}

// --- Sending ----------------------------------------------------------------------

type Outcome = { ok: true; units: bigint } | { ok: false; error: FriendlyError; logs: string[] };

const maxUnits = new Map<string, bigint>();
let sequence = 0;

async function send(instructions: TransactionInstruction[], signers: Keypair[], label?: string): Promise<Outcome> {
  const tx = new Transaction();
  // Ask for the current blockhash every time: the one from startup expires during a long run.
  tx.recentBlockhash = (await client.getLatestBlockhash())?.[0] ?? context.lastBlockhash;
  tx.feePayer = signers[0].publicKey;
  // The limit varies by one unit per transaction so that a repeated request is still a
  // distinct transaction (otherwise the runtime would drop it as already processed).
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 + sequence++ }), ...instructions);
  tx.sign(...signers);

  let result;
  try {
    result = await client.tryProcessTransaction(tx);
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, error: describeFailure([], text), logs: [text] };
  }
  const logs = result.meta?.logMessages ?? [];
  if (result.result) {
    return { ok: false, error: describeFailure(logs, result.result), logs };
  }
  const units = result.meta?.computeUnitsConsumed ?? 0n;
  if (label && units > (maxUnits.get(label) ?? 0n)) maxUnits.set(label, units);
  return { ok: true, units };
}

function mustOk(outcome: Outcome, what: string): void {
  if (!outcome.ok) {
    assert.fail(`${what} should have succeeded but failed: ${outcome.error.name ?? ""} ${outcome.error.message}\n${outcome.logs.slice(-6).join("\n")}`);
  }
}

/** The transaction must be rejected with one of the named errors. */
function mustFail(outcome: Outcome, what: string, ...names: string[]): void {
  if (outcome.ok) assert.fail(`${what} should have been rejected (${names.join(" or ")}) but SUCCEEDED`);
  const text = `${outcome.error.name ?? ""} ${outcome.error.message} ${outcome.logs.join("\n")}`;
  assert.ok(
    names.some((name) => outcome.error.name === name || text.includes(name)),
    `${what}: expected ${names.join(" or ")}, got ${outcome.error.name ?? "?"} — ${outcome.error.message}\n${outcome.logs.slice(-6).join("\n")}`,
  );
}

// --- Token helpers ------------------------------------------------------------------

interface World {
  label: string;
  tokenProgram: PublicKey;
  mint: PublicKey;
}

const ata = (world: World, owner: PublicKey) => getAssociatedTokenAddressSync(world.mint, owner, true, world.tokenProgram);

/** Token balance in base units; 0 when the account does not exist yet. */
async function tokenBalance(account: PublicKey): Promise<bigint> {
  const info = await client.getAccount(account);
  if (!info || info.data.length < 72) return 0n;
  return Buffer.from(info.data).readBigUInt64LE(64);
}

async function accountExists(address: PublicKey): Promise<boolean> {
  return (await client.getAccount(address)) !== null;
}

async function createWorld(label: string, tokenProgram: PublicKey): Promise<World> {
  const mintKp = Keypair.generate();
  const rent = await client.getRent();
  mustOk(
    await send(
      [
        SystemProgram.createAccount({
          fromPubkey: payer.publicKey,
          newAccountPubkey: mintKp.publicKey,
          space: MINT_SIZE,
          lamports: Number(rent.minimumBalance(BigInt(MINT_SIZE))),
          programId: tokenProgram,
        }),
        createInitializeMint2Instruction(mintKp.publicKey, 6, payer.publicKey, null, tokenProgram),
      ],
      [payer, mintKp],
    ),
    "create mint",
  );
  const world: World = { label, tokenProgram, mint: mintKp.publicKey };
  // Only the brands get token accounts up front. The creator's is deliberately left
  // missing so the first payout has to create it (init_if_needed).
  await mintTokens(world, brand.publicKey, BigInt(tokens(1_000_000)));
  await mintTokens(world, poorBrand.publicKey, BigInt(tokens(10))); // for the insufficient-funds case
  return world;
}

async function mintTokens(world: World, owner: PublicKey, amount: bigint): Promise<void> {
  const account = ata(world, owner);
  mustOk(
    await send(
      [
        createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, account, owner, world.mint, world.tokenProgram),
        createMintToInstruction(world.mint, account, payer.publicKey, amount, [], world.tokenProgram),
      ],
      [payer],
    ),
    "mint tokens",
  );
}

// --- Program helpers ------------------------------------------------------------------

interface TestCampaign {
  world: World;
  address: PublicKey;
  vault: PublicKey;
  deadline: number;
  brand: Keypair;
  accounts: CampaignAccounts;
}

let nextCampaignId = 1n;

interface CreateOptions {
  terms: TermInput[];
  windowSecs?: number;
  deadlineIn?: number;
  deadline?: number;
  brandKp?: Keypair;
  arbiterKey?: PublicKey;
  campaignId?: bigint;
}

async function tryCreate(world: World, opts: CreateOptions): Promise<{ outcome: Outcome; campaign: TestCampaign }> {
  const brandKp = opts.brandKp ?? brand;
  const deadline = opts.deadline ?? now() + (opts.deadlineIn ?? 3600);
  const built = await createCampaignIx(program, {
    brand: brandKp.publicKey,
    creator: creator.publicKey,
    arbiter: opts.arbiterKey ?? arbiter.publicKey,
    mint: world.mint,
    tokenProgram: world.tokenProgram,
    campaignId: opts.campaignId ?? nextCampaignId++,
    terms: opts.terms,
    challengeWindowSecs: opts.windowSecs ?? 3600,
    deadline,
  });
  const outcome = await send([built.ix], [brandKp], "create_campaign");
  const accounts: CampaignAccounts = {
    address: built.campaign,
    brand: brandKp.publicKey,
    creator: creator.publicKey,
    arbiter: opts.arbiterKey ?? arbiter.publicKey,
    mint: world.mint,
    vault: built.vault,
    tokenProgram: world.tokenProgram,
  };
  return { outcome, campaign: { world, address: built.campaign, vault: built.vault, deadline, brand: brandKp, accounts } };
}

async function create(world: World, opts: CreateOptions): Promise<TestCampaign> {
  const { outcome, campaign } = await tryCreate(world, opts);
  mustOk(outcome, "create_campaign");
  return campaign;
}

async function submit(
  c: TestCampaign,
  termIndex: number,
  period: number,
  value: number | bigint,
  signer: Keypair = creator,
): Promise<{ outcome: Outcome; claim: PublicKey }> {
  const built = await submitClaimIx(program, c.address, signer.publicKey, {
    termIndex,
    period,
    claimedValue: BigInt(value),
    evidenceHash: EVIDENCE,
  });
  return { outcome: await send([built.ix], [signer], "submit_claim"), claim: built.claim };
}

/** Submit a claim that must be accepted; returns its address. */
async function submitOk(c: TestCampaign, termIndex: number, period: number, value: number | bigint): Promise<PublicKey> {
  const { outcome, claim } = await submit(c, termIndex, period, value);
  mustOk(outcome, `submit_claim(term ${termIndex}, period ${period})`);
  return claim;
}

const challenge = async (c: TestCampaign, claim: PublicKey, signer: Keypair = c.brand) =>
  send([await challengeClaimIx(program, c.address, claim, signer.publicKey)], [signer], "challenge_claim");

const resolve = async (c: TestCampaign, claim: PublicKey, approve: boolean, signer: Keypair = arbiter, accounts = c.accounts) =>
  send([await resolveClaimIx(program, accounts, claim, signer.publicKey, approve)], [signer], "resolve_claim");

const finalize = async (c: TestCampaign, claim: PublicKey, signer: Keypair = stranger, accounts = c.accounts) =>
  send([await finalizeClaimIx(program, accounts, claim, signer.publicKey)], [signer], "finalize_claim");

const close = async (c: TestCampaign, signer: Keypair = c.brand) =>
  send([await closeCampaignIx(program, c.accounts, signer.publicKey)], [signer], "close_campaign");

async function campaignState(c: TestCampaign): Promise<CampaignView> {
  const info = await client.getAccount(c.address);
  assert.ok(info, "campaign account exists");
  return decodeCampaign(c.address, (program.coder.accounts as any).decode("campaign", Buffer.from(info.data)));
}

async function claimState(c: TestCampaign, claim: PublicKey): Promise<ClaimView> {
  const info = await client.getAccount(claim);
  assert.ok(info, "claim account exists");
  const state = await campaignState(c);
  return decodeClaim(claim, (program.coder.accounts as any).decode("claim", Buffer.from(info.data)), state.challengeWindowSecs);
}

/** Invariants: vault == total_funded - total_paid while Active; term.paid <= term max. */
async function assertInvariants(c: TestCampaign): Promise<void> {
  const state = await campaignState(c);
  assert.equal(state.status, "active");
  assert.equal(await tokenBalance(c.vault), BigInt(state.totalFunded) - BigInt(state.totalPaid), "vault == total_funded - total_paid");
  let paidSum = 0n;
  for (const term of state.terms) {
    assert.ok(BigInt(term.paid) <= BigInt(term.max), "term.paid <= term max");
    paidSum += BigInt(term.paid);
  }
  assert.equal(paidSum, BigInt(state.totalPaid), "sum(term.paid) == total_paid");
}

// --- Test runner ------------------------------------------------------------------------

interface Result {
  name: string;
  error?: Error;
}
const results: Result[] = [];

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name });
    console.log(`  ✔ ${name}`);
  } catch (cause) {
    results.push({ name, error: cause as Error });
    console.log(`  ✘ ${name}\n      ${String((cause as Error).message).split("\n").join("\n      ")}`);
  }
}

// --- The suite (run once per token program) -------------------------------------------------

async function suite(world: World): Promise<void> {
  const brandToken = ata(world, brand.publicKey);
  const creatorToken = ata(world, creator.publicKey);

  console.log(`\n${world.label} — happy paths`);

  await test("GatedFlat: escrows exactly the max payout; silence pays after the window", async () => {
    const brandBefore = (await tokenBalance(brandToken));
    const c = await create(world, {
      terms: [gatedFlat(tokens(500)), thresholdBonus(100_000, tokens(300)), perUnit(tokens(2), tokens(400))],
      windowSecs: 60,
    });
    const maxPayout = BigInt(tokens(1200));
    let state = (await campaignState(c));
    assert.equal(BigInt(state.totalFunded), maxPayout);
    assert.equal(state.totalPaid, "0");
    assert.equal((await tokenBalance(c.vault)), maxPayout);
    assert.equal(brandBefore - (await tokenBalance(brandToken)), maxPayout);
    assert.equal(state.brand, brand.publicKey.toBase58());
    assert.equal(state.creator, creator.publicKey.toBase58());
    assert.equal(state.arbiter, arbiter.publicKey.toBase58());
    assert.equal(state.vault, c.vault.toBase58());
    await assertInvariants(c);

    const creatorBefore = (await tokenBalance(creatorToken));
    assert.equal(await accountExists(creatorToken), false, "the creator has no token account before the first payout");
    const claim = await submitOk(c, 0, 1, 1);
    let claimView = (await claimState(c, claim));
    assert.equal(claimView.status, "pending");
    assert.equal(claimView.payout, tokens(500));
    assert.equal(claimView.submittedAt, now());
    assert.ok((await campaignState(c)).terms[0].hasPending);
    assert.equal((await tokenBalance(creatorToken)), creatorBefore, "nothing moves on submission");
    await assertInvariants(c);

    setTime(claimView.windowEndsAt);
    mustOk(await finalize(c, claim, stranger), "finalize by a third party");
    assert.equal(await accountExists(creatorToken), true, "the payout created the creator's token account");

    claimView = (await claimState(c, claim));
    assert.equal(claimView.status, "paid");
    state = (await campaignState(c));
    assert.equal(state.terms[0].paid, tokens(500));
    assert.equal(state.terms[0].hasPending, false);
    assert.equal(state.totalPaid, tokens(500));
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(500)));
    await assertInvariants(c);

    mustFail((await submit(c, 0, 2, 1)).outcome, "second claim on a paid gated term", "TermAlreadyPaid");
  });

  await test("ThresholdBonus: below threshold refused; challenged claim approved by the arbiter pays", async () => {
    const c = await create(world, { terms: [thresholdBonus(100_000, tokens(300))] });
    mustFail((await submit(c, 0, 1, 99_999)).outcome, "claim below threshold", "ConditionNotMet");

    const creatorBefore = (await tokenBalance(creatorToken));
    const claim = await submitOk(c, 0, 1, 100_000);
    mustOk(await challenge(c, claim), "challenge");
    assert.equal((await claimState(c, claim)).status, "challenged");
    assert.equal((await tokenBalance(creatorToken)), creatorBefore, "funds stay locked while challenged");
    await assertInvariants(c);

    mustOk(await resolve(c, claim, true), "arbiter approves");
    assert.equal((await claimState(c, claim)).status, "paid");
    const state = (await campaignState(c));
    assert.equal(state.terms[0].paid, tokens(300));
    assert.equal(state.terms[0].hasPending, false);
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(300)));
    await assertInvariants(c);
  });

  await test("PerUnit: cumulative claims pay only the difference and never exceed the cap", async () => {
    const c = await create(world, { terms: [perUnit(tokens(2), tokens(400))], windowSecs: 60 });
    const creatorBefore = (await tokenBalance(creatorToken));

    const payClaim = async (period: number, cumulative: number): Promise<string> => {
      const claim = await submitOk(c, 0, period, cumulative);
      const view = (await claimState(c, claim));
      setTime(view.windowEndsAt);
      mustOk(await finalize(c, claim), "finalize");
      await assertInvariants(c);
      return view.payout;
    };

    assert.equal(await payClaim(1, 100), tokens(200)); // 100 * 2
    assert.equal(await payClaim(2, 150), tokens(100)); // 300 earned - 200 paid
    mustFail((await submit(c, 0, 3, 150)).outcome, "same cumulative value", "NothingToPay");
    mustFail((await submit(c, 0, 3, 10)).outcome, "lower cumulative value", "NothingToPay");
    assert.equal(await payClaim(3, 10_000), tokens(100)); // 20,000 earned, capped at 400

    const state = (await campaignState(c));
    assert.equal(state.terms[0].paid, tokens(400), "paid == cap");
    assert.equal(state.totalPaid, tokens(400));
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(400)));
    assert.equal((await tokenBalance(c.vault)), 0n);
    mustFail((await submit(c, 0, 4, 1_000_000)).outcome, "claim after the cap is reached", "NothingToPay");
  });

  console.log(`\n${world.label} — replay protection`);

  await test("the same (campaign, term, period) can never be claimed twice", async () => {
    const c = await create(world, { terms: [perUnit(tokens(1), tokens(1000))], windowSecs: 60 });
    const claim = await submitOk(c, 0, 1, 100);
    mustFail((await submit(c, 0, 1, 100)).outcome, "replay while pending", "ClaimAlreadyExists");
    mustFail((await submit(c, 0, 1, 500)).outcome, "replay with a different value", "ClaimAlreadyExists");

    setTime((await claimState(c, claim)).windowEndsAt);
    mustOk(await finalize(c, claim), "finalize");
    const paidOnce = (await tokenBalance(creatorToken));

    mustFail((await submit(c, 0, 1, 500)).outcome, "replay after payment", "ClaimAlreadyExists");
    mustFail(await finalize(c, claim), "finalize a paid claim again", "ClaimNotPending");
    assert.equal((await tokenBalance(creatorToken)), paidOnce, "no double pay");
    const again = (await claimState(c, claim));
    assert.equal(again.status, "paid");
    assert.equal(again.claimedValue, "100", "the original claim is untouched by replays");
    await assertInvariants(c);

    const second = await submitOk(c, 0, 2, 300);
    mustOk(await challenge(c, second), "challenge");
    mustOk(await resolve(c, second, false), "reject");
    mustFail((await submit(c, 0, 2, 300)).outcome, "replay after rejection", "ClaimAlreadyExists");
  });

  await test("a term carries only one unresolved claim at a time", async () => {
    const c = await create(world, { terms: [perUnit(tokens(1), tokens(1000)), gatedFlat(tokens(50))] });
    const first = await submitOk(c, 0, 1, 100);
    mustFail((await submit(c, 0, 2, 200)).outcome, "second claim while one is pending", "TermHasPendingClaim");
    mustOk(await challenge(c, first), "challenge");
    mustFail((await submit(c, 0, 2, 200)).outcome, "second claim while one is challenged", "TermHasPendingClaim");
    await submitOk(c, 1, 1, 1); // other terms are independent
    mustFail((await submit(c, 2, 1, 1)).outcome, "claim on a term that does not exist", "InvalidTermIndex");
  });

  console.log(`\n${world.label} — challenge window`);

  await test("window boundary: challenge allowed until the last second, refused from the window end", async () => {
    const early = await create(world, { terms: [gatedFlat(tokens(100))], windowSecs: 60 });
    const earlyClaim = await submitOk(early, 0, 1, 1);
    setTime((await claimState(early, earlyClaim)).windowEndsAt - 1);
    mustFail(await finalize(early, earlyClaim), "finalize one second before the window ends", "ChallengeWindowOpen");
    mustOk(await challenge(early, earlyClaim), "challenge one second before the window ends");

    const late = await create(world, { terms: [gatedFlat(tokens(100))], windowSecs: 60 });
    const lateClaim = await submitOk(late, 0, 1, 1);
    setTime((await claimState(late, lateClaim)).windowEndsAt);
    mustFail(await challenge(late, lateClaim), "challenge exactly at the window end", "ChallengeWindowClosed");
    assert.equal((await claimState(late, lateClaim)).status, "pending");
    mustOk(await finalize(late, lateClaim), "finalize exactly at the window end");
    assert.equal((await claimState(late, lateClaim)).status, "paid");
    mustFail(await challenge(late, lateClaim), "challenge a paid claim", "ClaimNotPending");
  });

  await test("no finalize before the window has closed", async () => {
    const c = await create(world, { terms: [gatedFlat(tokens(100))], windowSecs: 3600 });
    const creatorBefore = (await tokenBalance(creatorToken));
    const claim = await submitOk(c, 0, 1, 1);
    mustFail(await finalize(c, claim), "finalize immediately", "ChallengeWindowOpen");
    mustFail(await finalize(c, claim, creator), "finalize immediately, sent by the creator", "ChallengeWindowOpen");
    assert.equal((await claimState(c, claim)).status, "pending");
    assert.equal((await tokenBalance(creatorToken)), creatorBefore);
    await assertInvariants(c);
  });

  await test("no finalize on a challenged claim, even after the window; no double resolve", async () => {
    const c = await create(world, { terms: [gatedFlat(tokens(100))], windowSecs: 60 });
    const creatorBefore = (await tokenBalance(creatorToken));
    const claim = await submitOk(c, 0, 1, 1);
    mustOk(await challenge(c, claim), "challenge");
    mustFail(await challenge(c, claim), "challenge twice", "ClaimNotPending");

    setTime((await claimState(c, claim)).windowEndsAt + 1000);
    mustFail(await finalize(c, claim), "finalize a challenged claim after the window", "ClaimNotPending");
    assert.equal((await tokenBalance(creatorToken)), creatorBefore);

    mustOk(await resolve(c, claim, true), "arbiter approves");
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(100)));
    mustFail(await resolve(c, claim, true), "approve twice", "ClaimNotChallenged");
    mustFail(await resolve(c, claim, false), "reject after approving", "ClaimNotChallenged");
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(100)), "paid exactly once");
    await assertInvariants(c);
  });

  await test("a rejected claim moves no funds and frees the term; nothing to resolve unless challenged", async () => {
    const c = await create(world, { terms: [thresholdBonus(1000, tokens(250))] });
    const creatorBefore = (await tokenBalance(creatorToken));
    const claim = await submitOk(c, 0, 1, 5000);
    mustFail(await resolve(c, claim, true), "approve an unchallenged claim", "ClaimNotChallenged");
    mustFail(await resolve(c, claim, false), "reject an unchallenged claim", "ClaimNotChallenged");

    mustOk(await challenge(c, claim), "challenge");
    mustOk(await resolve(c, claim, false), "arbiter rejects");
    assert.equal((await claimState(c, claim)).status, "rejected");
    const state = (await campaignState(c));
    assert.equal(state.terms[0].paid, "0");
    assert.equal(state.terms[0].hasPending, false);
    assert.equal(state.totalPaid, "0");
    assert.equal((await tokenBalance(creatorToken)), creatorBefore);
    await assertInvariants(c);

    mustFail(await finalize(c, claim), "finalize a rejected claim", "ClaimNotPending");
    await submitOk(c, 0, 2, 5000); // the creator may file again under a new period
  });

  console.log(`\n${world.label} — roles`);

  await test("only the correct role can sign each instruction", async () => {
    const c = await create(world, { terms: [gatedFlat(tokens(100)), gatedFlat(tokens(100))], deadlineIn: 1000 });
    for (const wrong of [stranger, brand, arbiter]) {
      mustFail((await submit(c, 0, 1, 1, wrong)).outcome, "submit_claim by a non-creator", "NotCreator");
    }
    const claim = await submitOk(c, 0, 1, 1);
    for (const wrong of [creator, arbiter, stranger]) {
      mustFail(await challenge(c, claim, wrong), "challenge_claim by a non-brand", "NotBrand");
    }
    mustOk(await challenge(c, claim), "challenge");
    for (const wrong of [brand, creator, stranger]) {
      mustFail(await resolve(c, claim, true, wrong), "resolve_claim(approve) by a non-arbiter", "NotArbiter");
      mustFail(await resolve(c, claim, false, wrong), "resolve_claim(reject) by a non-arbiter", "NotArbiter");
    }
    mustOk(await resolve(c, claim, false), "arbiter rejects");

    setTime(c.deadline);
    for (const wrong of [creator, arbiter, stranger]) {
      mustFail(await close(c, wrong), "close_campaign by a non-brand", "NotBrand");
    }
    mustOk(await close(c), "brand closes");
  });

  await test("the arbiter must be a third party", async () => {
    mustFail((await tryCreate(world, { terms: [gatedFlat(tokens(1))], arbiterKey: brand.publicKey })).outcome, "arbiter == brand", "ArbiterNotNeutral");
    mustFail((await tryCreate(world, { terms: [gatedFlat(tokens(1))], arbiterKey: creator.publicKey })).outcome, "arbiter == creator", "ArbiterNotNeutral");
  });

  console.log(`\n${world.label} — deadline and closing`);

  await test("deadline boundary: claims accepted until the last second; close refused until the deadline", async () => {
    const c = await create(world, { terms: [gatedFlat(tokens(100)), gatedFlat(tokens(100))], windowSecs: 10, deadlineIn: 500 });
    mustFail(await close(c), "close long before the deadline", "DeadlineNotReached");
    setTime(c.deadline - 1);
    mustFail(await close(c), "close one second before the deadline", "DeadlineNotReached");
    const lastSecond = await submitOk(c, 0, 1, 1);
    setTime(c.deadline);
    mustFail((await submit(c, 1, 1, 1)).outcome, "claim exactly at the deadline", "DeadlinePassed");
    mustFail(await close(c), "close with the last-second claim still pending", "PendingClaimsExist");
    setTime((await claimState(c, lastSecond)).windowEndsAt);
    mustOk(await finalize(c, lastSecond), "a claim filed before the deadline still settles after it");
    await assertInvariants(c);
    mustOk(await close(c), "close");
  });

  await test("cannot close with unresolved claims; refunds the unearned remainder; nothing works after close", async () => {
    const brandStart = (await tokenBalance(brandToken));
    const c = await create(world, {
      terms: [gatedFlat(tokens(500)), perUnit(tokens(2), tokens(400)), thresholdBonus(10, tokens(300))],
      windowSecs: 20,
      deadlineIn: 100,
    });
    const paidClaim = await submitOk(c, 0, 1, 1);
    const disputed = await submitOk(c, 1, 1, 50);
    mustOk(await challenge(c, disputed), "challenge");

    setTime(c.deadline);
    mustFail(await close(c), "close with a pending and a challenged claim", "PendingClaimsExist");
    mustOk(await finalize(c, paidClaim), "finalize");
    mustFail(await close(c), "close with a challenged claim", "PendingClaimsExist");
    mustOk(await resolve(c, disputed, false), "arbiter rejects");
    mustFail((await submit(c, 2, 1, 10)).outcome, "claim after the deadline", "DeadlinePassed");

    await assertInvariants(c);
    mustOk(await close(c), "close");

    const state = (await campaignState(c));
    assert.equal(state.status, "closed");
    assert.equal(state.totalPaid, tokens(500));
    assert.equal(state.totalRefunded, tokens(700));
    assert.equal((await tokenBalance(c.vault)), 0n);
    assert.equal(brandStart - (await tokenBalance(brandToken)), BigInt(tokens(500)), "brand is out only what was earned");

    mustFail((await submit(c, 2, 1, 10)).outcome, "claim after close", "CampaignClosed");
    mustFail(await close(c), "close twice", "CampaignClosed");
    assert.equal((await tokenBalance(c.vault)), 0n);
  });

  console.log(`\n${world.label} — checked arithmetic and validation`);

  await test("rejects a campaign whose max payout overflows u64", async () => {
    const before = (await tokenBalance(brandToken));
    mustFail((await tryCreate(world, { terms: [gatedFlat(U64_MAX.toString()), gatedFlat("1")] })).outcome, "sum overflow", "MathOverflow");
    mustFail(
      (await tryCreate(world, { terms: [perUnit("1", U64_MAX.toString()), thresholdBonus(1, U64_MAX.toString())] })).outcome,
      "sum overflow",
      "MathOverflow",
    );
    assert.equal((await tokenBalance(brandToken)), before);
  });

  await test("a u64::MAX per-unit claim pays exactly the cap (no wrap-around)", async () => {
    const c = await create(world, { terms: [perUnit(tokens(2), tokens(400))], windowSecs: 60 });
    const creatorBefore = (await tokenBalance(creatorToken));
    const claim = await submitOk(c, 0, 1, U64_MAX);
    const view = (await claimState(c, claim));
    assert.equal(view.payout, tokens(400));
    setTime(view.windowEndsAt);
    mustOk(await finalize(c, claim), "finalize");
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(400)));
    await assertInvariants(c);

    // A rate of u64::MAX with a huge value must not overflow either.
    const extreme = await create(world, { terms: [perUnit(U64_MAX.toString(), tokens(5))], windowSecs: 60 });
    const extremeClaim = await submitOk(extreme, 0, 1, U64_MAX);
    assert.equal((await claimState(extreme, extremeClaim)).payout, tokens(5));
  });

  await test("rejects invalid campaigns before any funds move", async () => {
    const before = (await tokenBalance(brandToken));
    const ok = gatedFlat(tokens(1));
    const expectReject = async (opts: CreateOptions, name: string) =>
      mustFail((await tryCreate(world, opts)).outcome, name, name);

    await expectReject({ terms: [] }, "InvalidTermCount");
    await expectReject({ terms: [ok, ok, ok, ok, ok] }, "InvalidTermCount");
    await expectReject({ terms: [gatedFlat("0")] }, "InvalidTerm");
    await expectReject({ terms: [thresholdBonus(0, tokens(1))] }, "InvalidTerm");
    await expectReject({ terms: [thresholdBonus(5, "0")] }, "InvalidTerm");
    await expectReject({ terms: [perUnit("0", tokens(1))] }, "InvalidTerm");
    await expectReject({ terms: [perUnit(tokens(1), "0")] }, "InvalidTerm");
    await expectReject({ terms: [ok], windowSecs: 0 }, "InvalidChallengeWindow");
    await expectReject({ terms: [ok], windowSecs: -5 }, "InvalidChallengeWindow");
    await expectReject({ terms: [ok], windowSecs: 30 * 24 * 60 * 60 + 1 }, "InvalidChallengeWindow");
    await expectReject({ terms: [ok], deadline: now() - 10 }, "DeadlineInPast");
    await expectReject({ terms: [ok], deadline: now() }, "DeadlineInPast");
    assert.equal((await tokenBalance(brandToken)), before);

    // Four terms is the maximum and works.
    const four = await create(world, { terms: [ok, ok, ok, ok] });
    assert.equal((await campaignState(four)).terms.length, 4);
    await assertInvariants(four);
  });

  await test("rejects a campaign the brand cannot fully fund; a duplicate campaign ID is refused", async () => {
    const poorToken = ata(world, poorBrand.publicKey);
    const before = (await tokenBalance(poorToken));
    mustFail(
      (await tryCreate(world, { terms: [gatedFlat(tokens(1000))], brandKp: poorBrand })).outcome,
      "escrow larger than the brand's balance",
      "InsufficientBrandFunds",
    );
    assert.equal((await tokenBalance(poorToken)), before);

    const id = nextCampaignId++;
    const c = await create(world, { terms: [gatedFlat(tokens(4))], brandKp: poorBrand, campaignId: id });
    await assertInvariants(c);
    const duplicate = await tryCreate(world, { terms: [gatedFlat(tokens(4))], brandKp: poorBrand, campaignId: id });
    assert.equal(duplicate.outcome.ok, false, "a second campaign with the same ID must be refused");
    assert.equal((await tokenBalance(poorToken)), before - BigInt(tokens(4)), "escrowed exactly once");
  });

  console.log(`\n${world.label} — account substitution and vault safety`);

  await test("accounts from another campaign, or the wrong payout account, are refused", async () => {
    const a = await create(world, { terms: [gatedFlat(tokens(100))], windowSecs: 60 });
    const b = await create(world, { terms: [gatedFlat(tokens(900))], windowSecs: 60 });
    const claimA = await submitOk(a, 0, 1, 1);
    setTime((await claimState(a, claimA)).windowEndsAt);
    const strangerBefore = (await tokenBalance(ata(world, stranger.publicKey)));

    mustFail(await finalize(b, claimA), "campaign B with campaign A's claim", "AccountMismatch", "ConstraintSeeds");
    mustFail(await finalize(a, claimA, stranger, { ...a.accounts, vault: b.vault }), "pay A's claim from B's vault", "AccountMismatch");
    mustFail(await challenge(b, claimA), "challenge A's claim through B", "AccountMismatch", "ConstraintSeeds");
    // Redirect the payout to someone who is not the campaign's creator.
    mustFail(await finalize(a, claimA, stranger, { ...a.accounts, creator: stranger.publicKey }), "pay out to a different wallet", "AccountMismatch");
    assert.equal((await tokenBalance(ata(world, stranger.publicKey))), strangerBefore);

    mustOk(await finalize(a, claimA), "finalize with the right accounts");
    await assertInvariants(a);
    await assertInvariants(b);
  });

  await test("stray tokens sent to the vault cannot freeze payouts and are refunded at close", async () => {
    const c = await create(world, { terms: [gatedFlat(tokens(100)), gatedFlat(tokens(50))], windowSecs: 10, deadlineIn: 200 });
    // Anyone can send tokens to the vault. This must not block the creator from being paid.
    mustOk(
      await send(
        [createTransferCheckedInstruction(brandToken, world.mint, c.vault, brand.publicKey, 7n, 6, [], world.tokenProgram)],
        [brand],
      ),
      "send 7 base units straight to the vault",
    );
    const creatorBefore = (await tokenBalance(creatorToken));
    const claim = await submitOk(c, 0, 1, 1);
    setTime((await claimState(c, claim)).windowEndsAt);
    mustOk(await finalize(c, claim), "finalize despite the stray tokens");
    assert.equal((await tokenBalance(creatorToken)) - creatorBefore, BigInt(tokens(100)), "creator gets exactly the payout");
    assert.equal((await tokenBalance(c.vault)), BigInt(tokens(50)) + 7n);

    const brandBefore = (await tokenBalance(brandToken));
    setTime(c.deadline);
    mustOk(await close(c), "close");
    assert.equal((await tokenBalance(brandToken)) - brandBefore, BigInt(tokens(50)) + 7n, "unearned escrow and the stray tokens return to the brand");
    assert.equal((await tokenBalance(c.vault)), 0n);
    assert.equal((await campaignState(c)).totalRefunded, (BigInt(tokens(50)) + 7n).toString());
  });
}

// --- Main ---------------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(`Program ${programId.toBase58()}`);
  console.log(`Binary  ${path.relative(root, binary)} (${fs.statSync(binary).size} bytes)`);

  await startVm();
  await suite(await createWorld("SPL Token", TOKEN_PROGRAM_ID));
  await suite(await createWorld("Token-2022", TOKEN_2022_PROGRAM_ID));

  console.log("\nCompute units (highest seen per instruction, default limit is 200,000):");
  for (const [label, units] of [...maxUnits.entries()].sort()) {
    console.log(`  ${label.padEnd(16)} ${units.toString().padStart(7)}`);
  }

  const failed = results.filter((r) => r.error);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length > 0) {
    for (const f of failed) console.log(`  ✘ ${f.name}`);
    process.exit(1);
  }
}

main()
  .then(() => process.exit(0)) // the VM keeps worker threads alive; exit explicitly
  .catch((cause) => {
    console.error(`\nSVM suite crashed: ${(cause as Error).stack ?? cause}`);
    process.exit(1);
  });
