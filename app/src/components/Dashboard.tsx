"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { getJson, postAction, postProposal, type ActionBody } from "@/lib/api";
import { buildSample, type SampleData } from "@/lib/sample";
import { explorerAddress, formatDuration, formatMoney, maxPayout, shortKey } from "@/lib/unchased/format";
import type { AppConfigView, CampaignDetail, CampaignView, ProposalView, RoleName } from "@/lib/unchased/types";

import { ClaimForm } from "./ClaimForm";
import { DealForm, type DealDraft } from "./DealForm";
import {
  ActivityPanel,
  ClaimsPanel,
  DealHeader,
  EscrowStatement,
  PartiesPanel,
  TermsPanel,
  dealTitle,
  type TokenInfo,
} from "./DealView";
import { ProposalPanel } from "./ProposalPanel";
import { TrackedLinksPanel } from "./TrackedLinksPanel";
import { Button, ExplorerLink, Icon, Panel } from "./ui";

const OVERVIEW_POLL_MS = 10_000;
const DETAIL_POLL_MS = 4_000;

const ROLES: { role: RoleName; label: string }[] = [
  { role: "brand", label: "Brand" },
  { role: "creator", label: "Creator" },
  { role: "arbiter", label: "Arbiter" },
];

type View = { kind: "deal" } | { kind: "newDeal" } | { kind: "proposal"; id: string };

interface Notice {
  ok: boolean;
  title: string;
  detail?: string;
  explorerUrl?: string;
}

/** What to say when an action succeeded. The same words the buttons use. */
function doneMessage(body: ActionBody): string {
  switch (body.action) {
    case "createCampaign":
      return "Deal signed and escrow funded";
    case "submitClaim":
      return "Claim filed";
    case "challengeClaim":
      return "Claim disputed. The payout is locked until the arbiter rules";
    case "resolveClaim":
      return body.params?.approve ? "Claim approved and paid" : "Claim rejected. Nothing was paid";
    case "finalizeClaim":
      return "Payout released from escrow";
    case "closeCampaign":
      return "Deal closed. Unclaimed escrow refunded to the brand";
  }
}

/** `sample` fills the interface with fixed data and sends nothing (see /preview). */
export function Dashboard({ sample = false }: { sample?: boolean }) {
  const sampleRef = useRef<SampleData | null>(null);
  if (sample && !sampleRef.current) sampleRef.current = buildSample();

  const [role, setRole] = useState<RoleName>("brand");
  const [failureLab, setFailureLab] = useState(false);
  const [view, setView] = useState<View>({ kind: "deal" });
  const [config, setConfig] = useState<AppConfigView | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignView[]>([]);
  const [proposals, setProposals] = useState<ProposalView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [clock, setClock] = useState<{ chainTime: number; at: number } | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [, setTick] = useState(0);

  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;

  // --- Polling: the chain is the only source of truth -------------------------------

  const refreshOverview = useCallback(async () => {
    const fixed = sampleRef.current;
    if (fixed) {
      setConfig(fixed.config);
      setProposals((current) => (current.length ? current : fixed.proposals));
      setCampaigns([fixed.detail.campaign]);
      setSelected((current) => current ?? fixed.detail.campaign.address);
      return;
    }
    try {
      const next = await getJson<AppConfigView>("/api/config");
      setConfig(next);
      setClock({ chainTime: next.chainTime, at: Date.now() });
      setOverviewError(null);
    } catch (cause) {
      setOverviewError((cause as Error).message);
      return;
    }
    try {
      const list = await getJson<{ proposals: ProposalView[] }>("/api/proposals");
      setProposals(list.proposals);
    } catch {
      // Proposals are off-chain drafts; the next poll retries.
    }
    try {
      const list = await getJson<{ campaigns: CampaignView[] }>("/api/campaigns");
      setCampaigns(list.campaigns);
      setSelected((current) => current ?? list.campaigns[0]?.address ?? null);
    } catch (cause) {
      setOverviewError(`Could not list deals: ${(cause as Error).message}`);
    }
  }, []);

  const refreshDetail = useCallback(async (address: string) => {
    if (sampleRef.current) {
      setDetail(sampleRef.current.detail);
      setClock((current) => current ?? { chainTime: sampleRef.current!.detail.chainTime, at: Date.now() });
      return;
    }
    try {
      const next = await getJson<CampaignDetail>(`/api/campaign?address=${encodeURIComponent(address)}`);
      if (selectedRef.current !== address) return; // The user switched deal while this was in flight.
      setDetail(next);
      setClock({ chainTime: next.chainTime, at: Date.now() });
      setDetailError(null);
    } catch (cause) {
      if (selectedRef.current === address) setDetailError((cause as Error).message);
    }
  }, []);

  useEffect(() => {
    void refreshOverview();
    const id = setInterval(() => void refreshOverview(), OVERVIEW_POLL_MS);
    return () => clearInterval(id);
  }, [refreshOverview]);

  useEffect(() => {
    setDetail(null);
    setDetailError(null);
    if (!selected) return;
    void refreshDetail(selected);
    const id = setInterval(() => void refreshDetail(selected), DETAIL_POLL_MS);
    return () => clearInterval(id);
  }, [selected, refreshDetail]);

  // Re-render once a second so countdowns move between polls.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  // --- Actions -----------------------------------------------------------------------

  /** Sign and send one transaction, then re-read the chain. */
  const run = useCallback(
    async (key: string, body: ActionBody) => {
      if (sampleRef.current) {
        setNotice({ ok: true, title: "This is sample data, so nothing was signed or sent" });
        return;
      }
      setBusyKey(key);
      setNotice(null);
      const result = await postAction(body);
      if (result.ok) {
        setNotice({ ok: true, title: doneMessage(body), explorerUrl: result.explorerUrl });
      } else {
        setNotice({
          ok: false,
          title: result.error?.message ?? "The transaction failed",
          detail: `${
            result.signature
              ? "No funds moved. The rejected transaction is recorded on-chain"
              : "No funds moved. Nothing was sent to the cluster"
          }${result.error?.name ? ` (${result.error.name})` : ""}`,
          explorerUrl: result.explorerUrl,
        });
      }
      if (result.ok && result.campaign) {
        setSelected(result.campaign); // The detail effect loads it.
        setView({ kind: "deal" });
      } else if (selectedRef.current) {
        await refreshDetail(selectedRef.current);
      }
      await refreshOverview();
      setBusyKey(null);
    },
    [refreshDetail, refreshOverview],
  );

  /** Draft, decline or withdraw a proposal. Off-chain: no transaction, no money. */
  const proposalOp = useCallback(
    async (key: string, body: Parameters<typeof postProposal>[0], done: string) => {
      if (sampleRef.current) {
        setNotice({ ok: true, title: "This is sample data, so nothing was saved" });
        return;
      }
      setBusyKey(key);
      setNotice(null);
      const result = await postProposal(body);
      setNotice(result.ok ? { ok: true, title: done } : { ok: false, title: result.error?.message ?? "That did not work" });
      if (result.ok) {
        setView(body.op === "withdraw" ? { kind: "deal" } : result.proposal ? { kind: "proposal", id: result.proposal.id } : { kind: "deal" });
      }
      await refreshOverview();
      setBusyKey(null);
    },
    [refreshOverview],
  );

  // --- Derived -----------------------------------------------------------------------

  const chainNow = clock ? clock.chainTime + (Date.now() - clock.at) / 1000 : Date.now() / 1000;
  const token: TokenInfo = {
    decimals: config?.tokenDecimals ?? 6,
    symbol: config?.tokenSymbol ?? "tUSDG",
    cluster: config?.cluster ?? "devnet",
  };
  const ready = !!config && config.demoSigning && config.programDeployed && !!config.mint;
  const actionsDisabled = !ready || busyKey !== null;
  const roleInfo = (name: RoleName) => config?.roles.find((r) => r.role === name) ?? null;
  const wallet = roleInfo(role);
  const brandTokens = roleInfo("brand")?.tokens ?? null;

  const campaign = detail?.campaign ?? null;
  const campaignActive = campaign?.status === "active";
  const openProposal = view.kind === "proposal" ? (proposals.find((p) => p.id === view.id) ?? null) : null;
  const unsettled = detail?.claims.filter((c) => c.status === "pending" || c.status === "challenged").length ?? 0;
  const pastDeadline = !!campaign && campaign.deadline <= chainNow;

  const showClaimForm = (role === "creator" || failureLab) && !!detail && campaignActive;
  const showClose = (role === "brand" || failureLab) && !!campaign && campaignActive;
  const closeReady = pastDeadline && unsettled === 0;

  const openDeal = (address: string) => {
    setSelected(address);
    setView({ kind: "deal" });
  };

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[264px_minmax(0,1fr)]">
      {/* Sidebar: who you are, and every deal with what it holds */}
      <aside className="flex flex-col border-b border-line bg-raised lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <div className="flex h-14 items-center px-5">
          <span className="text-base font-semibold">Unchased</span>
        </div>

        <div className="px-3">
          <div className="px-2 text-xs text-muted">Viewing as</div>
          <div className="mt-2 grid grid-cols-3 gap-0.5 rounded-lg border border-line bg-page p-0.5" role="group" aria-label="Viewing as">
            {ROLES.map((item) => (
              <button
                key={item.role}
                type="button"
                aria-pressed={role === item.role}
                onClick={() => setRole(item.role)}
                className={`h-8 rounded-md text-[13px] transition-colors duration-150 ease-out ${
                  role === item.role ? "bg-surface font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]" : "text-sub hover:text-ink"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="mt-3 px-2">
            {wallet?.address ? (
              <>
                <div className="text-base font-medium leading-6">
                  {wallet.tokens !== null ? formatMoney(wallet.tokens, token.decimals) : "0.00"}
                  <span className="ml-1 text-xs font-normal text-muted">{token.symbol}</span>
                </div>
                <div className="text-xs text-muted">
                  In wallet <span className="font-mono">{shortKey(wallet.address)}</span>, {(wallet.sol ?? 0).toFixed(3)} SOL for fees
                </div>
              </>
            ) : (
              <div className="text-xs text-muted">No wallet yet. Run setup first</div>
            )}
          </div>
        </div>

        {role === "brand" && (
          <div className="mt-5 px-5">
            <Button className="w-full" onClick={() => setView({ kind: "newDeal" })}>
              <Icon name="plus" />
              New deal
            </Button>
          </div>
        )}

        <nav className="mt-6 flex-1 px-3" aria-label="Deals">
          {proposals.length > 0 && (
            <>
              <div className="px-2 text-xs text-muted">Awaiting signature</div>
              <ul className="mb-6 mt-2 space-y-0.5">
                {proposals.map((proposal) => (
                  <li key={proposal.id}>
                    <DealRow
                      title={proposal.title}
                      sub={
                        proposal.status === "declined"
                          ? "Declined by the creator"
                          : `${formatMoney(maxPayout(proposal.terms), token.decimals)} to escrow`
                      }
                      dot={proposal.status === "declined" ? "bg-danger" : "bg-warn"}
                      active={view.kind === "proposal" && view.id === proposal.id}
                      onClick={() => setView({ kind: "proposal", id: proposal.id })}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="px-2 text-xs text-muted">Deals</div>
          {campaigns.length === 0 ? (
            <div className="mt-2 px-2 text-[13px] text-sub">None yet</div>
          ) : (
            <ul className="mt-2 space-y-0.5">
              {campaigns.map((item) => {
                const held = BigInt(item.totalFunded) - BigInt(item.totalPaid) - BigInt(item.totalRefunded);
                const closed = item.status === "closed";
                return (
                  <li key={item.address}>
                    <DealRow
                      title={dealTitle(item)}
                      sub={
                        closed
                          ? `Closed, ${formatMoney(item.totalPaid, token.decimals)} paid`
                          : `${formatMoney(held > 0n ? held : 0n, token.decimals)} held`
                      }
                      dot={closed ? "bg-unearned" : "bg-escrow"}
                      active={view.kind === "deal" && selected === item.address}
                      onClick={() => openDeal(item.address)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        <div className="space-y-3 border-t border-line px-5 py-4 text-xs text-muted">
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 accent-escrow"
              checked={failureLab}
              onChange={(e) => setFailureLab(e.target.checked)}
            />
            <span>
              <span className="text-sub">Failure lab</span>
              <span className="block">Let this role try every action, to show what the program refuses</span>
            </span>
          </label>
          <div>
            Solana {token.cluster}, test funds only
            {config?.programId && (
              <div className="mt-1">
                <ExplorerLink href={explorerAddress(config.programId, token.cluster)}>Program {shortKey(config.programId)}</ExplorerLink>
              </div>
            )}
          </div>
        </div>
      </aside>

      <main className="min-w-0">
        <div className="mx-auto max-w-[1200px] space-y-6 px-6 py-6 lg:px-8 lg:py-8">
          {sample && <Banner tone="warn" title="Sample data" lines={["Nothing on this page is on-chain, and its buttons send nothing."]} />}
          {overviewError && <Banner tone="danger" title="Could not read from the cluster" lines={[overviewError]} />}
          {config && config.problems.length > 0 && (
            <Banner tone="warn" title="Setup is not finished, so nothing can be signed yet" lines={config.problems} />
          )}

          {notice && (
            <div
              role="status"
              className={`flex flex-wrap items-start justify-between gap-x-6 gap-y-2 rounded-xl border px-5 py-3 ${
                notice.ok ? "border-escrow/20 bg-escrow-tint" : "border-danger/20 bg-danger-tint"
              }`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <Icon name={notice.ok ? "check" : "alert"} className={`mt-0.5 ${notice.ok ? "text-escrow" : "text-danger"}`} />
                <div className="min-w-0">
                  <div className="font-medium">{notice.title}</div>
                  {notice.detail && <div className="mt-0.5 text-[13px] text-sub">{notice.detail}</div>}
                </div>
              </div>
              <div className="flex items-center gap-4">
                {notice.explorerUrl && <ExplorerLink href={notice.explorerUrl}>Transaction</ExplorerLink>}
                <button
                  type="button"
                  aria-label="Dismiss"
                  className="rounded p-1 text-sub transition-colors duration-150 ease-out hover:text-ink"
                  onClick={() => setNotice(null)}
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>
          )}

          {view.kind === "newDeal" && (
            <DealForm
              decimals={token.decimals}
              symbol={token.symbol}
              brandTokens={brandTokens}
              busy={busyKey === "propose"}
              onCancel={() => setView({ kind: "deal" })}
              onSubmit={(draft: DealDraft) => void proposalOp("propose", { op: "create", ...draft }, "Sent to the creator to sign")}
            />
          )}

          {view.kind === "proposal" &&
            (openProposal ? (
              <ProposalPanel
                proposal={openProposal}
                token={token}
                role={role}
                failureLab={failureLab}
                brandTokens={brandTokens}
                busyKey={busyKey}
                signDisabled={actionsDisabled}
                onSign={() => void run(`sign:${openProposal.id}`, { action: "createCampaign", params: { proposalId: openProposal.id } })}
                onDecline={() => void proposalOp(`decline:${openProposal.id}`, { op: "decline", id: openProposal.id }, "Proposal declined")}
                onWithdraw={() => void proposalOp(`withdraw:${openProposal.id}`, { op: "withdraw", id: openProposal.id }, "Proposal removed")}
              />
            ) : (
              <Panel>
                <p className="text-sub">That proposal is no longer open. It was signed, withdrawn, or lost when the server restarted.</p>
              </Panel>
            ))}

          {view.kind === "deal" && (
            <>
              {detailError && <Banner tone="danger" title="Could not load the deal" lines={[detailError]} />}

              {!selected && (
                <EmptyState
                  role={role}
                  waiting={proposals.filter((p) => p.status === "awaitingCreator")}
                  onNewDeal={() => setView({ kind: "newDeal" })}
                  onOpenProposal={(id) => setView({ kind: "proposal", id })}
                />
              )}

              {selected && !detail && !detailError && <p className="text-sub">Reading the deal from the chain</p>}

              {detail && campaign && (
                <>
                  <DealHeader campaign={campaign} token={token} />

                  <EscrowStatement
                    detail={detail}
                    token={token}
                    chainNow={chainNow}
                    role={role}
                    action={
                      showClose && closeReady ? (
                        <Button
                          variant="primary"
                          size="sm"
                          busy={busyKey === "close"}
                          disabled={actionsDisabled}
                          onClick={() => void run("close", { action: "closeCampaign", campaign: campaign.address, signer: role })}
                        >
                          Close deal and refund {formatMoney(BigInt(campaign.totalFunded) - BigInt(campaign.totalPaid), token.decimals)}
                        </Button>
                      ) : undefined
                    }
                  />

                  <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
                    <div className="min-w-0 space-y-6">
                      <ClaimsPanel
                        detail={detail}
                        token={token}
                        chainNow={chainNow}
                        role={role}
                        failureLab={failureLab}
                        busyKey={busyKey}
                        disabled={actionsDisabled}
                        onAction={(key, body) => void run(key, body)}
                      />
                      <TermsPanel campaign={campaign} token={token} />
                      <ActivityPanel detail={detail} token={token} />
                    </div>

                    <div className="space-y-6">
                      {showClaimForm && (
                        <ClaimForm
                          campaign={campaign}
                          claims={detail.claims}
                          decimals={token.decimals}
                          symbol={token.symbol}
                          busy={busyKey === "submit"}
                          disabled={actionsDisabled}
                          onSubmit={(body) => void run("submit", { ...body, signer: role })}
                        />
                      )}

                      {/* Connectors (CONNECTORS.md): tracked link, clicks, brand-reported conversions, auto-filed claims. */}
                      {campaignActive && <TrackedLinksPanel campaign={campaign} decimals={token.decimals} disabled={!ready} />}

                      {showClose && !closeReady && (
                        <Panel title="Close deal">
                          <p className="text-[13px] text-sub">
                            Closing returns everything unclaimed to the brand. It opens once both of these are true
                          </p>
                          <ul className="mt-3 space-y-2 text-[13px]">
                            <Check done={pastDeadline}>
                              {pastDeadline ? "The deadline has passed" : `Deadline in ${formatDuration(campaign.deadline - chainNow)}`}
                            </Check>
                            <Check done={unsettled === 0}>
                              {unsettled === 0 ? "No open claims" : `${unsettled} open claim${unsettled === 1 ? "" : "s"} to settle first`}
                            </Check>
                          </ul>
                          {failureLab && (
                            <Button
                              className="mt-4"
                              size="sm"
                              busy={busyKey === "close"}
                              disabled={actionsDisabled}
                              onClick={() => void run("close", { action: "closeCampaign", campaign: campaign.address, signer: role })}
                            >
                              Close deal early
                            </Button>
                          )}
                        </Panel>
                      )}

                      <PartiesPanel campaign={campaign} token={token} />
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function DealRow({ title, sub, dot, active, onClick }: { title: string; sub: string; dot: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={`grid w-full grid-cols-[8px_minmax(0,1fr)] items-start gap-x-3 rounded-lg px-2 py-2 text-left transition-colors duration-150 ease-out ${
        active ? "bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.06)]" : "hover:bg-page"
      }`}
    >
      <span className={`mt-1.5 h-2 w-2 rounded-full ${dot}`} aria-hidden />
      <span className="min-w-0">
        <span className={`block truncate ${active ? "font-medium text-ink" : "text-ink"}`}>{title}</span>
        <span className="block truncate text-xs text-muted">{sub}</span>
      </span>
    </button>
  );
}

function Banner({ tone, title, lines }: { tone: "warn" | "danger"; title: string; lines: string[] }) {
  return (
    <div
      role="alert"
      className={`rounded-xl border px-5 py-3 ${tone === "warn" ? "border-warn/20 bg-warn-tint" : "border-danger/20 bg-danger-tint"}`}
    >
      <div className="flex items-center gap-3 font-medium">
        <Icon name="alert" className={tone === "warn" ? "text-warn" : "text-danger"} />
        {title}
      </div>
      <ul className="ml-7 mt-1 space-y-0.5 text-[13px] text-sub">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

function Check({ done, children }: { done: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <span className={`mt-0.5 flex h-4 w-4 items-center justify-center rounded-full ${done ? "bg-escrow text-white" : "border border-line-strong"}`}>
        {done && <Icon name="check" size={10} />}
      </span>
      <span className={done ? "text-ink" : "text-sub"}>{children}</span>
    </li>
  );
}

function EmptyState({
  role,
  waiting,
  onNewDeal,
  onOpenProposal,
}: {
  role: RoleName;
  waiting: ProposalView[];
  onNewDeal: () => void;
  onOpenProposal: (id: string) => void;
}) {
  const first = waiting[0];
  return (
    <div className="max-w-xl py-10">
      <h1 className="text-2xl font-medium leading-8">No deals yet</h1>
      {role === "brand" && (
        <>
          <p className="mt-2 text-sub">
            Write the terms of a sponsorship and send them to the creator. When they sign, the most the deal can pay is locked
            in escrow, and it pays out as claims go unchallenged.
          </p>
          <Button variant="primary" className="mt-5" onClick={onNewDeal}>
            <Icon name="plus" />
            New deal
          </Button>
        </>
      )}
      {role === "creator" &&
        (first ? (
          <>
            <p className="mt-2 text-sub">A brand has sent you terms to review. Nothing is locked in until you sign.</p>
            <Button variant="primary" className="mt-5" onClick={() => onOpenProposal(first.id)}>
              Review {first.title}
            </Button>
          </>
        ) : (
          <p className="mt-2 text-sub">When a brand proposes a deal it appears here for you to review and sign.</p>
        ))}
      {role === "arbiter" && <p className="mt-2 text-sub">Disputed claims appear here once a deal is signed and a brand challenges a claim.</p>}
    </div>
  );
}
