// Program client: PDAs, instruction builders and account readers.
// Node-side only (route handlers and CLI scripts) — never import this from browser code.

import { BN, Program, type Idl } from "@coral-xyz/anchor";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  Connection,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
  type TransactionInstruction,
} from "@solana/web3.js";

import idlJson from "./idl/unchased.json";
import { termMax } from "./format";
import type {
  CampaignStatus,
  CampaignView,
  ClaimStatus,
  ClaimView,
  TermInput,
  TermKindView,
  TermView,
} from "./types";

/** Placeholder program ID committed in the repo; replaced once the program is deployed. */
export const PLACEHOLDER_PROGRAM_ID = "Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS";

export const IDL_ADDRESS: string = (idlJson as { address: string }).address;

export type UnchasedProgram = Program<Idl>;

/** Read-only program handle. Transactions are built as instructions and signed by `sendInstructions`. */
export function getProgram(connection: Connection, programId: PublicKey): UnchasedProgram {
  const idl = { ...(idlJson as unknown as Idl), address: programId.toBase58() };
  // The provider only needs a connection: we never ask Anchor to sign or send.
  return new Program(idl, { connection });
}

// --- PDAs -------------------------------------------------------------------

function u64Le(value: BN | bigint | number | string): Buffer {
  return new BN(value.toString()).toArrayLike(Buffer, "le", 8);
}

function u32Le(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

export function campaignPda(programId: PublicKey, brand: PublicKey, campaignId: BN | bigint | number | string): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("campaign"), brand.toBuffer(), u64Le(campaignId)], programId)[0];
}

export function vaultPda(programId: PublicKey, campaign: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), campaign.toBuffer()], programId)[0];
}

export function claimPda(programId: PublicKey, campaign: PublicKey, termIndex: number, period: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("claim"), campaign.toBuffer(), Buffer.from([termIndex]), u32Le(period)],
    programId,
  )[0];
}

// --- Token program ------------------------------------------------------------

const tokenProgramCache = new Map<string, PublicKey>();

/** The program that owns the mint: classic SPL Token or Token-2022. */
export async function getTokenProgramId(connection: Connection, mint: PublicKey): Promise<PublicKey> {
  const key = `${connection.rpcEndpoint}:${mint.toBase58()}`;
  const cached = tokenProgramCache.get(key);
  if (cached) return cached;
  const info = await connection.getAccountInfo(mint);
  if (!info) throw new Error(`Mint ${mint.toBase58()} does not exist on this cluster`);
  tokenProgramCache.set(key, info.owner);
  return info.owner;
}

/** Token balance in base units; 0 when the account does not exist. */
export async function getTokenBalance(connection: Connection, tokenAccount: PublicKey): Promise<bigint> {
  try {
    const balance = await connection.getTokenAccountBalance(tokenAccount);
    return BigInt(balance.value.amount);
  } catch {
    return 0n;
  }
}

/**
 * The cluster's own clock (unix seconds), read from the Clock sysvar — the same value the
 * program sees. On-chain time can drift from wall-clock time, so windows and deadlines
 * are always measured against this.
 */
export async function getChainTime(connection: Connection): Promise<number> {
  const info = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed");
  if (!info || info.data.length < 40) {
    return Math.floor(Date.now() / 1000);
  }
  // Clock layout: slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64, unix_timestamp i64.
  return Number(info.data.readBigInt64LE(32));
}

/** Wait until the cluster clock has reached `target` (unix seconds). */
export async function waitForChainTime(
  connection: Connection,
  target: number,
  onTick?: (remaining: number) => void,
): Promise<void> {
  for (;;) {
    const now = await getChainTime(connection);
    if (now >= target) return;
    onTick?.(target - now);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

// --- Encoding / decoding ------------------------------------------------------

function toAnchorTerm(term: TermInput): Record<string, unknown> {
  switch (term.type) {
    case "gatedFlat":
      return { gatedFlat: { amount: new BN(term.amount) } };
    case "thresholdBonus":
      return { thresholdBonus: { threshold: new BN(term.threshold), amount: new BN(term.amount) } };
    case "perUnit":
      return { perUnit: { rate: new BN(term.rate), cap: new BN(term.cap) } };
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */

function decodeTermKind(raw: any): TermKindView {
  if (raw.gatedFlat) return { type: "gatedFlat", amount: raw.gatedFlat.amount.toString() };
  if (raw.thresholdBonus) {
    return {
      type: "thresholdBonus",
      threshold: raw.thresholdBonus.threshold.toString(),
      amount: raw.thresholdBonus.amount.toString(),
    };
  }
  if (raw.perUnit) return { type: "perUnit", rate: raw.perUnit.rate.toString(), cap: raw.perUnit.cap.toString() };
  throw new Error(`Unknown term kind: ${Object.keys(raw).join(",")}`);
}

function enumKey(raw: any): string {
  return Object.keys(raw)[0];
}

export function decodeCampaign(address: PublicKey, raw: any): CampaignView {
  const terms: TermView[] = (raw.terms as any[]).map((term, index) => {
    const kind = decodeTermKind(term.kind);
    return {
      index,
      kind,
      max: termMax(kind).toString(),
      paid: term.paid.toString(),
      hasPending: term.hasPending,
    };
  });
  return {
    address: address.toBase58(),
    brand: raw.brand.toBase58(),
    creator: raw.creator.toBase58(),
    arbiter: raw.arbiter.toBase58(),
    mint: raw.mint.toBase58(),
    vault: raw.vault.toBase58(),
    campaignId: raw.campaignId.toString(),
    challengeWindowSecs: raw.challengeWindowSecs.toNumber(),
    deadline: raw.deadline.toNumber(),
    totalFunded: raw.totalFunded.toString(),
    totalPaid: raw.totalPaid.toString(),
    totalRefunded: raw.totalRefunded.toString(),
    status: enumKey(raw.status) as CampaignStatus,
    terms,
  };
}

export function decodeClaim(address: PublicKey, raw: any, challengeWindowSecs: number): ClaimView {
  const submittedAt = raw.submittedAt.toNumber();
  return {
    address: address.toBase58(),
    campaign: raw.campaign.toBase58(),
    termIndex: raw.termIndex,
    period: raw.period,
    claimedValue: raw.claimedValue.toString(),
    payout: raw.payout.toString(),
    evidenceHash: Buffer.from(raw.evidenceHash as number[]).toString("hex"),
    submittedAt,
    resolvedAt: raw.resolvedAt.toNumber(),
    windowEndsAt: submittedAt + challengeWindowSecs,
    status: enumKey(raw.status) as ClaimStatus,
  };
}

// --- Readers ------------------------------------------------------------------

export async function fetchCampaign(program: UnchasedProgram, address: PublicKey): Promise<CampaignView | null> {
  const raw = await (program.account as any).campaign.fetchNullable(address);
  return raw ? decodeCampaign(address, raw) : null;
}

/** Every campaign created by `brand` (brand is the first field after the 8-byte discriminator). */
export async function fetchCampaignsByBrand(program: UnchasedProgram, brand: PublicKey): Promise<CampaignView[]> {
  const rows = await (program.account as any).campaign.all([{ memcmp: { offset: 8, bytes: brand.toBase58() } }]);
  return (rows as any[])
    .map((row) => decodeCampaign(row.publicKey, row.account))
    .sort((a, b) => (BigInt(b.campaignId) > BigInt(a.campaignId) ? 1 : -1));
}

/** Every claim filed against `campaign` (campaign is the first field after the discriminator). */
export async function fetchClaims(
  program: UnchasedProgram,
  campaign: PublicKey,
  challengeWindowSecs: number,
): Promise<ClaimView[]> {
  const rows = await (program.account as any).claim.all([{ memcmp: { offset: 8, bytes: campaign.toBase58() } }]);
  return (rows as any[])
    .map((row) => decodeClaim(row.publicKey, row.account, challengeWindowSecs))
    .sort((a, b) => b.submittedAt - a.submittedAt || b.period - a.period);
}

export async function fetchClaim(
  program: UnchasedProgram,
  address: PublicKey,
  challengeWindowSecs: number,
): Promise<ClaimView | null> {
  const raw = await (program.account as any).claim.fetchNullable(address);
  return raw ? decodeClaim(address, raw, challengeWindowSecs) : null;
}

// --- Instruction builders -------------------------------------------------------
// Every account is passed explicitly (accountsStrict) so the builders work both with the
// hand-written IDL committed here and with the IDL that `anchor build` generates.

export interface CampaignAccounts {
  address: PublicKey;
  brand: PublicKey;
  creator: PublicKey;
  arbiter: PublicKey;
  mint: PublicKey;
  vault: PublicKey;
  tokenProgram: PublicKey;
}

export function campaignAccounts(view: CampaignView, tokenProgram: PublicKey): CampaignAccounts {
  return {
    address: new PublicKey(view.address),
    brand: new PublicKey(view.brand),
    creator: new PublicKey(view.creator),
    arbiter: new PublicKey(view.arbiter),
    mint: new PublicKey(view.mint),
    vault: new PublicKey(view.vault),
    tokenProgram,
  };
}

export interface CreateCampaignParams {
  brand: PublicKey;
  creator: PublicKey;
  arbiter: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  campaignId: bigint;
  terms: TermInput[];
  challengeWindowSecs: number;
  /** Unix seconds. */
  deadline: number;
}

export async function createCampaignIx(
  program: UnchasedProgram,
  params: CreateCampaignParams,
): Promise<{ ix: TransactionInstruction; campaign: PublicKey; vault: PublicKey }> {
  const campaign = campaignPda(program.programId, params.brand, params.campaignId);
  const vault = vaultPda(program.programId, campaign);
  const brandToken = getAssociatedTokenAddressSync(params.mint, params.brand, true, params.tokenProgram);

  const ix = await (program.methods as any)
    .createCampaign(
      new BN(params.campaignId.toString()),
      params.terms.map(toAnchorTerm),
      new BN(params.challengeWindowSecs),
      new BN(params.deadline),
    )
    .accountsStrict({
      brand: params.brand,
      creator: params.creator,
      arbiter: params.arbiter,
      mint: params.mint,
      campaign,
      vault,
      brandToken,
      tokenProgram: params.tokenProgram,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

  return { ix, campaign, vault };
}

export async function submitClaimIx(
  program: UnchasedProgram,
  campaign: PublicKey,
  /** The signer. Must be the campaign's creator or the program rejects it. */
  signer: PublicKey,
  args: { termIndex: number; period: number; claimedValue: bigint; evidenceHash: Uint8Array },
): Promise<{ ix: TransactionInstruction; claim: PublicKey }> {
  if (args.evidenceHash.length !== 32) throw new Error("evidenceHash must be 32 bytes");
  const claim = claimPda(program.programId, campaign, args.termIndex, args.period);

  const ix = await (program.methods as any)
    .submitClaim(args.termIndex, args.period, new BN(args.claimedValue.toString()), Array.from(args.evidenceHash))
    .accountsStrict({
      creator: signer,
      campaign,
      claim,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

  return { ix, claim };
}

export async function challengeClaimIx(
  program: UnchasedProgram,
  campaign: PublicKey,
  claim: PublicKey,
  /** The signer. Must be the campaign's brand. */
  signer: PublicKey,
): Promise<TransactionInstruction> {
  return (program.methods as any)
    .challengeClaim()
    .accountsStrict({ brand: signer, campaign, claim })
    .instruction();
}

export async function resolveClaimIx(
  program: UnchasedProgram,
  accounts: CampaignAccounts,
  claim: PublicKey,
  /** The signer. Must be the campaign's arbiter. */
  signer: PublicKey,
  approve: boolean,
): Promise<TransactionInstruction> {
  const creatorToken = getAssociatedTokenAddressSync(accounts.mint, accounts.creator, true, accounts.tokenProgram);
  return (program.methods as any)
    .resolveClaim(approve)
    .accountsStrict({
      arbiter: signer,
      campaign: accounts.address,
      claim,
      vault: accounts.vault,
      mint: accounts.mint,
      creator: accounts.creator,
      creatorToken,
      tokenProgram: accounts.tokenProgram,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export async function finalizeClaimIx(
  program: UnchasedProgram,
  accounts: CampaignAccounts,
  claim: PublicKey,
  /** Anyone may pay for and send this. */
  payer: PublicKey,
): Promise<TransactionInstruction> {
  const creatorToken = getAssociatedTokenAddressSync(accounts.mint, accounts.creator, true, accounts.tokenProgram);
  return (program.methods as any)
    .finalizeClaim()
    .accountsStrict({
      payer,
      campaign: accounts.address,
      claim,
      vault: accounts.vault,
      mint: accounts.mint,
      creator: accounts.creator,
      creatorToken,
      tokenProgram: accounts.tokenProgram,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export async function closeCampaignIx(
  program: UnchasedProgram,
  accounts: CampaignAccounts,
  /** The signer. Must be the campaign's brand; the refund goes to this wallet's token account. */
  signer: PublicKey,
): Promise<TransactionInstruction> {
  const brandToken = getAssociatedTokenAddressSync(accounts.mint, signer, true, accounts.tokenProgram);
  return (program.methods as any)
    .closeCampaign()
    .accountsStrict({
      brand: signer,
      campaign: accounts.address,
      vault: accounts.vault,
      mint: accounts.mint,
      brandToken,
      tokenProgram: accounts.tokenProgram,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}
