// The product's backend, simulated in the browser for the /demo page: no server, no cluster,
// no wallets.
//
// It follows the program's rules (same checks, same error names) and the connectors' behaviour
// (one tracked link per term, postbacks idempotent by event id, claims filed from the counts),
// and answers in the same shapes as the app's route handlers. The demo page serves it to the
// real interface in place of those routes (see mockApi.ts), so the screens are the real ones.
// Time is the real clock plus an offset, which lets a deal's history be laid out in the past.

import { TRACKED_SOURCE } from "@/lib/trackedEvidence";
import { friendlyMessage, type ProgramErrorName } from "@/lib/unchased/errors";
import { estimatePayout, explorerTx, maxPayout, termMax } from "@/lib/unchased/format";
import type {
  ActionName,
  AppConfigView,
  CampaignDetail,
  CampaignView,
  ClaimView,
  ProposalView,
  RoleName,
  TermInput,
  TimelineEvent,
  TxResult,
} from "@/lib/unchased/types";

const DECIMALS = 6;
const UNIT = 10n ** BigInt(DECIMALS);
const CLUSTER = "devnet";

/** Whole tokens to base units, as the string the views use. */
export const tokens = (whole: number): string => (BigInt(whole) * UNIT).toString();

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A deterministic 32-bit mix of a string. */
function mix(text: string, salt: number): number {
  let h = 0x811c9dc5 ^ salt;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Something shaped like an address (44) or a signature (88). Stable for a given seed; not a real key. */
function fakeKey(seed: string, length = 44): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += BASE58[mix(seed, i) % BASE58.length];
  return out;
}

/** A stand-in digest so evidence has the same shape as the real thing. Not a real SHA-256. */
function fakeDigest(text: string): string {
  let out = "";
  for (let round = 0; round < 8; round += 1) out += mix(text, round + 100).toString(16).padStart(8, "0");
  return out;
}

const WALLETS: Record<RoleName, string> = {
  brand: fakeKey("wallet:brand"),
  creator: fakeKey("wallet:creator"),
  arbiter: fakeKey("wallet:arbiter"),
};

export interface DealDraftInput {
  title: string;
  terms: TermInput[];
  termNames: string[];
  termUnits: string[];
  challengeWindowSecs: number;
  deadlineInSecs: number;
}

export interface DemoAction {
  action: ActionName;
  signer?: RoleName;
  campaign?: string;
  claim?: string;
  params?: Record<string, unknown>;
}

export type DemoResult = TxResult & { campaign?: string };

/** Same fields as the connectors' ClaimAttempt. */
export interface DemoClaimAttempt {
  status: "filed" | "waiting" | "nothingNew" | "capReached" | "closed" | "failed";
  message: string;
  at: number;
  conversions: number;
  period?: number;
  claimedValue?: string;
  explorerUrl?: string;
}

/** Same fields as the connectors' LinkView. */
export interface DemoLinkView {
  code: string;
  url: string;
  campaign: string;
  termIndex: number;
  createdAt: number;
  clicks: number;
  conversions: number;
  lastClaim: DemoClaimAttempt | null;
}

interface Link {
  code: string;
  campaign: string;
  termIndex: number;
  createdAt: number;
  clicks: number;
  eventIds: string[];
  lastClaim: DemoClaimAttempt | null;
}

interface Deal {
  campaign: CampaignView;
  claims: ClaimView[];
  timeline: TimelineEvent[];
  vault: bigint;
}

const DEFAULT_SIGNER: Record<ActionName, RoleName> = {
  createCampaign: "brand",
  submitClaim: "creator",
  challengeClaim: "brand",
  resolveClaim: "arbiter",
  finalizeClaim: "creator",
  closeCampaign: "brand",
};

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export class DemoEngine {
  private offset = 0;
  private seq = 0;
  private wallets: Record<RoleName, bigint> = { brand: 0n, creator: 0n, arbiter: 0n };
  private drafts: ProposalView[] = [];
  private deals = new Map<string, Deal>();
  private linksByCode = new Map<string, Link>();

  constructor() {
    this.reset();
  }

  // --- Clock ---------------------------------------------------------------------------

  now(): number {
    return Math.floor(Date.now() / 1000) + this.offset;
  }

  /** Move the simulated clock forward. */
  skip(seconds: number): void {
    this.offset += Math.max(0, Math.ceil(seconds));
  }

  /** How far the clock sits from the real one, in seconds. */
  clockOffset(): number {
    return this.offset;
  }

  /** Empty state: no deals, the brand holding 10,000. `clockOffset` places "now" relative to the real clock. */
  reset(clockOffset = 0): void {
    this.offset = clockOffset;
    this.seq = 0;
    this.wallets = { brand: 10_000n * UNIT, creator: 0n, arbiter: 0n };
    this.drafts = [];
    this.deals.clear();
    this.linksByCode.clear();
  }

  // --- Reads (same shapes as the app's GET routes) -----------------------------------------

  config(): AppConfigView {
    return {
      cluster: CLUSTER,
      rpcUrl: "",
      programId: fakeKey("program"),
      programDeployed: true,
      mint: fakeKey("mint"),
      tokenSymbol: "tUSDG",
      tokenDecimals: DECIMALS,
      demoSigning: true,
      roles: (Object.keys(WALLETS) as RoleName[]).map((role) => ({
        role,
        address: WALLETS[role],
        sol: 1,
        tokens: this.wallets[role].toString(),
      })),
      chainTime: this.now(),
      problems: [],
    };
  }

  /** Newest first. */
  campaigns(): CampaignView[] {
    return copy([...this.deals.values()].map((deal) => deal.campaign).reverse());
  }

  proposals(): ProposalView[] {
    return copy([...this.drafts].reverse());
  }

  detail(address: string): CampaignDetail | null {
    const deal = this.deals.get(address);
    if (!deal) return null;
    return copy({
      campaign: deal.campaign,
      claims: [...deal.claims].reverse(),
      vaultBalance: deal.vault.toString(),
      timeline: deal.timeline,
      chainTime: this.now(),
    });
  }

  /** The first deal's address, once one has been signed. */
  dealAddress(): string | null {
    return this.deals.keys().next().value ?? null;
  }

  /** The latest claim filed on a term of the first deal. */
  latestClaim(termIndex: number): ClaimView | undefined {
    const deal = this.deals.get(this.dealAddress() ?? "");
    return deal?.claims.filter((claim) => claim.termIndex === termIndex).at(-1);
  }

  // --- Proposals -----------------------------------------------------------------------

  propose(draft: DealDraftInput): ProposalView {
    const proposal: ProposalView = {
      id: `draft-${(this.seq += 1)}`,
      createdAt: this.now() * 1000,
      title: draft.title,
      terms: draft.terms,
      termNames: draft.termNames,
      termUnits: draft.termUnits,
      challengeWindowSecs: draft.challengeWindowSecs,
      deadlineInSecs: draft.deadlineInSecs,
      status: "awaitingCreator",
    };
    this.drafts.push(proposal);
    return copy(proposal);
  }

  decline(id: string): void {
    this.drafts = this.drafts.map((p) => (p.id === id ? { ...p, status: "declined" } : p));
  }

  withdraw(id: string): void {
    this.drafts = this.drafts.filter((p) => p.id !== id);
  }

  // --- Transactions ----------------------------------------------------------------------

  action(request: DemoAction): DemoResult {
    const signer = request.signer ?? DEFAULT_SIGNER[request.action];
    const params = request.params ?? {};

    if (request.action === "createCampaign") return this.sign(String(params.proposalId ?? ""));

    const deal = this.deals.get(request.campaign ?? "");
    if (!deal) return { ok: false, error: { message: "That campaign does not exist on this cluster." } };
    const { campaign } = deal;
    const now = this.now();
    const claim = deal.claims.find((c) => c.address === request.claim);
    const base = { action: request.action, actor: signer } as const;
    const fail = (name: ProgramErrorName, extra: Partial<TimelineEvent> = {}) => this.rejected(deal, name, { ...base, ...extra });

    switch (request.action) {
      case "submitClaim": {
        const termIndex = Number(params.termIndex);
        const period = Number(params.period);
        const value = BigInt(String(params.claimedValue ?? "0"));
        const where = { termIndex, period, claimedValue: value.toString() };
        const term = campaign.terms[termIndex];
        if (signer !== "creator") return fail("NotCreator", where);
        if (campaign.status === "closed") return fail("CampaignClosed", where);
        if (now >= campaign.deadline) return fail("DeadlinePassed", where);
        if (!term) return fail("InvalidTermIndex", where);
        if (deal.claims.some((c) => c.termIndex === termIndex && c.period === period)) return fail("ClaimAlreadyExists", where);
        if (term.hasPending) return fail("TermHasPendingClaim", where);
        const { payout } = estimatePayout(term, value);
        if (payout === 0n) {
          const settled = BigInt(term.paid) > 0n && term.kind.type !== "perUnit";
          return fail(settled ? "TermAlreadyPaid" : term.kind.type === "perUnit" ? "NothingToPay" : "ConditionNotMet", where);
        }
        const text = typeof params.evidence === "string" ? params.evidence.trim() : "";
        term.hasPending = true;
        deal.claims.push({
          address: fakeKey(`claim:${campaign.address}:${termIndex}:${period}`),
          campaign: campaign.address,
          termIndex,
          period,
          claimedValue: value.toString(),
          payout: payout.toString(),
          evidenceHash: fakeDigest(text),
          submittedAt: now,
          resolvedAt: 0,
          windowEndsAt: now + campaign.challengeWindowSecs,
          status: "pending",
          evidence: text ? { text, matchesHash: true } : null,
        });
        return this.landed(deal, { ...base, ...where });
      }

      case "challengeClaim": {
        const where = claim ? { termIndex: claim.termIndex, period: claim.period } : {};
        if (signer !== "brand") return fail("NotBrand", where);
        if (!claim || claim.status !== "pending") return fail("ClaimNotPending", where);
        if (now >= claim.windowEndsAt) return fail("ChallengeWindowClosed", where);
        claim.status = "challenged";
        return this.landed(deal, { ...base, ...where });
      }

      case "resolveClaim": {
        const approve = params.approve === true;
        const where = claim ? { termIndex: claim.termIndex, period: claim.period, approve } : { approve };
        if (signer !== "arbiter") return fail("NotArbiter", where);
        if (!claim || claim.status !== "challenged") return fail("ClaimNotChallenged", where);
        if (approve) return this.landed(deal, { ...base, ...where, vaultDelta: this.pay(deal, claim) });
        claim.status = "rejected";
        claim.resolvedAt = now;
        campaign.terms[claim.termIndex].hasPending = false;
        return this.landed(deal, { ...base, ...where });
      }

      case "finalizeClaim": {
        const where = claim ? { termIndex: claim.termIndex, period: claim.period } : {};
        if (!claim || claim.status !== "pending") return fail("ClaimNotPending", where);
        if (now < claim.windowEndsAt) return fail("ChallengeWindowOpen", where);
        return this.landed(deal, { ...base, ...where, vaultDelta: this.pay(deal, claim) });
      }

      case "closeCampaign": {
        if (signer !== "brand") return fail("NotBrand");
        if (campaign.status === "closed") return fail("CampaignClosed");
        if (now < campaign.deadline) return fail("DeadlineNotReached");
        if (deal.claims.some((c) => c.status === "pending" || c.status === "challenged")) return fail("PendingClaimsExist");
        const refund = deal.vault;
        this.wallets.brand += refund;
        deal.vault = 0n;
        campaign.totalRefunded = refund.toString();
        campaign.status = "closed";
        return this.landed(deal, { ...base, vaultDelta: (-refund).toString() });
      }

      default:
        return { ok: false, error: { message: `Unknown action "${String(request.action)}"` } };
    }
  }

  /** The creator signs a proposal: the campaign exists and the escrow is funded in one step. */
  private sign(proposalId: string): DemoResult {
    const proposal = this.drafts.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: { message: "That proposal no longer exists. It may have been signed or withdrawn." } };
    if (proposal.status !== "awaitingCreator") return { ok: false, error: { message: "The creator declined this proposal." } };
    const total = maxPayout(proposal.terms);
    if (total > this.wallets.brand) {
      const name: ProgramErrorName = "InsufficientBrandFunds";
      return { ok: false, error: { name, message: friendlyMessage(name) ?? name } };
    }

    const now = this.now();
    const signature = this.signature();
    const address = fakeKey(`deal:${proposal.id}`);
    const campaign: CampaignView = {
      address,
      brand: WALLETS.brand,
      creator: WALLETS.creator,
      arbiter: WALLETS.arbiter,
      mint: fakeKey("mint"),
      vault: fakeKey(`vault:${proposal.id}`),
      campaignId: String(now * 1000),
      challengeWindowSecs: proposal.challengeWindowSecs,
      deadline: now + proposal.deadlineInSecs,
      totalFunded: total.toString(),
      totalPaid: "0",
      totalRefunded: "0",
      status: "active",
      terms: proposal.terms.map((kind, index) => ({
        index,
        kind,
        max: termMax(kind).toString(),
        paid: "0",
        hasPending: false,
        name: proposal.termNames[index] || undefined,
        unit: proposal.termUnits[index] || undefined,
      })),
      meta: {
        title: proposal.title,
        termNames: proposal.termNames,
        termUnits: proposal.termUnits,
        creatorSigned: true,
        signature,
      },
    };
    this.wallets.brand -= total;
    const deal: Deal = { campaign, claims: [], timeline: [], vault: total };
    this.deals.set(address, deal);
    this.drafts = this.drafts.filter((p) => p.id !== proposalId);
    deal.timeline.unshift(this.event(signature, { action: "createCampaign", actor: "brand", vaultDelta: total.toString() }));
    return { ok: true, signature, explorerUrl: explorerTx(signature, CLUSTER), campaign: address };
  }

  /** Move a claim's payout from the vault to the creator. Returns the vault change. */
  private pay(deal: Deal, claim: ClaimView): string {
    const payout = BigInt(claim.payout);
    const term = deal.campaign.terms[claim.termIndex];
    term.paid = (BigInt(term.paid) + payout).toString();
    term.hasPending = false;
    deal.campaign.totalPaid = (BigInt(deal.campaign.totalPaid) + payout).toString();
    deal.vault -= payout;
    this.wallets.creator += payout;
    claim.status = "paid";
    claim.resolvedAt = this.now();
    return (-payout).toString();
  }

  private signature(): string {
    return fakeKey(`signature:${(this.seq += 1)}`, 88);
  }

  private event(signature: string, rest: Partial<TimelineEvent>): TimelineEvent {
    return {
      signature,
      explorerUrl: explorerTx(signature, CLUSTER),
      slot: this.seq,
      blockTime: this.now(),
      action: "unknown",
      actor: "other",
      ok: true,
      ...rest,
    };
  }

  private landed(deal: Deal, rest: Partial<TimelineEvent>): DemoResult {
    const signature = this.signature();
    deal.timeline.unshift(this.event(signature, rest));
    return { ok: true, signature, explorerUrl: explorerTx(signature, CLUSTER) };
  }

  /** A refused transaction still lands in the activity list, as it does on-chain. */
  private rejected(deal: Deal, name: ProgramErrorName, rest: Partial<TimelineEvent>): DemoResult {
    const signature = this.signature();
    const error = { name, message: friendlyMessage(name) ?? name };
    deal.timeline.unshift(this.event(signature, { ...rest, ok: false, error }));
    return { ok: false, signature, explorerUrl: explorerTx(signature, CLUSTER), error };
  }

  // --- Connectors: tracked link, brand postback, claims filed from the counts ---------------

  private view(link: Link): DemoLinkView {
    return copy({
      code: link.code,
      url: `/r/${link.code}`,
      campaign: link.campaign,
      termIndex: link.termIndex,
      createdAt: link.createdAt,
      clicks: link.clicks,
      conversions: link.eventIds.length,
      lastClaim: link.lastClaim,
    });
  }

  links(campaign?: string): DemoLinkView[] {
    return [...this.linksByCode.values()].filter((link) => !campaign || link.campaign === campaign).map((link) => this.view(link));
  }

  /** One link per term: asking again returns the same one. Null when the term is not per-unit. */
  createLink(campaign: string, termIndex: number): DemoLinkView | null {
    const term = this.deals.get(campaign)?.campaign.terms[termIndex];
    if (!term || term.kind.type !== "perUnit") return null;
    const existing = [...this.linksByCode.values()].find((link) => link.campaign === campaign && link.termIndex === termIndex);
    if (existing) return this.view(existing);
    const link: Link = {
      code: fakeDigest(`link:${campaign}:${termIndex}`).slice(0, 8),
      campaign,
      termIndex,
      createdAt: this.now() * 1000,
      clicks: 0,
      eventIds: [],
      lastClaim: null,
    };
    this.linksByCode.set(link.code, link);
    return this.view(link);
  }

  /** Someone followed the tracked link. */
  click(code: string, count = 1): boolean {
    const link = this.linksByCode.get(code);
    if (link) link.clicks += count;
    return !!link;
  }

  /**
   * The brand's server reports a conversion. A repeated event id is acknowledged and not counted.
   * `file: false` records it without filing a claim (several arriving together).
   */
  postback(code: string, eventId: string, { file = true } = {}): { duplicate: boolean } {
    const link = this.linksByCode.get(code);
    if (!link) return { duplicate: false };
    if (link.eventIds.includes(eventId)) return { duplicate: true };
    link.eventIds.push(eventId);
    if (file) this.fileFromLink(code);
    return { duplicate: false };
  }

  /** File a claim for the conversions counted so far, with the connectors' outcomes and wording. */
  fileFromLink(code: string): DemoClaimAttempt | null {
    const link = this.linksByCode.get(code);
    if (!link) return null;
    const count = link.eventIds.length;
    const finish = (attempt: Omit<DemoClaimAttempt, "at" | "conversions">): DemoClaimAttempt => {
      link.lastClaim = { ...attempt, at: this.now() * 1000, conversions: count };
      return copy(link.lastClaim);
    };
    const waiting = "Waiting for the current claim to settle. New conversions are recorded and will be included in the next claim.";

    if (count === 0) return finish({ status: "nothingNew", message: "No conversions have been reported yet." });
    const deal = this.deals.get(link.campaign);
    const term = deal?.campaign.terms[link.termIndex];
    if (!deal || !term) return finish({ status: "failed", message: "The campaign or term behind this link no longer exists." });
    if (deal.campaign.status === "closed") {
      return finish({ status: "closed", message: "The campaign is closed. Conversions are still recorded but earn nothing." });
    }
    if (this.now() >= deal.campaign.deadline) {
      return finish({ status: "closed", message: "The campaign deadline has passed. New claims are no longer accepted." });
    }
    if (term.hasPending) return finish({ status: "waiting", message: waiting });
    if (estimatePayout(term, BigInt(count)).payout === 0n) {
      return BigInt(term.paid) >= BigInt(term.max)
        ? finish({ status: "capReached", message: "This term has paid its cap. Further conversions are recorded but earn nothing." })
        : finish({ status: "nothingNew", message: "Every conversion so far is already covered by what has been paid." });
    }

    const period = Math.max(0, ...deal.claims.filter((c) => c.termIndex === link.termIndex).map((c) => c.period)) + 1;
    const evidence = JSON.stringify({
      source: TRACKED_SOURCE,
      link: link.code,
      clicks: link.clicks,
      conversions: count,
      events_sha256: fakeDigest([...link.eventIds].sort().join("\n")),
    });
    const result = this.action({
      action: "submitClaim",
      campaign: link.campaign,
      params: { termIndex: link.termIndex, period, claimedValue: String(count), evidence },
    });
    if (!result.ok) return finish({ status: "failed", message: result.error?.message ?? "The claim transaction failed." });
    return finish({
      status: "filed",
      message: `Claim filed for ${count} conversion${count === 1 ? "" : "s"}. It pays when the challenge window closes unless the brand disputes it.`,
      period,
      claimedValue: String(count),
      explorerUrl: result.explorerUrl,
    });
  }
}
