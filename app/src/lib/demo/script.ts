// The demonstration as a script: each step is one thing a party does, which the guide can
// perform for you. A step also knows how to tell that it has happened, so doing it by hand
// in the interface moves the guide along just the same.

import type { ClaimView, RoleName } from "@/lib/unchased/types";

import { tokens, type DealDraftInput, type DemoEngine, type DemoResult } from "./engine";

export const DEMO_DEAL: DealDraftInput = {
  title: "Spring launch sponsorship",
  terms: [
    { type: "gatedFlat", amount: tokens(500) },
    { type: "thresholdBonus", threshold: "100000", amount: tokens(300) },
    { type: "perUnit", rate: tokens(2), cap: tokens(400) },
  ],
  termNames: ["Video goes live", "100k views bonus", "Signups"],
  termUnits: ["", "views", "signups"],
  challengeWindowSecs: 60,
  deadlineInSecs: 600,
};

const LIVE = 0;
const VIEWS = 1;
const SIGNUPS = 2;

export interface StepOutcome {
  ok: boolean;
  title: string;
  detail?: string;
  /** What the interface should show afterwards. */
  open?: { kind: "deal"; address: string } | { kind: "proposal"; id: string };
}

export interface DemoStep {
  id: string;
  /** Two words at most: it is a node label in the flow diagram. */
  label: string;
  /** Whose screen to show. */
  role: RoleName;
  /** Who acts, when it is not simply that role. */
  who?: string;
  hint: string;
  done: (engine: DemoEngine, flags: Set<string>) => boolean;
  run: (engine: DemoEngine, flags: Set<string>) => StepOutcome;
}

function claimOn(engine: DemoEngine, termIndex: number): ClaimView | undefined {
  const deal = engine.peek(engine.firstDeal());
  // The latest claim on the term.
  return deal?.claims.filter((claim) => claim.termIndex === termIndex).at(-1);
}

const settled = (claim: ClaimView | undefined) => claim?.status === "paid" || claim?.status === "rejected";

function report(result: DemoResult | null, title: string, address: string): StepOutcome {
  if (result && !result.ok) return { ok: false, title: result.error?.message ?? "That was refused", open: { kind: "deal", address } };
  return { ok: true, title, open: { kind: "deal", address } };
}

/** Let the challenge window run out, then release the payout. */
function release(engine: DemoEngine, address: string, termIndex: number, title: string): StepOutcome {
  const claim = claimOn(engine, termIndex);
  if (!claim) return { ok: false, title: "There is no claim to release yet" };
  engine.skip(claim.windowEndsAt - engine.now());
  return report(engine.action({ action: "finalizeClaim", campaign: address, claim: claim.address }), title, address);
}

function withDeal(engine: DemoEngine, run: (address: string) => StepOutcome): StepOutcome {
  const address = engine.firstDeal();
  return address ? run(address) : { ok: false, title: "Sign the deal first" };
}

export const DEMO_STEPS: DemoStep[] = [
  {
    id: "propose",
    label: "Propose",
    role: "brand",
    hint: "The brand writes the terms and sends them to the creator",
    done: (e) => e.proposals().length > 0 || e.firstDeal() !== null,
    run: (e) => {
      const proposal = e.propose(DEMO_DEAL);
      return { ok: true, title: "Sent to the creator to sign", open: { kind: "proposal", id: proposal.id } };
    },
  },
  {
    id: "sign",
    label: "Sign",
    role: "creator",
    hint: "The creator signs. The most the deal can pay, 1,200.00, locks in escrow",
    done: (e) => e.firstDeal() !== null,
    run: (e) => {
      const proposal = e.proposals().find((p) => p.status === "awaitingCreator");
      if (!proposal) return { ok: false, title: "There is no proposal to sign" };
      const result = e.action({ action: "createCampaign", params: { proposalId: proposal.id } });
      if (!result.ok || !result.campaign) return { ok: false, title: result.error?.message ?? "Signing was refused" };
      return { ok: true, title: "Deal signed and escrow funded", open: { kind: "deal", address: result.campaign } };
    },
  },
  {
    id: "live",
    label: "Go live",
    role: "creator",
    hint: "The video is published, so the creator claims the flat fee",
    done: (e) => !!claimOn(e, LIVE),
    run: (e) =>
      withDeal(e, (address) =>
        report(
          e.action({
            action: "submitClaim",
            campaign: address,
            params: { termIndex: LIVE, period: 1, claimedValue: "1", evidence: "https://example.com/watch/spring-launch" },
          }),
          "Claim filed",
          address,
        ),
      ),
  },
  {
    id: "silence",
    label: "Silence pays",
    role: "creator",
    hint: "The brand says nothing. The challenge window closes and the claim pays",
    done: (e) => settled(claimOn(e, LIVE)),
    run: (e) => withDeal(e, (address) => release(e, address, LIVE, "Payout released from escrow")),
  },
  {
    id: "views",
    label: "Views bonus",
    role: "creator",
    hint: "Views pass 100,000, so the creator claims the bonus",
    done: (e) => !!claimOn(e, VIEWS),
    run: (e) =>
      withDeal(e, (address) =>
        report(
          e.action({
            action: "submitClaim",
            campaign: address,
            params: { termIndex: VIEWS, period: 1, claimedValue: "104212", evidence: "https://example.com/analytics/spring-launch" },
          }),
          "Claim filed",
          address,
        ),
      ),
  },
  {
    id: "dispute",
    label: "Dispute",
    role: "brand",
    hint: "The brand disputes it. The claim freezes for fraud review",
    done: (e) => {
      const claim = claimOn(e, VIEWS);
      return !!claim && claim.status !== "pending";
    },
    run: (e) =>
      withDeal(e, (address) =>
        report(
          e.action({ action: "challengeClaim", campaign: address, claim: claimOn(e, VIEWS)?.address }),
          "Claim frozen for fraud review. Needs joint release",
          address,
        ),
      ),
  },
  {
    id: "joint",
    label: "Joint release",
    role: "creator",
    who: "Brand + creator",
    hint: "Both agree to release it. The demo key stands in for their 2-of-2 signature",
    done: (e) => settled(claimOn(e, VIEWS)),
    run: (e) =>
      withDeal(e, (address) =>
        report(
          e.action({ action: "resolveClaim", campaign: address, claim: claimOn(e, VIEWS)?.address, params: { approve: true } }),
          "Released jointly and paid",
          address,
        ),
      ),
  },
  {
    id: "tracked",
    label: "Tracked signups",
    role: "creator",
    hint: "Three signups come through the tracked link. The brand's server reports them and the claim files itself",
    done: (e) => (e.link(e.firstDeal() ?? "", SIGNUPS)?.eventIds.length ?? 0) > 0,
    run: (e) =>
      withDeal(e, (address) => {
        if (!e.createLink(address, SIGNUPS)) return { ok: false, title: "This deal has no per-unit term to track" };
        e.click(address, SIGNUPS, 14);
        for (const id of ["evt-1001", "evt-1002", "evt-1003"]) e.postback(address, SIGNUPS, id, { file: false });
        return report(e.fileFromLink(address, SIGNUPS), "Claim filed from 3 tracked signups", address);
      }),
  },
  {
    id: "replay",
    label: "Replay refused",
    role: "creator",
    hint: "The same postback arrives twice and the same claim is sent again. Neither counts twice",
    done: (_e, flags) => flags.has("replay"),
    run: (e, flags) =>
      withDeal(e, (address) => {
        const claim = claimOn(e, SIGNUPS);
        if (!claim) return { ok: false, title: "Run the tracked signups step first" };
        e.postback(address, SIGNUPS, "evt-1003");
        const again = e.action({
          action: "submitClaim",
          campaign: address,
          params: { termIndex: SIGNUPS, period: claim.period, claimedValue: claim.claimedValue },
        });
        flags.add("replay");
        return {
          ok: false,
          title: again.error?.message ?? "The duplicate claim was refused",
          detail: "No funds moved. The repeated postback was also counted once",
          open: { kind: "deal", address },
        };
      }),
  },
  {
    id: "release",
    label: "Release",
    role: "creator",
    hint: "The window on the signups claim closes and it pays",
    done: (e) => settled(claimOn(e, SIGNUPS)),
    run: (e) => withDeal(e, (address) => release(e, address, SIGNUPS, "Payout released from escrow")),
  },
  {
    id: "close",
    label: "Close",
    role: "brand",
    hint: "The deadline passes. The brand closes the deal and everything unclaimed comes back",
    done: (e) => e.peek(e.firstDeal())?.campaign.status === "closed",
    run: (e) =>
      withDeal(e, (address) => {
        const deal = e.peek(address);
        if (deal) e.skip(deal.campaign.deadline - e.now());
        return report(e.action({ action: "closeCampaign", campaign: address }), "Deal closed. Unclaimed escrow refunded to the brand", address);
      }),
  },
];
