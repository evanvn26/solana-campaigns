// The whole product simulated in the browser: no server, no cluster, no wallets.
//
// It follows the program's rules (same checks, same error names) and the connectors' behaviour
// (one tracked link per term, postbacks idempotent by event id, claims filed from the counts),
// and returns the same shapes the live API does, so the interface cannot tell the difference.
// Time is the real clock plus an offset, so a challenge window can be skipped instead of waited for.

import { TRACKED_SOURCE } from "@/lib/trackedEvidence";
import { friendlyMessage, type ProgramErrorName } from "@/lib/unchased/errors";
import { estimatePayout, maxPayout, termMax } from "@/lib/unchased/format";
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

export const DEMO_DECIMALS = 6;
export const DEMO_SYMBOL = "tUSDG";
const UNIT = 10n ** BigInt(DEMO_DECIMALS);

/** Whole tokens to base units, as the string the views use. */
export const tokens = (whole: number): string => (BigInt(whole) * UNIT).toString();

// Placeholder addresses, shaped like real ones so the layout is true to life.
const WALLETS: Record<RoleName, string> = {
  brand: "BrandDemo1111111111111111111111111111111111",
  creator: "CreatorDemo11111111111111111111111111111111",
  arbiter: "ArbiterDemo11111111111111111111111111111111",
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

export interface DemoLink {
  code: string;
  campaign: string;
  termIndex: number;
  /** Counted by the platform when someone follows the link. */
  clicks: number;
  /** Event ids reported by the brand's server. One id counts once, however often it is sent. */
  eventIds: string[];
  /** How many conversions the last filed claim covered. */
  claimed: number;
  last: { tone: "green" | "amber" | "neutral" | "red"; text: string } | null;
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

/** A stand-in digest so demo evidence has the same shape as the real thing. Not a real SHA-256. */
function pseudoDigest(text: string): string {
  let out = "";
  for (let round = 0; round < 8; round += 1) {
    let h = 0x811c9dc5 ^ round;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    out += (h >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

export class DemoEngine {
  private offset = 0;
  private seq = 0;
  private wallets: Record<RoleName, bigint> = { brand: 10_000n * UNIT, creator: 0n, arbiter: 0n };
  private drafts: ProposalView[] = [];
  private deals = new Map<string, Deal>();
  private linkByTerm = new Map<string, DemoLink>();

  // --- Clock ---------------------------------------------------------------------------

  now(): number {
    return Math.floor(Date.now() / 1000) + this.offset;
  }

  /** Move the simulated clock forward. */
  skip(seconds: number): void {
    this.offset += Math.max(0, Math.ceil(seconds));
  }

  reset(): void {
    this.offset = 0;
    this.seq = 0;
    this.wallets = { brand: 10_000n * UNIT, creator: 0n, arbiter: 0n };
    this.drafts = [];
    this.deals.clear();
    this.linkByTerm.clear();
  }

  // --- Reads (same shapes as the live API) -----------------------------------------------

  config(): AppConfigView {
    return {
      cluster: "demo",
      rpcUrl: "",
      programId: null,
      programDeployed: true,
      mint: "demo",
      tokenSymbol: DEMO_SYMBOL,
      tokenDecimals: DEMO_DECIMALS,
      demoSigning: true,
      roles: (Object.keys(WALLETS) as RoleName[]).map((role) => ({
        role,
        address: WALLETS[role],
        sol: null,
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

  /** For the scripted walkthrough: the deal's live state, not a copy. Read only. */
  peek(address: string | null): { campaign: CampaignView; claims: ClaimView[] } | null {
    return (address && this.deals.get(address)) || null;
  }

  firstDeal(): string | null {
    return this.deals.keys().next().value ?? null;
  }

  // --- Proposals -----------------------------------------------------------------------

  propose(draft: DealDraftInput): ProposalView {
    const proposal: ProposalView = {
      id: `draft-${(this.seq += 1)}`,
      createdAt: Date.now(),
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
    if (!deal) return { ok: false, error: { message: "That deal does not exist" } };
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
          address: `Claim${termIndex}x${period}Demo`.padEnd(43, "1"),
          campaign: campaign.address,
          termIndex,
          period,
          claimedValue: value.toString(),
          payout: payout.toString(),
          evidenceHash: pseudoDigest(text),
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
        return { ok: false, error: { message: "Unknown action" } };
    }
  }

  /** The creator signs a proposal: the campaign exists and the escrow is funded in one step. */
  private sign(proposalId: string): DemoResult {
    const proposal = this.drafts.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: { message: "That proposal no longer exists" } };
    if (proposal.status !== "awaitingCreator") return { ok: false, error: { message: "The creator declined this proposal" } };
    const total = maxPayout(proposal.terms);
    if (total > this.wallets.brand) {
      const name: ProgramErrorName = "InsufficientBrandFunds";
      return { ok: false, error: { name, message: friendlyMessage(name) ?? name } };
    }

    const now = this.now();
    const signature = this.signature();
    const address = `Deal${this.seq}Demo`.padEnd(43, "1");
    const campaign: CampaignView = {
      address,
      brand: WALLETS.brand,
      creator: WALLETS.creator,
      arbiter: WALLETS.arbiter,
      mint: "demo",
      vault: `Vault${this.seq}Demo`.padEnd(43, "1"),
      campaignId: String(Date.now()),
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
    return { ok: true, signature, campaign: address };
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
    return `demo${(this.seq += 1)}`.padEnd(64, "x");
  }

  private event(signature: string, rest: Partial<TimelineEvent>): TimelineEvent {
    return { signature, explorerUrl: "", slot: this.seq, blockTime: this.now(), action: "unknown", actor: "other", ok: true, ...rest };
  }

  private landed(deal: Deal, rest: Partial<TimelineEvent>): DemoResult {
    const signature = this.signature();
    deal.timeline.unshift(this.event(signature, rest));
    return { ok: true, signature };
  }

  /** A refused transaction still lands in the activity list, as it does on-chain. */
  private rejected(deal: Deal, name: ProgramErrorName, rest: Partial<TimelineEvent>): DemoResult {
    const signature = this.signature();
    const error = { name, message: friendlyMessage(name) ?? name };
    deal.timeline.unshift(this.event(signature, { ...rest, ok: false, error }));
    return { ok: false, signature, error };
  }

  // --- Connectors: tracked link, brand postback, claims filed from the counts ---------------

  link(campaign: string, termIndex: number): DemoLink | null {
    const found = this.linkByTerm.get(`${campaign}:${termIndex}`);
    return found ? copy(found) : null;
  }

  /** One link per term: asking again returns the same one. */
  createLink(campaign: string, termIndex: number): DemoLink | null {
    const key = `${campaign}:${termIndex}`;
    const term = this.deals.get(campaign)?.campaign.terms[termIndex];
    if (!term || term.kind.type !== "perUnit") return null;
    if (!this.linkByTerm.has(key)) {
      const code = pseudoDigest(key + this.seq).slice(0, 6);
      this.linkByTerm.set(key, { code, campaign, termIndex, clicks: 0, eventIds: [], claimed: 0, last: null });
    }
    return this.link(campaign, termIndex);
  }

  click(campaign: string, termIndex: number, count = 1): void {
    const found = this.linkByTerm.get(`${campaign}:${termIndex}`);
    if (found) found.clicks += count;
  }

  /**
   * The brand's server reports a conversion. A repeated event id is acknowledged and not counted.
   * `file: false` records it without filing a claim (several arriving together).
   */
  postback(campaign: string, termIndex: number, eventId: string, { file = true } = {}): { duplicate: boolean } {
    const found = this.linkByTerm.get(`${campaign}:${termIndex}`);
    if (!found) return { duplicate: false };
    if (found.eventIds.includes(eventId)) {
      found.last = { tone: "neutral", text: "Repeated postback ignored, counted once" };
      return { duplicate: true };
    }
    found.eventIds.push(eventId);
    if (file) this.fileFromLink(campaign, termIndex);
    return { duplicate: false };
  }

  /** File a claim for the conversions counted so far. The creator never types the number. */
  fileFromLink(campaign: string, termIndex: number): DemoResult | null {
    const found = this.linkByTerm.get(`${campaign}:${termIndex}`);
    const deal = this.deals.get(campaign);
    const term = deal?.campaign.terms[termIndex];
    if (!found || !deal || !term) return null;
    const count = found.eventIds.length;
    const unit = term.unit || "conversions";

    if (deal.campaign.status === "closed" || this.now() >= deal.campaign.deadline) {
      found.last = { tone: "neutral", text: "Deal ended, nothing more to file" };
      return null;
    }
    if (term.hasPending) {
      found.last = { tone: "amber", text: "Waiting for the current claim to settle" };
      return null;
    }
    if (count <= found.claimed) {
      found.last = { tone: "neutral", text: "Up to date" };
      return null;
    }
    const period = Math.max(0, ...deal.claims.filter((c) => c.termIndex === termIndex).map((c) => c.period)) + 1;
    const evidence = JSON.stringify({
      source: TRACKED_SOURCE,
      link: found.code,
      clicks: found.clicks,
      conversions: count,
      events_sha256: pseudoDigest([...found.eventIds].sort().join("\n")),
    });
    const result = this.action({
      action: "submitClaim",
      campaign,
      params: { termIndex, period, claimedValue: String(count), evidence },
    });
    if (result.ok) {
      found.claimed = count;
      found.last = { tone: "green", text: `Claim filed for ${count} ${unit}` };
    } else {
      found.last =
        result.error?.name === "NothingToPay"
          ? { tone: "neutral", text: "Cap reached" }
          : { tone: "red", text: result.error?.message ?? "Not filed" };
    }
    return result;
  }
}

let shared: DemoEngine | null = null;

/** One engine per page load. Reloading the page starts the demo over. */
export function getDemoEngine(): DemoEngine {
  shared ??= new DemoEngine();
  return shared;
}
