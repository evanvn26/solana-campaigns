"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ActionBody } from "@/lib/api";
import { demoBackend, liveBackend, type ProposalBody } from "@/lib/backend";
import { getDemoEngine } from "@/lib/demo/engine";
import type { DemoStep, StepOutcome } from "@/lib/demo/script";
import { explorerAddress, formatDuration, formatMoney, maxPayout, shortKey } from "@/lib/unchased/format";
import type { AppConfigView, CampaignDetail, CampaignView, ProposalView, RoleName } from "@/lib/unchased/types";

import { ClaimForm } from "./ClaimForm";
import { DealForm, type DealDraft } from "./DealForm";
import { ActivityPanel, ClaimsPanel, DealHeader, EscrowStatement, TermsPanel, dealTitle, type TokenInfo } from "./DealView";
import { DemoGuide, DemoTrackedLinks } from "./DemoPanels";
import { ProposalPanel } from "./ProposalPanel";
import { TrackedLinksPanel } from "./TrackedLinksPanel";
import { Button, DemoContext, ExplorerLink, Icon, Panel } from "./ui";

const OVERVIEW_POLL_MS = 10_000;
const DETAIL_POLL_MS = 4_000;

const ROLES: { role: RoleName; label: string }[] = [
  { role: "brand", label: "Brand" },
  { role: "creator", label: "Creator" },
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
      return "Claim frozen for fraud review. Needs joint release";
    case "resolveClaim":
      return body.params?.approve ? "Released jointly and paid" : "Claim rejected. Nothing was paid";
    case "finalizeClaim":
      return "Payout released from escrow";
    case "closeCampaign":
      return "Deal closed. Unclaimed escrow refunded to the brand";
  }
}

/**
 * `live` reads the cluster through this app's route handlers and signs with the demo wallets.
 * `demo` runs the whole product in the browser (see lib/demo): no server, no cluster.
 */
export function Dashboard({ mode = "live" }: { mode?: "live" | "demo" }) {
  const engine = mode === "demo" ? getDemoEngine() : null;
  const backend = useMemo(() => (engine ? demoBackend(engine) : liveBackend), [engine]);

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

  // --- Polling: the backend is the only source of truth ------------------------------

  const refreshOverview = useCallback(async () => {
    try {
      const next = await backend.config();
      setConfig(next);
      setClock({ chainTime: next.chainTime, at: Date.now() });
      setOverviewError(null);
    } catch (cause) {
      setOverviewError((cause as Error).message);
      return;
    }
    try {
      setProposals(await backend.proposals());
    } catch {
      // Proposals are unsigned drafts; the next poll retries.
    }
    try {
      const list = await backend.campaigns();
      setCampaigns(list);
      setSelected((current) => current ?? list[0]?.address ?? null);
    } catch (cause) {
      setOverviewError(`Could not list deals: ${(cause as Error).message}`);
    }
  }, [backend]);

  const refreshDetail = useCallback(
    async (address: string) => {
      try {
        const next = await backend.detail(address);
        if (selectedRef.current !== address) return; // The user switched deal while this was in flight.
        setDetail(next);
        setClock({ chainTime: next.chainTime, at: Date.now() });
        setDetailError(null);
      } catch (cause) {
        if (selectedRef.current === address) setDetailError((cause as Error).message);
      }
    },
    [backend],
  );

  const refreshAll = useCallback(async () => {
    if (selectedRef.current) await refreshDetail(selectedRef.current);
    await refreshOverview();
  }, [refreshDetail, refreshOverview]);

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

  /** Sign and send one transaction, then re-read the state. */
  const run = useCallback(
    async (key: string, body: ActionBody) => {
      setBusyKey(key);
      setNotice(null);
      const result = await backend.action(body);
      if (result.ok) {
        setNotice({ ok: true, title: doneMessage(body), explorerUrl: result.explorerUrl });
      } else {
        setNotice({
          ok: false,
          title: result.error?.message ?? "The transaction failed",
          detail: `${result.signature ? "No funds moved. The refusal is on the record" : "No funds moved. Nothing was sent"}${
            result.error?.name ? ` (${result.error.name})` : ""
          }`,
          explorerUrl: result.explorerUrl,
        });
      }
      if (result.ok && result.campaign) {
        setSelected(result.campaign); // The detail effect loads it.
        setView({ kind: "deal" });
      }
      await refreshAll();
      setBusyKey(null);
    },
    [backend, refreshAll],
  );

  /** Draft, decline or withdraw a proposal. No transaction, no money. */
  const proposalOp = useCallback(
    async (key: string, body: ProposalBody, done: string) => {
      setBusyKey(key);
      setNotice(null);
      const result = await backend.proposal(body);
      setNotice(result.ok ? { ok: true, title: done } : { ok: false, title: result.error?.message ?? "That did not work" });
      if (result.ok) {
        setView(body.op === "create" && result.proposal ? { kind: "proposal", id: result.proposal.id } : { kind: "deal" });
      }
      await refreshOverview();
      setBusyKey(null);
    },
    [backend, refreshOverview],
  );

  // --- Demo walkthrough ----------------------------------------------------------------

  const onDemoStep = (step: DemoStep, outcome: StepOutcome) => {
    setRole(step.role);
    setNotice({ ok: outcome.ok, title: outcome.title, detail: outcome.detail });
    if (outcome.open?.kind === "deal") {
      setSelected(outcome.open.address);
      setView({ kind: "deal" });
    } else if (outcome.open?.kind === "proposal") {
      setView({ kind: "proposal", id: outcome.open.id });
    }
    void refreshAll();
  };

  const onDemoReset = () => {
    engine?.reset();
    setRole("brand");
    setView({ kind: "deal" });
    setSelected(null);
    setDetail(null);
    setCampaigns([]);
    setProposals([]);
    setNotice(null);
    void refreshOverview();
  };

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
    <DemoContext.Provider value={backend.demo}>
      <div className="min-h-screen lg:grid lg:grid-cols-[264px_minmax(0,1fr)]">
        {/* Sidebar: who you are, and every deal with what it holds */}
        <aside className="flex flex-col border-b border-line bg-raised lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-b-0 lg:border-r">
          <div className="flex h-14 items-center px-5">
            <span className="text-base font-semibold">Solana Campaigns</span>
          </div>

          <div className="px-3">
            <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-line bg-page p-0.5" role="group" aria-label="Viewing as">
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
            {wallet?.address && (
              <div className="mt-3 flex items-baseline justify-between gap-2 px-2">
                <span className="text-base font-medium leading-6">
                  {wallet.tokens !== null ? formatMoney(wallet.tokens, token.decimals) : "0.00"}
                  <span className="ml-1 text-xs font-normal text-muted">{token.symbol}</span>
                </span>
                <span className="font-mono text-xs text-muted">{shortKey(wallet.address)}</span>
              </div>
            )}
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
                            ? "Declined"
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

            {campaigns.length > 0 && (
              <>
                <div className="px-2 text-xs text-muted">Deals</div>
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
              </>
            )}
          </nav>

          <div className="space-y-2 border-t border-line px-5 py-4 text-xs text-muted">
            <label
              className="flex cursor-pointer items-center gap-2 text-sub"
              title="Let this role try every action, to show what the program refuses"
            >
              <input type="checkbox" className="accent-escrow" checked={failureLab} onChange={(e) => setFailureLab(e.target.checked)} />
              Failure lab
            </label>
            {backend.demo ? (
              <div>
                Simulated in this browser.{" "}
                <Link href="/" className="text-sub underline decoration-line-strong underline-offset-4 hover:text-ink">
                  Open the devnet app
                </Link>
              </div>
            ) : (
              <div className="space-y-1">
                <div>
                  Solana {token.cluster}, test funds.{" "}
                  <Link href="/demo" className="text-sub underline decoration-line-strong underline-offset-4 hover:text-ink">
                    Open the demo
                  </Link>
                </div>
                {config?.programId && (
                  <ExplorerLink href={explorerAddress(config.programId, token.cluster)}>Program {shortKey(config.programId)}</ExplorerLink>
                )}
              </div>
            )}
          </div>
        </aside>

        <main className="min-w-0">
          <div className="mx-auto max-w-[1240px] space-y-6 px-6 py-6 lg:px-8 lg:py-8">
            {engine && (
              <DemoGuide
                engine={engine}
                onRan={onDemoStep}
                onReset={onDemoReset}
                onSkip={(seconds) => {
                  engine.skip(seconds);
                  void refreshAll();
                }}
              />
            )}

            {overviewError && <Banner tone="danger" title="Could not read from the cluster" lines={[overviewError]} />}
            {config && config.problems.length > 0 && <Banner tone="warn" title="Setup is not finished" lines={config.problems} />}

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
                  <p className="text-sub">That proposal is no longer open</p>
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
                        <ActivityPanel detail={detail} token={token} />
                      </div>

                      <div className="space-y-6">
                        <TermsPanel campaign={campaign} token={token} />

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
                        {campaignActive && !engine && <TrackedLinksPanel campaign={campaign} decimals={token.decimals} disabled={!ready} />}
                        {campaignActive && engine && <DemoTrackedLinks engine={engine} campaign={campaign} onChange={() => void refreshAll()} />}

                        {showClose && !closeReady && (
                          <Panel title="Close deal">
                            <ul className="space-y-2 text-[13px]">
                              <Check done={pastDeadline}>
                                {pastDeadline ? "Deadline passed" : `Deadline in ${formatDuration(campaign.deadline - chainNow)}`}
                              </Check>
                              <Check done={unsettled === 0}>
                                {unsettled === 0 ? "No open claims" : `${unsettled} open claim${unsettled === 1 ? "" : "s"}`}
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
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </main>
      </div>
    </DemoContext.Provider>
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
        <span className={`block truncate text-ink ${active ? "font-medium" : ""}`}>{title}</span>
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
    <li className="flex items-center gap-2">
      <span className={`flex h-4 w-4 items-center justify-center rounded-full ${done ? "bg-escrow text-white" : "border border-line-strong"}`}>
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
    <div className="py-10">
      <h1 className="text-2xl font-medium leading-8">No deals yet</h1>
      {role === "brand" && (
        <Button variant="primary" className="mt-5" onClick={onNewDeal}>
          <Icon name="plus" />
          New deal
        </Button>
      )}
      {role === "creator" &&
        (first ? (
          <Button variant="primary" className="mt-5" onClick={() => onOpenProposal(first.id)}>
            Review {first.title}
          </Button>
        ) : (
          <p className="mt-2 text-sub">Deals a brand sends you appear here to sign</p>
        ))}
    </div>
  );
}
