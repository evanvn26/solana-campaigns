"use client";

import type { ReactNode } from "react";

import type { ActionBody } from "@/lib/api";
import { parseTrackedEvidence } from "@/lib/trackedEvidence";
import { explorerAddress, explorerTx, formatCount, formatDuration, formatMoney, termName, termRule } from "@/lib/unchased/format";
import type {
  ActionName,
  CampaignDetail,
  CampaignView,
  ClaimStatus,
  ClaimView,
  RoleName,
  TermView,
  TimelineEvent,
} from "@/lib/unchased/types";

import { MoneyFlow, Track, type FlowSlice, type TrackStep } from "./Diagrams";
import { AddressLink, Button, ExplorerLink, Icon, Money, Panel, Tag, type Tone } from "./ui";

export interface TokenInfo {
  decimals: number;
  symbol: string;
  cluster: string;
}

export function dealTitle(campaign: Pick<CampaignView, "campaignId" | "meta">): string {
  return campaign.meta?.title || `Deal ${campaign.campaignId.slice(-6)}`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function sum(claims: ClaimView[]): bigint {
  return claims.reduce((total, claim) => total + BigInt(claim.payout), 0n);
}

/** Today: the time to the second. Any other day: the date and the time, so events days apart read in order. */
function formatTime(unixSeconds: number | null): string {
  if (!unixSeconds) return "";
  const when = new Date(unixSeconds * 1000);
  if (when.toDateString() === new Date().toDateString()) {
    return when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }
  const day = when.toLocaleDateString([], { day: "numeric", month: "short" });
  return `${day}, ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

// --- Header ----------------------------------------------------------------------------

export function DealHeader({ campaign, token }: { campaign: CampaignView; token: TokenInfo }) {
  const closed = campaign.status === "closed";
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <h1 className="truncate text-2xl font-medium leading-8">{dealTitle(campaign)}</h1>
        <Tag tone={closed ? "neutral" : "green"}>{closed ? "Closed" : "Active"}</Tag>
        {campaign.meta &&
          (campaign.meta.creatorSigned ? (
            <Tag tone="green">
              <Icon name="check" size={12} />
              Signed by both
            </Tag>
          ) : (
            <Tag>Not signed by the creator</Tag>
          ))}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {campaign.meta && <ExplorerLink href={explorerTx(campaign.meta.signature, token.cluster)}>Signing transaction</ExplorerLink>}
        <ExplorerLink href={explorerAddress(campaign.vault, token.cluster)}>Escrow vault</ExplorerLink>
      </div>
    </header>
  );
}

// --- Statement: where the money is, and where the deal is in time ---------------------------

export function EscrowStatement({
  detail,
  token,
  chainNow,
  role,
  action,
}: {
  detail: CampaignDetail;
  token: TokenInfo;
  chainNow: number;
  role: RoleName;
  /** The one thing this role can do next, when there is one. */
  action?: ReactNode;
}) {
  const { campaign, claims, timeline } = detail;
  const closed = campaign.status === "closed";
  const funded = BigInt(campaign.totalFunded);
  const paid = BigInt(campaign.totalPaid);
  const refunded = BigInt(campaign.totalRefunded);
  const awaiting = sum(claims.filter((claim) => claim.status === "pending"));
  const frozen = sum(claims.filter((claim) => claim.status === "challenged"));
  const unclaimedRaw = funded - paid - awaiting - frozen;
  const unclaimed = unclaimedRaw > 0n ? unclaimedRaw : 0n;

  const slices: FlowSlice[] = closed
    ? [
        { key: "paid", label: "Paid", amount: paid, color: "bg-escrow" },
        { key: "refunded", label: "Refunded", amount: refunded, color: "bg-unearned" },
      ]
    : [
        { key: "paid", label: "Paid", amount: paid, color: "bg-escrow" },
        { key: "awaiting", label: "In window", amount: awaiting, color: "bg-escrow-soft" },
        { key: "frozen", label: "Frozen", amount: frozen, color: "bg-danger" },
        { key: "unclaimed", label: "Unclaimed", amount: unclaimed, color: "bg-unearned" },
      ];

  // Deal timeline: signed, claims close, closed.
  const signedAt = timeline.length ? timeline[timeline.length - 1].blockTime : null;
  const secondsLeft = campaign.deadline - chainNow;
  const past = secondsLeft <= 0;
  const elapsed = signedAt && campaign.deadline > signedAt ? (chainNow - signedAt) / (campaign.deadline - signedAt) : 0;
  const stages: TrackStep[] = [
    { label: "Signed", state: "done" },
    {
      label: closed || past ? "Claims closed" : `Claims close in ${formatDuration(secondsLeft)}`,
      state: closed || past ? "done" : "current",
      fill: closed || past ? 1 : elapsed,
    },
    {
      label: closed ? "Closed and refunded" : "Close and refund",
      state: closed ? "done" : past ? "current" : "todo",
    },
  ];
  const next = nextStep(detail, role, chainNow, token);

  return (
    <section className="rounded-2xl border border-line bg-surface">
      <div className="p-6">
        <MoneyFlow
          decimals={token.decimals}
          symbol={token.symbol}
          heldLabel="Held in escrow"
          held={BigInt(detail.vaultBalance)}
          slices={slices}
          funded={funded}
          fundedLabel="funded"
          paid={paid}
          paidLabel="paid"
          back={closed ? refunded : unclaimed}
          backLabel={closed ? "refunded" : "returns at close"}
          backSettled={closed}
          brand={<AddressLink value={campaign.brand} cluster={token.cluster} />}
          creator={<AddressLink value={campaign.creator} cluster={token.cluster} />}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t border-line px-6 py-4">
        <div className="min-w-0 max-w-2xl flex-1 basis-96 overflow-x-auto">
          <Track steps={stages} />
        </div>
        <dl className="flex items-center gap-2 text-[13px]">
          <dt className="text-muted">Challenge window</dt>
          <dd className="text-sub">{formatDuration(campaign.challengeWindowSecs)}</dd>
        </dl>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line px-6 py-3">
        <div className="flex min-h-9 items-center gap-3 text-sm">
          <span className={`h-2 w-2 rounded-full ${next.urgent ? "bg-escrow" : "bg-unearned"}`} aria-hidden />
          <span className={next.urgent ? "font-medium" : "text-sub"}>{next.text}</span>
        </div>
        {action}
      </footer>
    </section>
  );
}

/** What this role should know or do next, in a few words. */
function nextStep(detail: CampaignDetail, role: RoleName, chainNow: number, token: TokenInfo): { text: string; urgent: boolean } {
  const { campaign, claims } = detail;
  const pending = claims.filter((claim) => claim.status === "pending");
  const open = pending.filter((claim) => claim.windowEndsAt > chainNow);
  const ready = pending.filter((claim) => claim.windowEndsAt <= chainNow);
  const frozen = claims.filter((claim) => claim.status === "challenged");
  const pastDeadline = campaign.deadline <= chainNow;

  if (campaign.status === "closed") return { text: "Deal closed", urgent: false };

  if (role === "brand") {
    if (open.length > 0) return { text: `${plural(open.length, "claim")} open to dispute`, urgent: true };
    if (frozen.length > 0) return { text: `${plural(frozen.length, "claim")} frozen, needs joint release`, urgent: true };
    if (ready.length > 0) return { text: `${plural(ready.length, "claim")} unchallenged, ready to pay`, urgent: false };
    if (pastDeadline) {
      const refund = BigInt(campaign.totalFunded) - BigInt(campaign.totalPaid);
      return { text: `Deadline passed. Close to get ${formatMoney(refund, token.decimals)} back`, urgent: true };
    }
    return { text: "Nothing to do", urgent: false };
  }

  if (ready.length > 0) return { text: `${plural(ready.length, "payout")} ready to release`, urgent: true };
  if (frozen.length > 0) return { text: `${plural(frozen.length, "claim")} frozen, needs joint release`, urgent: true };
  if (open.length > 0) return { text: `${plural(open.length, "claim")} in the challenge window`, urgent: false };
  if (pastDeadline) return { text: "Claims are closed", urgent: false };
  return { text: "Claim when a term is met", urgent: false };
}

// --- Claims ----------------------------------------------------------------------------

const CLAIM_TONE: Record<ClaimStatus, Tone> = {
  pending: "amber",
  challenged: "red",
  paid: "green",
  rejected: "neutral",
};

const CLAIM_LABEL: Record<ClaimStatus, string> = {
  pending: "Pending",
  challenged: "Frozen",
  paid: "Paid",
  rejected: "Rejected",
};

/** Open claims first (they are the ones that need a decision), then newest. */
function claimOrder(a: ClaimView, b: ClaimView): number {
  const rank = (claim: ClaimView) => (claim.status === "challenged" ? 0 : claim.status === "pending" ? 1 : 2);
  return rank(a) - rank(b) || b.submittedAt - a.submittedAt;
}

/** A claim's life as a line: filed, the brand's window, then paid, or the detour through a freeze. */
function claimSteps(claim: ClaimView, windowLeft: number, windowSecs: number, wasDisputed: boolean): TrackStep[] {
  const filed: TrackStep = { label: "Filed", state: "done" };
  const disputed: TrackStep = { label: "Frozen", state: "alert", fillTone: "danger" };

  switch (claim.status) {
    case "pending":
      if (windowLeft > 0) {
        return [
          filed,
          {
            label: `Window, ${formatDuration(windowLeft)} left`,
            state: "current",
            fill: windowSecs > 0 ? 1 - windowLeft / windowSecs : 1,
            fillTone: "warn",
          },
          { label: "Paid", state: "todo" },
        ];
      }
      return [filed, { label: "Unchallenged", state: "done" }, { label: "Ready to pay", state: "current" }];
    case "challenged":
      return [filed, disputed, { label: "Joint release", state: "current", fill: 0 }, { label: "Paid", state: "todo" }];
    case "paid":
      return wasDisputed
        ? [filed, disputed, { label: "Released jointly", state: "done" }, { label: `Paid ${formatTime(claim.resolvedAt)}`, state: "done" }]
        : [filed, { label: "Unchallenged", state: "done" }, { label: `Paid ${formatTime(claim.resolvedAt)}`, state: "done" }];
    case "rejected":
      return [filed, disputed, { label: `Rejected ${formatTime(claim.resolvedAt)}`, state: "bad", fillTone: "danger" }];
  }
}

export function ClaimsPanel({
  detail,
  token,
  chainNow,
  role,
  failureLab,
  busyKey,
  disabled,
  onAction,
}: {
  detail: CampaignDetail;
  token: TokenInfo;
  chainNow: number;
  role: RoleName;
  /** Offer every action to every role, so rejections by the program can be demonstrated. */
  failureLab: boolean;
  busyKey: string | null;
  disabled: boolean;
  onAction: (key: string, body: ActionBody) => void;
}) {
  const { campaign, timeline } = detail;
  const claims = [...detail.claims].sort(claimOrder);
  const disputedOnce = new Set(
    timeline
      .filter((event) => event.ok && event.action === "challengeClaim")
      .map((event) => `${event.termIndex}:${event.period}`),
  );

  return (
    <Panel title="Claims" aside={claims.length > 0 ? plural(claims.length, "claim") : undefined} flush>
      {claims.length === 0 ? (
        <p className="p-5 text-sub">No claims yet</p>
      ) : (
        <ul className="divide-y divide-line">
          {claims.map((claim) => {
            const term = campaign.terms[claim.termIndex];
            const windowLeft = claim.windowEndsAt - chainNow;
            const windowOpen = windowLeft > 0;
            const base = { campaign: campaign.address, claim: claim.address, signer: role };
            const canDispute = claim.status === "pending" && (failureLab || (role === "brand" && windowOpen));
            const isFrozen = claim.status === "challenged";
            const canRelease = claim.status === "pending" && (failureLab || !windowOpen);
            const tracked = parseTrackedEvidence(claim.evidence?.text);
            const steps = claimSteps(claim, windowLeft, campaign.challengeWindowSecs, disputedOnce.has(`${claim.termIndex}:${claim.period}`));

            return (
              <li key={claim.address} className="px-5 py-4">
                <div className="flex items-start justify-between gap-6">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{term ? termName(term) : `Term ${claim.termIndex + 1}`}</span>
                      <Tag tone={CLAIM_TONE[claim.status]}>{CLAIM_LABEL[claim.status]}</Tag>
                      {tracked && <Tag>Tracked</Tag>}
                    </div>
                    <div className="mt-1 text-[13px] text-sub">{reported(claim, term)}</div>
                    <Evidence claim={claim} term={term} />
                    {isFrozen && <div className="mt-2 text-[13px] font-medium text-danger">Frozen — fraud review. Needs joint release.</div>}
                  </div>
                  <div className="text-right text-base font-medium leading-6">
                    <Money value={claim.payout} decimals={token.decimals} symbol={token.symbol} />
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                  <div className="min-w-0 max-w-xl flex-1 basis-80 overflow-x-auto">
                    <Track steps={steps} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canDispute && (
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={disabled}
                        busy={busyKey === `dispute:${claim.address}`}
                        onClick={() => onAction(`dispute:${claim.address}`, { action: "challengeClaim", ...base })}
                      >
                        Dispute
                      </Button>
                    )}
                    {isFrozen && (
                      <div className="flex flex-col items-end gap-1">
                        {/* The program's only way to release a challenged claim is its arbiter key, so that key signs here. */}
                        <Button
                          size="sm"
                          disabled={disabled}
                          busy={busyKey === `joint:${claim.address}`}
                          onClick={() =>
                            onAction(`joint:${claim.address}`, {
                              action: "resolveClaim",
                              campaign: campaign.address,
                              claim: claim.address,
                              signer: "arbiter",
                              params: { approve: true },
                            })
                          }
                        >
                          Joint release
                        </Button>
                        <span className="text-xs text-muted">(demo: stands in for a 2-of-2 brand + creator release)</span>
                      </div>
                    )}
                    {canRelease && (
                      <Button
                        variant={windowOpen ? "secondary" : "primary"}
                        size="sm"
                        disabled={disabled}
                        busy={busyKey === `release:${claim.address}`}
                        title="Anyone can release a payout once the challenge window has closed"
                        onClick={() => onAction(`release:${claim.address}`, { action: "finalizeClaim", ...base })}
                      >
                        {windowOpen ? "Release payout early" : "Release payout"}
                      </Button>
                    )}
                    <ExplorerLink href={explorerAddress(claim.address, token.cluster)}>Claim record</ExplorerLink>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function reported(claim: ClaimView, term: TermView | undefined): string {
  if (!term || term.kind.type === "gatedFlat") return `Condition met, report ${claim.period}`;
  return `${formatCount(claim.claimedValue)} ${term.unit || "units"}${term.kind.type === "perUnit" ? " in total" : ""}, report ${claim.period}`;
}

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** One line: what backs the claim, and a tick when it matches the hash stored on the claim. */
function Evidence({ claim, term }: { claim: ClaimView; term: TermView | undefined }) {
  if (!claim.evidence) return <div className="mt-1 text-[13px] text-muted">No evidence published</div>;
  const { text, matchesHash } = claim.evidence;
  const tracked = parseTrackedEvidence(text);
  return (
    <div className="mt-1 flex min-w-0 items-center gap-1 text-[13px]">
      <span
        className={matchesHash ? "text-escrow" : "text-danger"}
        title={matchesHash ? "Matches the hash stored on the claim" : "Does not match the hash stored on the claim"}
      >
        <Icon name={matchesHash ? "check" : "alert"} size={14} />
      </span>
      {tracked ? (
        <span className="truncate text-sub">
          Link {tracked.link}: {tracked.clicks.toLocaleString()} clicks, {tracked.conversions.toLocaleString()} {term?.unit || "conversions"}
        </span>
      ) : isHttpUrl(text) ? (
        <a href={text} target="_blank" rel="noreferrer" className="truncate text-sub underline decoration-line-strong underline-offset-4 hover:text-ink">
          {text}
        </a>
      ) : (
        <span className="truncate text-sub" title={text}>
          {text}
        </span>
      )}
      {!matchesHash && <span className="whitespace-nowrap text-danger">hash mismatch</span>}
    </div>
  );
}

// --- Terms -----------------------------------------------------------------------------

export function TermsPanel({ campaign, token }: { campaign: CampaignView; token: TokenInfo }) {
  return (
    <Panel title="Terms" flush>
      <ul className="divide-y divide-line">
        {campaign.terms.map((term) => {
          const max = BigInt(term.max);
          const paid = BigInt(term.paid);
          const fraction = max > 0n ? Number((paid * 1000n) / max) / 1000 : 0;
          return (
            <li key={term.index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{termName(term)}</span>
                  {term.hasPending && <Tag tone="amber">Claim open</Tag>}
                  {paid >= max && <Tag tone="green">Paid in full</Tag>}
                </div>
                <div className="mt-0.5 text-[13px] text-sub">{termRule(term.kind, token.decimals, term.unit)}</div>
              </div>
              <div className="text-right">
                <span className="font-medium">{formatMoney(paid, token.decimals)}</span>
                <span className="text-muted"> of {formatMoney(max, token.decimals)}</span>
              </div>
              <div className="col-span-2 h-1 overflow-hidden rounded-full bg-raised" role="presentation">
                <div className="h-full origin-left bg-escrow" style={{ transform: `scaleX(${fraction})` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

// --- Activity --------------------------------------------------------------------------

const ROLE_LABEL: Record<RoleName | "other", string> = {
  brand: "Brand",
  creator: "Creator",
  arbiter: "Joint release, demo key",
  other: "",
};

const DONE: Record<ActionName | "unknown", string> = {
  createCampaign: "Deal signed, escrow funded",
  submitClaim: "Claim filed",
  challengeClaim: "Claim frozen for fraud review",
  resolveClaim: "Claim ruled on",
  finalizeClaim: "Payout released",
  closeCampaign: "Deal closed, unclaimed refunded",
  unknown: "Transaction",
};

const ATTEMPTED: Record<ActionName | "unknown", string> = {
  createCampaign: "Create deal refused",
  submitClaim: "Claim refused",
  challengeClaim: "Dispute refused",
  resolveClaim: "Joint release refused",
  finalizeClaim: "Release refused",
  closeCampaign: "Close refused",
  unknown: "Transaction refused",
};

function describeEvent(event: TimelineEvent): string {
  if (!event.ok) return ATTEMPTED[event.action];
  if (event.action === "resolveClaim") return event.approve ? "Released jointly and paid" : "Claim rejected, nothing paid";
  return DONE[event.action];
}

export function ActivityPanel({ detail, token }: { detail: CampaignDetail; token: TokenInfo }) {
  const { timeline, campaign } = detail;
  return (
    <Panel title="Activity" aside={timeline.length > 0 ? "Newest first" : undefined} flush>
      {timeline.length === 0 ? (
        <p className="p-5 text-sub">No transactions yet</p>
      ) : (
        <ol className="divide-y divide-line">
          {timeline.map((event) => {
            const delta = event.vaultDelta ? BigInt(event.vaultDelta) : 0n;
            const term = event.termIndex !== undefined ? campaign.terms[event.termIndex] : undefined;
            const meta = [ROLE_LABEL[event.actor], term ? termName(term) : "", formatTime(event.blockTime)].filter(Boolean).join(", ");
            return (
              <li key={event.signature} className="grid grid-cols-[8px_minmax(0,1fr)_auto] items-start gap-x-3 px-5 py-3">
                <span aria-hidden className={`mt-1.5 h-2 w-2 rounded-full ${event.ok ? "bg-escrow" : "bg-danger"}`} />
                <div className="min-w-0">
                  <div className={event.ok ? "" : "text-danger"}>{describeEvent(event)}</div>
                  {event.error && <div className="mt-0.5 text-[13px] text-sub">{event.error.message}</div>}
                  <div className="mt-0.5 text-xs text-muted">{meta}</div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {delta !== 0n && (
                    <div className="font-medium">
                      {delta > 0n ? "+" : "−"}
                      {formatMoney(delta > 0n ? delta : -delta, token.decimals)}
                      <span className="ml-1 text-xs font-normal text-muted">{delta > 0n ? "in" : "out"}</span>
                    </div>
                  )}
                  <ExplorerLink href={event.explorerUrl}>Transaction</ExplorerLink>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}
