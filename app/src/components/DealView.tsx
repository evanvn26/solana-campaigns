"use client";

import type { ReactNode } from "react";

import type { ActionBody } from "@/lib/api";
import {
  explorerAddress,
  explorerTx,
  formatCount,
  formatDuration,
  formatMoney,
  termName,
  termRule,
} from "@/lib/unchased/format";
import type {
  ActionName,
  CampaignDetail,
  CampaignView,
  ClaimStatus,
  ClaimView,
  RoleName,
  TimelineEvent,
} from "@/lib/unchased/types";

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

// --- Header ----------------------------------------------------------------------------

export function DealHeader({ campaign, token }: { campaign: CampaignView; token: TokenInfo }) {
  const closed = campaign.status === "closed";
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="truncate text-2xl font-medium leading-8">{dealTitle(campaign)}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Tag tone={closed ? "neutral" : "green"}>{closed ? "Closed" : "Active"}</Tag>
          {campaign.meta &&
            (campaign.meta.creatorSigned ? (
              <Tag tone="green">
                <Icon name="check" size={12} />
                Signed by brand and creator
              </Tag>
            ) : (
              <Tag>Created without the creator&apos;s signature</Tag>
            ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4 pt-1">
        {campaign.meta && <ExplorerLink href={explorerTx(campaign.meta.signature, token.cluster)}>Signing transaction</ExplorerLink>}
        <ExplorerLink href={explorerAddress(campaign.vault, token.cluster)}>Escrow vault</ExplorerLink>
      </div>
    </header>
  );
}

// --- Statement: where the money is right now -----------------------------------------------

interface Slice {
  key: string;
  label: string;
  hint: string;
  amount: bigint;
  color: string;
}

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
  const { campaign, claims } = detail;
  const closed = campaign.status === "closed";
  const funded = BigInt(campaign.totalFunded);
  const paid = BigInt(campaign.totalPaid);
  const pending = claims.filter((claim) => claim.status === "pending");
  const disputed = claims.filter((claim) => claim.status === "challenged");
  const awaiting = sum(pending);
  const inDispute = sum(disputed);
  const unclaimedRaw = funded - paid - awaiting - inDispute;
  const unclaimed = unclaimedRaw > 0n ? unclaimedRaw : 0n;

  const slices: Slice[] = closed
    ? [
        { key: "paid", label: "Paid to creator", hint: "Released from escrow", amount: paid, color: "bg-escrow" },
        {
          key: "refunded",
          label: "Refunded to brand",
          hint: "Returned when the deal closed",
          amount: BigInt(campaign.totalRefunded),
          color: "bg-unearned",
        },
      ]
    : [
        { key: "paid", label: "Paid to creator", hint: "Released from escrow", amount: paid, color: "bg-escrow" },
        {
          key: "awaiting",
          label: "Awaiting challenge window",
          hint: "Pays if the brand stays silent",
          amount: awaiting,
          color: "bg-escrow-soft",
        },
        { key: "dispute", label: "In dispute", hint: "Locked until the arbiter rules", amount: inDispute, color: "bg-danger" },
        {
          key: "unclaimed",
          label: "Not yet claimed",
          hint: "Returns to the brand at close",
          amount: unclaimed,
          color: "bg-unearned",
        },
      ];
  const total = slices.reduce((all, slice) => all + slice.amount, 0n);
  const secondsLeft = campaign.deadline - chainNow;
  const next = nextStep(detail, role, chainNow, token);

  return (
    <section className="rounded-2xl border border-line bg-surface">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 px-6 pt-6">
        <div>
          <div className="text-[13px] text-sub">Held in escrow</div>
          <div className="mt-2 text-[44px] font-medium leading-none tracking-[-0.02em]">
            {formatMoney(detail.vaultBalance, token.decimals)}
            <span className="ml-2 text-base font-normal tracking-normal text-muted">{token.symbol}</span>
          </div>
          <div className="mt-3 text-[13px] text-muted">of {formatMoney(funded, token.decimals)} funded at signing</div>
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-muted">New claims</dt>
          <dd className="text-right text-sub">
            {closed ? "Closed" : secondsLeft > 0 ? `close in ${formatDuration(secondsLeft)}` : "closed, deadline passed"}
          </dd>
          <dt className="text-muted">Challenge window</dt>
          <dd className="text-right text-sub">{formatDuration(campaign.challengeWindowSecs)} per claim</dd>
        </dl>
      </div>

      {/* One bar, one total: every unit funded at signing is in exactly one of these states. */}
      <div className="px-6 pt-6">
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" role="img" aria-label="How the funded amount is split">
          {total === 0n ? (
            <div className="h-full w-full bg-unearned" />
          ) : (
            slices
              .filter((slice) => slice.amount > 0n)
              .map((slice) => (
                <div
                  key={slice.key}
                  className={`h-full ${slice.color}`}
                  style={{ flexGrow: Number((slice.amount * 10_000n) / total), flexBasis: 0, minWidth: 4 }}
                />
              ))
          )}
        </div>
      </div>

      <dl className={`grid grid-cols-2 gap-x-6 gap-y-5 px-6 py-6 ${closed ? "" : "lg:grid-cols-4"}`}>
        {slices.map((slice) => (
          <div key={slice.key}>
            <dt className="flex items-center gap-2 text-[13px] text-sub">
              <span className={`h-2 w-2 rounded-sm ${slice.color}`} aria-hidden />
              {slice.label}
            </dt>
            <dd className="mt-1 text-xl font-medium leading-7">{formatMoney(slice.amount, token.decimals)}</dd>
            <dd className="text-xs text-muted">{slice.hint}</dd>
          </div>
        ))}
      </dl>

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

/** What this role should know or do next, in one line. */
function nextStep(detail: CampaignDetail, role: RoleName, chainNow: number, token: TokenInfo): { text: string; urgent: boolean } {
  const { campaign, claims } = detail;
  const pending = claims.filter((claim) => claim.status === "pending");
  const open = pending.filter((claim) => claim.windowEndsAt > chainNow);
  const ready = pending.filter((claim) => claim.windowEndsAt <= chainNow);
  const disputed = claims.filter((claim) => claim.status === "challenged");
  const closed = campaign.status === "closed";
  const pastDeadline = campaign.deadline <= chainNow;

  if (closed) return { text: "This deal is closed. Nothing more can be claimed or paid", urgent: false };

  if (role === "arbiter") {
    return disputed.length > 0
      ? { text: `${plural(disputed.length, "dispute")} ${disputed.length === 1 ? "needs" : "need"} your ruling`, urgent: true }
      : { text: "No disputes to rule on", urgent: false };
  }

  if (role === "brand") {
    if (open.length > 0) {
      return { text: `${plural(open.length, "claim")} can still be disputed. Unchallenged claims pay when their window closes`, urgent: true };
    }
    if (disputed.length > 0) return { text: `Waiting on the arbiter for ${plural(disputed.length, "disputed claim")}`, urgent: false };
    if (ready.length > 0) return { text: `${plural(ready.length, "claim")} went unchallenged and can be paid out`, urgent: false };
    if (pastDeadline) {
      const refund = BigInt(campaign.totalFunded) - BigInt(campaign.totalPaid);
      return { text: `The deadline has passed. Close the deal to get ${formatMoney(refund, token.decimals)} ${token.symbol} back`, urgent: true };
    }
    return { text: "Nothing needs you right now", urgent: false };
  }

  if (ready.length > 0) return { text: `${plural(ready.length, "payout")} ready to release`, urgent: true };
  if (open.length > 0) return { text: `${plural(open.length, "claim")} in the challenge window`, urgent: false };
  if (disputed.length > 0) return { text: `${plural(disputed.length, "claim")} disputed, waiting on the arbiter`, urgent: false };
  if (pastDeadline) return { text: "The deadline has passed. No new claims can be filed", urgent: false };
  return { text: "File a claim when a term's condition is met", urgent: false };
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
  challenged: "In dispute",
  paid: "Paid",
  rejected: "Rejected",
};

/** Open claims first (they are the ones that need a decision), then newest. */
function claimOrder(a: ClaimView, b: ClaimView): number {
  const rank = (claim: ClaimView) => (claim.status === "challenged" ? 0 : claim.status === "pending" ? 1 : 2);
  return rank(a) - rank(b) || b.submittedAt - a.submittedAt;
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
  const { campaign } = detail;
  const claims = [...detail.claims].sort(claimOrder);

  return (
    <Panel title="Claims" aside={claims.length > 0 ? plural(claims.length, "claim") : undefined} flush>
      {claims.length === 0 ? (
        <p className="p-5 text-sub">No claims yet. The creator files one when a term&apos;s condition is met.</p>
      ) : (
        <ul className="divide-y divide-line">
          {claims.map((claim) => {
            const term = campaign.terms[claim.termIndex];
            const windowLeft = claim.windowEndsAt - chainNow;
            const windowOpen = windowLeft > 0;
            const base = { campaign: campaign.address, claim: claim.address, signer: role };
            const canDispute = claim.status === "pending" && (failureLab || (role === "brand" && windowOpen));
            const canResolve = claim.status === "challenged" && (failureLab || role === "arbiter");
            const canRelease = claim.status === "pending" && (failureLab || !windowOpen);

            return (
              <li key={claim.address} className="px-5 py-4">
                <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                  <div className="min-w-0 flex-1 basis-72">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{term ? termName(term) : `Term ${claim.termIndex + 1}`}</span>
                      <Tag tone={CLAIM_TONE[claim.status]}>{CLAIM_LABEL[claim.status]}</Tag>
                    </div>
                    <div className="mt-1 text-[13px] text-sub">{reported(claim, term)}</div>
                    <Evidence claim={claim} />
                  </div>

                  <div className="text-right">
                    <div className="text-base font-medium leading-6">
                      <Money value={claim.payout} decimals={token.decimals} symbol={token.symbol} />
                    </div>
                    <div className="text-xs text-muted">{claim.status === "paid" ? "paid" : claim.status === "rejected" ? "not paid" : "payout"}</div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                  <ClaimState claim={claim} windowLeft={windowLeft} windowSecs={campaign.challengeWindowSecs} />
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
                    {canResolve && (
                      <>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={disabled}
                          busy={busyKey === `reject:${claim.address}`}
                          onClick={() => onAction(`reject:${claim.address}`, { action: "resolveClaim", ...base, params: { approve: false } })}
                        >
                          Reject claim
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={disabled}
                          busy={busyKey === `approve:${claim.address}`}
                          onClick={() => onAction(`approve:${claim.address}`, { action: "resolveClaim", ...base, params: { approve: true } })}
                        >
                          Approve and pay
                        </Button>
                      </>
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

function reported(claim: ClaimView, term: CampaignView["terms"][number] | undefined): string {
  const period = `report ${claim.period}`;
  if (!term || term.kind.type === "gatedFlat") return `Condition reported as met, ${period}`;
  return `Reported ${formatCount(claim.claimedValue)} ${term.unit || "units"}${term.kind.type === "perUnit" ? " in total" : ""}, ${period}`;
}

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** What the creator published to back the claim, and whether it matches the hash the program stored. */
function Evidence({ claim }: { claim: ClaimView }) {
  if (!claim.evidence) {
    return <div className="mt-2 text-[13px] text-muted">No evidence was published with this claim</div>;
  }
  const { text, matchesHash } = claim.evidence;
  return (
    <div className="mt-2 rounded-lg bg-raised px-3 py-2">
      <div className="text-xs text-muted">Evidence from the creator</div>
      <div className="mt-0.5 break-words text-[13px] text-ink">
        {isHttpUrl(text) ? (
          <a href={text} target="_blank" rel="noreferrer" className="underline decoration-line-strong underline-offset-4 hover:decoration-ink">
            {text}
          </a>
        ) : (
          text
        )}
      </div>
      <div className={`mt-1 flex items-center gap-1 text-xs ${matchesHash ? "text-escrow" : "text-danger"}`}>
        <Icon name={matchesHash ? "check" : "alert"} size={12} />
        {matchesHash ? "Matches the hash stored on the claim" : "Does not match the hash stored on the claim"}
      </div>
    </div>
  );
}

/** Status in words. A pending claim also shows its challenge window draining. */
function ClaimState({ claim, windowLeft, windowSecs }: { claim: ClaimView; windowLeft: number; windowSecs: number }) {
  if (claim.status === "pending" && windowLeft > 0) {
    const fraction = windowSecs > 0 ? Math.min(1, Math.max(0, windowLeft / windowSecs)) : 0;
    return (
      <div className="min-w-0 flex-1 basis-64">
        <div className="text-[13px] text-sub">
          The brand can dispute for {formatDuration(windowLeft)} more. If it stays silent, this pays
        </div>
        <div className="mt-2 h-0.5 overflow-hidden rounded-full bg-raised" aria-hidden>
          <div
            className="h-full origin-left bg-warn transition-transform duration-1000 ease-linear"
            style={{ transform: `scaleX(${fraction})` }}
          />
        </div>
      </div>
    );
  }
  const text: Record<ClaimStatus, string> = {
    pending: "The challenge window closed with no dispute. Ready to be paid",
    challenged: "Disputed by the brand. The payout is locked until the arbiter rules",
    paid: `Paid ${formatTime(claim.resolvedAt)}`,
    rejected: `Rejected by the arbiter ${formatTime(claim.resolvedAt)}. Nothing was paid`,
  };
  return <div className="min-w-0 flex-1 basis-64 text-[13px] text-sub">{text[claim.status]}</div>;
}

// --- Terms -----------------------------------------------------------------------------

export function TermsPanel({ campaign, token }: { campaign: CampaignView; token: TokenInfo }) {
  return (
    <Panel title="Terms" aside={`Amounts in ${token.symbol}`} flush>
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
                <div className="font-medium">{formatMoney(paid, token.decimals)}</div>
                <div className="text-xs text-muted">of {formatMoney(max, token.decimals)}</div>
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

// --- Parties ---------------------------------------------------------------------------

export function PartiesPanel({ campaign, token }: { campaign: CampaignView; token: TokenInfo }) {
  const rows: [string, string, string][] = [
    ["Brand", campaign.brand, "Funds the escrow"],
    ["Creator", campaign.creator, "Files claims, gets paid"],
    ["Arbiter", campaign.arbiter, "Rules on disputes"],
  ];
  return (
    <Panel title="Parties">
      <dl className="space-y-3">
        {rows.map(([label, address, job]) => (
          <div key={label} className="flex items-baseline justify-between gap-4">
            <dt>
              <div>{label}</div>
              <div className="text-xs text-muted">{job}</div>
            </dt>
            <dd>
              <AddressLink value={address} cluster={token.cluster} />
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

// --- Activity --------------------------------------------------------------------------

const ROLE_LABEL: Record<RoleName | "other", string> = {
  brand: "Brand",
  creator: "Creator",
  arbiter: "Arbiter",
  other: "Someone else",
};

const DONE: Record<ActionName | "unknown", string> = {
  createCampaign: "Deal signed and escrow funded",
  submitClaim: "Claim filed",
  challengeClaim: "Claim disputed",
  resolveClaim: "Claim ruled on",
  finalizeClaim: "Payout released",
  closeCampaign: "Deal closed and unclaimed escrow refunded",
  unknown: "Transaction",
};

const ATTEMPTED: Record<ActionName | "unknown", string> = {
  createCampaign: "Tried to create a deal",
  submitClaim: "Tried to file a claim",
  challengeClaim: "Tried to dispute a claim",
  resolveClaim: "Tried to rule on a claim",
  finalizeClaim: "Tried to release a payout",
  closeCampaign: "Tried to close the deal",
  unknown: "Transaction",
};

function describeEvent(event: TimelineEvent): string {
  if (!event.ok) return ATTEMPTED[event.action];
  if (event.action === "resolveClaim") return event.approve ? "Arbiter approved the claim" : "Arbiter rejected the claim";
  return DONE[event.action];
}

function formatTime(unixSeconds: number | null): string {
  if (!unixSeconds) return "";
  return new Date(unixSeconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function ActivityPanel({ detail, token }: { detail: CampaignDetail; token: TokenInfo }) {
  const { timeline, campaign } = detail;
  return (
    <Panel title="Activity" aside="Read from the chain, newest first" flush>
      {timeline.length === 0 ? (
        <p className="p-5 text-sub">No transactions yet</p>
      ) : (
        <ol className="divide-y divide-line">
          {timeline.map((event) => {
            const delta = event.vaultDelta ? BigInt(event.vaultDelta) : 0n;
            const term = event.termIndex !== undefined ? campaign.terms[event.termIndex] : undefined;
            const who = event.actor !== "other" ? ROLE_LABEL[event.actor] : "";
            const meta = [who, term ? termName(term) : "", formatTime(event.blockTime)].filter(Boolean).join(", ");
            return (
              <li key={event.signature} className="grid grid-cols-[8px_minmax(0,1fr)_auto] items-start gap-x-3 px-5 py-3">
                <span aria-hidden className={`mt-1.5 h-2 w-2 rounded-full ${event.ok ? "bg-escrow" : "bg-danger"}`} />
                <div className="min-w-0">
                  <div className={event.ok ? "" : "text-danger"}>{describeEvent(event)}</div>
                  {event.error && <div className="mt-0.5 text-[13px] text-sub">Rejected by the program: {event.error.message}</div>}
                  <div className="mt-0.5 text-xs text-muted">{meta}</div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {delta !== 0n && (
                    <div className="font-medium">
                      {delta > 0n ? "+" : "−"}
                      {formatMoney(delta > 0n ? delta : -delta, token.decimals)}
                      <span className="ml-1 text-xs font-normal text-muted">{delta > 0n ? "into escrow" : "out of escrow"}</span>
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
