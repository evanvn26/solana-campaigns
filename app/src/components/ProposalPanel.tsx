"use client";

import { formatDuration, formatMoney, maxPayout, termMax, termName, termRule } from "@/lib/unchased/format";
import type { ProposalView, RoleName } from "@/lib/unchased/types";

import type { TokenInfo } from "./DealView";
import { MoneyFlow, Track } from "./Diagrams";
import { Button, Panel, Tag } from "./ui";

// One shade per term (a deal has at most four), darkest first.
const TERM_COLORS = ["bg-escrow", "bg-escrow-soft", "bg-muted", "bg-unearned"];

/** A deal that has been proposed and not signed: nothing is on-chain and no money has moved. */
export function ProposalPanel({
  proposal,
  token,
  role,
  failureLab,
  brandTokens,
  busyKey,
  signDisabled,
  onSign,
  onDecline,
  onWithdraw,
}: {
  proposal: ProposalView;
  token: TokenInfo;
  role: RoleName;
  failureLab: boolean;
  brandTokens: string | null;
  busyKey: string | null;
  /** True while setup is unfinished or another transaction is in flight. */
  signDisabled: boolean;
  onSign: () => void;
  onDecline: () => void;
  onWithdraw: () => void;
}) {
  const total = maxPayout(proposal.terms);
  const declined = proposal.status === "declined";
  const canSign = !declined && (role === "creator" || failureLab);
  const short = brandTokens !== null && total > BigInt(brandTokens);
  const names = proposal.terms.map((kind, index) => termName({ kind, name: proposal.termNames[index] }));

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="truncate text-2xl font-medium leading-8">{proposal.title}</h1>
        <Tag tone={declined ? "red" : "amber"}>{declined ? "Declined" : "Awaiting signature"}</Tag>
      </header>

      <section className="rounded-2xl border border-line bg-surface">
        <div className="p-6">
          <MoneyFlow
            decimals={token.decimals}
            symbol={token.symbol}
            heldLabel="Locks in escrow at signing"
            held={total}
            slices={proposal.terms.map((kind, index) => ({
              key: String(index),
              label: names[index],
              amount: termMax(kind),
              color: TERM_COLORS[index % TERM_COLORS.length],
            }))}
            funded={total}
            fundedLabel="at signing"
            paid={null}
            paidLabel="as claims clear"
            back={null}
            backLabel="unclaimed returns"
          />
        </div>

        <div className="border-t border-line px-6 py-4">
          <div className="max-w-2xl overflow-x-auto">
            <Track
              steps={[
                { label: "Proposed", state: "done" },
                { label: declined ? "Declined" : "Creator signs", state: declined ? "bad" : "current", fill: 0 },
                { label: `Claims open ${formatDuration(proposal.deadlineInSecs)}`, state: "todo" },
                { label: "Close and refund", state: "todo" },
              ]}
            />
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line px-6 py-3">
          <div className={`flex min-h-9 items-center text-sm ${short && !declined ? "text-warn" : "text-sub"}`}>
            {short && !declined
              ? `The brand wallet holds ${formatMoney(brandTokens ?? "0", token.decimals)}. Signing will be refused`
              : declined
                ? "The creator declined these terms"
                : canSign
                  ? `Signing locks ${formatMoney(total, token.decimals)} from the brand wallet`
                  : "Waiting for the creator"}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(role === "brand" || failureLab || declined) && (
              <Button size="sm" busy={busyKey === `withdraw:${proposal.id}`} onClick={onWithdraw}>
                {declined ? "Remove proposal" : "Withdraw proposal"}
              </Button>
            )}
            {canSign && (
              <>
                <Button variant="danger" size="sm" busy={busyKey === `decline:${proposal.id}`} onClick={onDecline}>
                  Decline
                </Button>
                <Button variant="primary" size="sm" disabled={signDisabled} busy={busyKey === `sign:${proposal.id}`} onClick={onSign}>
                  Sign and accept
                </Button>
              </>
            )}
          </div>
        </footer>
      </section>

      <Panel title="Terms" aside={`${formatDuration(proposal.challengeWindowSecs)} challenge window`} flush>
        <ul className="divide-y divide-line">
          {proposal.terms.map((kind, index) => (
            <li key={index} className="grid grid-cols-[8px_minmax(0,1fr)_auto] items-center gap-x-3 px-5 py-3">
              <span className={`h-2 w-2 rounded-sm ${TERM_COLORS[index % TERM_COLORS.length]}`} aria-hidden />
              <div className="min-w-0">
                <span className="font-medium">{names[index]}</span>
                <span className="ml-3 text-[13px] text-sub">{termRule(kind, token.decimals, proposal.termUnits[index])}</span>
              </div>
              <div className="text-right">
                <span className="text-muted">up to </span>
                <span className="font-medium">{formatMoney(termMax(kind), token.decimals)}</span>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
