"use client";

import type { ReactNode } from "react";

import type { ActionBody } from "@/lib/api";
import {
  explorerAddress,
  formatCount,
  formatDuration,
  formatUnits,
  shortKey,
  termSummary,
  termTitle,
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

import { Badge, Button, Card, ExplorerLink, Stat, type Tone } from "./ui";

export interface TokenInfo {
  decimals: number;
  symbol: string;
  cluster: string;
}

const ROLE_LABEL: Record<RoleName | "other", string> = {
  brand: "Brand",
  creator: "Creator",
  arbiter: "Arbiter",
  other: "Someone else",
};

// --- Summary -------------------------------------------------------------------

export function CampaignSummary({
  detail,
  token,
  chainNow,
}: {
  detail: CampaignDetail;
  token: TokenInfo;
  chainNow: number;
}) {
  const { campaign, vaultBalance } = detail;
  const amount = (base: string | bigint) => `${formatUnits(base, token.decimals)} ${token.symbol}`;
  const unearned = BigInt(campaign.totalFunded) - BigInt(campaign.totalPaid);
  const closed = campaign.status === "closed";
  const secondsLeft = campaign.deadline - chainNow;

  return (
    <Card
      title={`Campaign #${campaign.campaignId}`}
      aside={
        <div className="flex items-center gap-2">
          <Badge tone={closed ? "neutral" : "green"}>{closed ? "Closed" : "Active"}</Badge>
          <ExplorerLink href={explorerAddress(campaign.address, token.cluster)}>Campaign</ExplorerLink>
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat
          label="In escrow now"
          value={amount(vaultBalance)}
          sub={<ExplorerLink href={explorerAddress(campaign.vault, token.cluster)}>Vault</ExplorerLink>}
        />
        <Stat label="Funded at signing" value={amount(campaign.totalFunded)} />
        <Stat label="Paid to creator" value={amount(campaign.totalPaid)} />
        {closed ? (
          <Stat label="Refunded to brand" value={amount(campaign.totalRefunded)} />
        ) : (
          <Stat label="Not yet earned" value={amount(unearned)} sub="Returns to the brand at close" />
        )}
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-1 border-t border-line pt-3 text-sm sm:grid-cols-2">
        <Row label="Deadline">
          {closed
            ? "Campaign closed"
            : secondsLeft > 0
              ? `${formatDuration(secondsLeft)} left for new claims`
              : "Passed — no new claims; the brand can close once claims are settled"}
        </Row>
        <Row label="Challenge window">{formatDuration(campaign.challengeWindowSecs)} per claim</Row>
        <Row label="Brand">
          <Address value={campaign.brand} cluster={token.cluster} />
        </Row>
        <Row label="Creator">
          <Address value={campaign.creator} cluster={token.cluster} />
        </Row>
        <Row label="Arbiter">
          <Address value={campaign.arbiter} cluster={token.cluster} />
        </Row>
      </dl>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-32 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Address({ value, cluster }: { value: string; cluster: string }) {
  return (
    <a
      href={explorerAddress(value, cluster)}
      target="_blank"
      rel="noreferrer"
      title={value}
      className="font-mono text-xs underline decoration-stone-300 underline-offset-2 hover:decoration-stone-600"
    >
      {shortKey(value, 6)}
    </a>
  );
}

// --- Terms -----------------------------------------------------------------------

export function TermsPanel({ campaign, token }: { campaign: CampaignView; token: TokenInfo }) {
  return (
    <Card title="Terms and progress">
      <ul className="space-y-4">
        {campaign.terms.map((term) => {
          const max = BigInt(term.max);
          const paid = BigInt(term.paid);
          const percent = max > 0n ? Number((paid * 100n) / max) : 0;
          const complete = paid >= max;
          return (
            <li key={term.index}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="text-sm font-medium">
                  Term {term.index + 1} — {termTitle(term.kind)}
                </div>
                <div className="flex items-center gap-2">
                  {term.hasPending && <Badge tone="amber">Claim in progress</Badge>}
                  {complete && <Badge tone="green">Paid in full</Badge>}
                </div>
              </div>
              <div className="text-sm text-muted">{termSummary(term.kind, token.decimals, token.symbol)}</div>
              <div className="mt-2 h-2 overflow-hidden rounded bg-stone-200" role="presentation">
                <div className="h-full bg-escrow" style={{ width: `${percent}%` }} />
              </div>
              <div className="tabular mt-1 text-xs text-muted">
                {formatUnits(paid, token.decimals)} of {formatUnits(max, token.decimals)} {token.symbol} paid
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

// --- Claims ----------------------------------------------------------------------

const CLAIM_TONE: Record<ClaimStatus, Tone> = {
  pending: "amber",
  challenged: "red",
  paid: "green",
  rejected: "neutral",
};

const CLAIM_LABEL: Record<ClaimStatus, string> = {
  pending: "Pending",
  challenged: "Challenged",
  paid: "Paid",
  rejected: "Rejected",
};

export function ClaimsPanel({
  detail,
  token,
  chainNow,
  role,
  anyRole,
  busyKey,
  disabled,
  onAction,
}: {
  detail: CampaignDetail;
  token: TokenInfo;
  chainNow: number;
  role: RoleName;
  /** Failure lab: show every action to every role so wrong-signer rejections can be demonstrated. */
  anyRole: boolean;
  busyKey: string | null;
  disabled: boolean;
  onAction: (key: string, body: ActionBody) => void;
}) {
  const { campaign, claims } = detail;

  if (claims.length === 0) {
    return (
      <Card title="Claims">
        <p className="text-sm text-muted">No claims yet. The creator files a claim once the condition of a term is met.</p>
      </Card>
    );
  }

  return (
    <Card title="Claims">
      <ul className="divide-y divide-line">
        {claims.map((claim) => {
          const term = campaign.terms[claim.termIndex];
          const windowLeft = claim.windowEndsAt - chainNow;
          const canChallenge = claim.status === "pending" && (role === "brand" || anyRole);
          const canResolve = claim.status === "challenged" && (role === "arbiter" || anyRole);
          const canFinalize = claim.status === "pending";
          const base = { campaign: campaign.address, claim: claim.address, signer: role };

          return (
            <li key={claim.address} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">
                      Term {claim.termIndex + 1}
                      {term ? ` — ${termTitle(term.kind)}` : ""} · period {claim.period}
                    </span>
                    <Badge tone={CLAIM_TONE[claim.status]}>{CLAIM_LABEL[claim.status]}</Badge>
                  </div>
                  <div className="tabular mt-0.5 text-sm text-muted">
                    Claimed value {formatCount(claim.claimedValue)} → payout {formatUnits(claim.payout, token.decimals)}{" "}
                    {token.symbol}
                  </div>
                  <div className="mt-0.5 text-sm">
                    <ClaimStatusLine claim={claim} windowLeft={windowLeft} />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {canChallenge && (
                    <Button
                      variant="danger"
                      disabled={disabled}
                      busy={busyKey === `challenge:${claim.address}`}
                      onClick={() => onAction(`challenge:${claim.address}`, { action: "challengeClaim", ...base })}
                    >
                      Challenge
                    </Button>
                  )}
                  {canResolve && (
                    <>
                      <Button
                        variant="primary"
                        disabled={disabled}
                        busy={busyKey === `approve:${claim.address}`}
                        onClick={() =>
                          onAction(`approve:${claim.address}`, { action: "resolveClaim", ...base, params: { approve: true } })
                        }
                      >
                        Approve and pay
                      </Button>
                      <Button
                        variant="danger"
                        disabled={disabled}
                        busy={busyKey === `reject:${claim.address}`}
                        onClick={() =>
                          onAction(`reject:${claim.address}`, { action: "resolveClaim", ...base, params: { approve: false } })
                        }
                      >
                        Reject
                      </Button>
                    </>
                  )}
                  {canFinalize && (
                    <Button
                      variant={windowLeft <= 0 ? "primary" : "secondary"}
                      disabled={disabled}
                      busy={busyKey === `finalize:${claim.address}`}
                      title="Anyone can finalize once the challenge window has closed"
                      onClick={() => onAction(`finalize:${claim.address}`, { action: "finalizeClaim", ...base })}
                    >
                      {windowLeft <= 0 ? "Finalize and pay" : "Finalize (too early)"}
                    </Button>
                  )}
                  <ExplorerLink href={explorerAddress(claim.address, token.cluster)}>Claim</ExplorerLink>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function ClaimStatusLine({ claim, windowLeft }: { claim: ClaimView; windowLeft: number }) {
  switch (claim.status) {
    case "pending":
      return windowLeft > 0 ? (
        <span className="tabular text-amber-800">
          Challenge window closes in {formatDuration(windowLeft)} — if the brand stays silent, it pays.
        </span>
      ) : (
        <span className="text-emerald-800">Challenge window closed with no challenge — ready to be paid.</span>
      );
    case "challenged":
      return <span className="text-red-800">Disputed by the brand — funds stay locked until the arbiter rules.</span>;
    case "paid":
      return <span className="text-muted">Paid {formatTime(claim.resolvedAt)}.</span>;
    case "rejected":
      return <span className="text-muted">Rejected by the arbiter {formatTime(claim.resolvedAt)} — nothing was paid.</span>;
  }
}

// --- Timeline --------------------------------------------------------------------

const ACTION_LABEL: Record<ActionName | "unknown", string> = {
  createCampaign: "Campaign created and escrow funded",
  submitClaim: "Claim filed",
  challengeClaim: "Claim challenged",
  resolveClaim: "Claim resolved",
  finalizeClaim: "Claim finalized",
  closeCampaign: "Campaign closed",
  unknown: "Transaction",
};

function describeEvent(event: TimelineEvent): string {
  if (event.action === "resolveClaim") {
    const verdict = event.approve ? "approved" : "rejected";
    return event.ok ? `Arbiter ${verdict} the claim` : `Attempt to rule on the claim (${event.approve ? "approve" : "reject"})`;
  }
  if (!event.ok) {
    switch (event.action) {
      case "createCampaign":
        return "Attempt to create a campaign";
      case "submitClaim":
        return "Attempt to file a claim";
      case "challengeClaim":
        return "Attempt to challenge a claim";
      case "finalizeClaim":
        return "Attempt to finalize a claim";
      case "closeCampaign":
        return "Attempt to close the campaign";
      default:
        return "Transaction";
    }
  }
  return ACTION_LABEL[event.action];
}

function formatTime(unixSeconds: number | null): string {
  if (!unixSeconds) return "";
  return new Date(unixSeconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function TimelinePanel({ timeline, token }: { timeline: TimelineEvent[]; token: TokenInfo }) {
  return (
    <Card title="Timeline" aside={<span className="text-xs text-muted">Read from the chain — newest first</span>}>
      {timeline.length === 0 ? (
        <p className="text-sm text-muted">No transactions yet.</p>
      ) : (
        <ol className="space-y-3">
          {timeline.map((event) => {
            const delta = event.vaultDelta ? BigInt(event.vaultDelta) : 0n;
            const target =
              event.termIndex !== undefined
                ? ` · term ${event.termIndex + 1}${event.period !== undefined ? `, period ${event.period}` : ""}`
                : "";
            return (
              <li key={event.signature} className="flex gap-3">
                <span
                  aria-hidden
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${event.ok ? "bg-escrow" : "bg-red-600"}`}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-medium">
                      {describeEvent(event)}
                      <span className="font-normal text-muted">{target}</span>
                    </span>
                    <Badge tone={event.ok ? "green" : "red"}>{event.ok ? "Confirmed" : "Rejected by program"}</Badge>
                    {event.actor !== "other" && <Badge>{ROLE_LABEL[event.actor]}</Badge>}
                  </div>
                  {event.action === "submitClaim" && event.claimedValue !== undefined && (
                    <div className="tabular text-sm text-muted">Claimed value {formatCount(event.claimedValue)}</div>
                  )}
                  {delta !== 0n && (
                    <div className="tabular text-sm text-muted">
                      {delta > 0n
                        ? `${formatUnits(delta, token.decimals)} ${token.symbol} moved into escrow`
                        : `${formatUnits(-delta, token.decimals)} ${token.symbol} released from escrow`}
                    </div>
                  )}
                  {event.error && <div className="text-sm text-red-800">{event.error.message}</div>}
                  <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-muted">
                    <span className="tabular">{formatTime(event.blockTime)}</span>
                    <span className="font-mono">{shortKey(event.signature, 8)}</span>
                    <ExplorerLink href={event.explorerUrl}>View transaction</ExplorerLink>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
