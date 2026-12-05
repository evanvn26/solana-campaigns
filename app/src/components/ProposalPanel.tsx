"use client";

import { formatDuration, formatMoney, maxPayout, termMax, termName, termRule } from "@/lib/unchased/format";
import type { ProposalView, RoleName } from "@/lib/unchased/types";

import type { TokenInfo } from "./DealView";
import { Button, Panel, Tag } from "./ui";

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

  return (
    <div>
      <header>
        <h1 className="truncate text-2xl font-medium leading-8">{proposal.title}</h1>
        <div className="mt-2">
          <Tag tone={declined ? "red" : "amber"}>{declined ? "Declined by the creator" : "Awaiting the creator's signature"}</Tag>
        </div>
      </header>

      <section className="mt-6 rounded-2xl border border-line bg-surface">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 px-6 py-6">
          <div>
            <div className="text-[13px] text-sub">To be locked in escrow at signing</div>
            <div className="mt-2 text-[44px] font-medium leading-none tracking-[-0.02em]">
              {formatMoney(total, token.decimals)}
              <span className="ml-2 text-base font-normal tracking-normal text-muted">{token.symbol}</span>
            </div>
            <div className="mt-3 text-[13px] text-muted">The most these terms can pay. Nothing has moved yet</div>
          </div>
          <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[13px]">
            <dt className="text-muted">New claims</dt>
            <dd className="text-right text-sub">close {formatDuration(proposal.deadlineInSecs)} after signing</dd>
            <dt className="text-muted">Challenge window</dt>
            <dd className="text-right text-sub">{formatDuration(proposal.challengeWindowSecs)} per claim</dd>
          </dl>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line px-6 py-3">
          <div className="flex min-h-9 items-center text-sm text-sub">
            {declined
              ? "The creator declined these terms. Remove this proposal and send a new one"
              : canSign
                ? "Signing accepts these terms and moves the escrow out of the brand wallet in one transaction"
                : role === "brand"
                  ? "Waiting for the creator. Nothing leaves the brand wallet until they sign"
                  : "Waiting for the creator to sign"}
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

      {short && !declined && (
        <p className="mt-3 text-[13px] text-warn">
          The brand wallet holds {formatMoney(brandTokens ?? "0", token.decimals)} {token.symbol}, less than this escrow. Signing will be refused
        </p>
      )}

      <div className="mt-6">
        <Panel title="Terms" aside={`Amounts in ${token.symbol}`} flush>
          <ul className="divide-y divide-line">
            {proposal.terms.map((kind, index) => (
              <li key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 px-5 py-4">
                <div className="min-w-0">
                  <div className="font-medium">{termName({ kind, name: proposal.termNames[index] })}</div>
                  <div className="mt-0.5 text-[13px] text-sub">{termRule(kind, token.decimals, proposal.termUnits[index])}</div>
                </div>
                <div className="text-right">
                  <div className="font-medium">{formatMoney(termMax(kind), token.decimals)}</div>
                  <div className="text-xs text-muted">at most</div>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
