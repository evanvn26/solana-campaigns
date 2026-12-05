"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { getJson, postAction, type ActionBody, type ActionResult } from "@/lib/api";
import { explorerAddress, formatDuration, formatUnits, shortKey } from "@/lib/unchased/format";
import type { ActionName, AppConfigView, CampaignDetail, CampaignView, RoleName } from "@/lib/unchased/types";

import { CampaignSummary, ClaimsPanel, TermsPanel, TimelinePanel, type TokenInfo } from "./CampaignPanels";
import { CreateCampaignForm } from "./CreateCampaignForm";
import { SubmitClaimForm } from "./SubmitClaimForm";
import { Badge, Button, Card, ExplorerLink } from "./ui";

const OVERVIEW_POLL_MS = 10_000;
const DETAIL_POLL_MS = 4_000;

const ROLE_TABS: { role: RoleName; label: string; blurb: string }[] = [
  { role: "brand", label: "Brand", blurb: "Funds the escrow, can challenge claims, gets unearned budget back." },
  { role: "creator", label: "Creator", blurb: "Files claims against the terms and is paid from escrow." },
  { role: "arbiter", label: "Arbiter", blurb: "Neutral reviewer named at signing. Rules on challenged claims." },
];

const ACTION_DONE: Record<ActionName, string> = {
  createCampaign: "Campaign created and escrow funded",
  submitClaim: "Claim filed",
  challengeClaim: "Claim challenged — funds stay locked until the arbiter rules",
  resolveClaim: "Claim resolved",
  finalizeClaim: "Claim finalized — payout released from escrow",
  closeCampaign: "Campaign closed — unearned escrow refunded to the brand",
};

interface Notice {
  action: ActionName;
  result: ActionResult;
}

export function Dashboard() {
  const [role, setRole] = useState<RoleName>("brand");
  const [anyRole, setAnyRole] = useState(false);
  const [config, setConfig] = useState<AppConfigView | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignView[]>([]);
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
      const list = await getJson<{ campaigns: CampaignView[] }>("/api/campaigns");
      setCampaigns(list.campaigns);
      setSelected((current) => current ?? list.campaigns[0]?.address ?? null);
    } catch (cause) {
      setOverviewError(`Could not list campaigns: ${(cause as Error).message}`);
    }
  }, []);

  const refreshDetail = useCallback(async (address: string) => {
    try {
      const next = await getJson<CampaignDetail>(`/api/campaign?address=${encodeURIComponent(address)}`);
      if (selectedRef.current !== address) return; // The user switched campaign while this was in flight.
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

  const run = useCallback(
    async (key: string, body: ActionBody) => {
      setBusyKey(key);
      setNotice(null);
      const result = await postAction(body);
      setNotice({ action: body.action, result });
      if (result.ok && result.campaign) {
        setSelected(result.campaign); // The detail effect loads it.
      } else if (selectedRef.current) {
        await refreshDetail(selectedRef.current);
      }
      await refreshOverview();
      setBusyKey(null);
    },
    [refreshDetail, refreshOverview],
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
  const campaign = detail?.campaign ?? null;
  const campaignActive = campaign?.status === "active";

  const campaignOptions = [...campaigns];
  if (selected && !campaignOptions.some((c) => c.address === selected) && campaign) campaignOptions.unshift(campaign);

  const showCreate = role === "brand";
  const showSubmit = (role === "creator" || anyRole) && !!detail && !!campaign;
  const showClose = (role === "brand" || anyRole) && !!campaign;
  const challengedCount = detail?.claims.filter((c) => c.status === "challenged").length ?? 0;
  const unsettledCount = detail?.claims.filter((c) => c.status === "pending" || c.status === "challenged").length ?? 0;

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Unchased</h1>
          <p className="text-sm text-muted">
            Sponsorship money escrowed at signing, released on verified or uncontested performance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
          <Badge tone="blue">{token.cluster}</Badge>
          {config?.programId && (
            <ExplorerLink href={explorerAddress(config.programId, token.cluster)}>
              Program {shortKey(config.programId)}
            </ExplorerLink>
          )}
          {config?.mint && (
            <ExplorerLink href={explorerAddress(config.mint, token.cluster)}>
              {token.symbol} mint {shortKey(config.mint)}
            </ExplorerLink>
          )}
          <Badge tone="amber">Demo signing — test funds only</Badge>
        </div>
      </header>

      {/* Setup problems */}
      {overviewError && (
        <div role="alert" className="mt-4 rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
          Could not read from the cluster: {overviewError}
        </div>
      )}
      {config && config.problems.length > 0 && (
        <div role="alert" className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <div className="font-medium">Setup is not finished</div>
          <ul className="mt-1 list-disc pl-5">
            {config.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Role tabs */}
      <nav className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Acting as">
        {ROLE_TABS.map((tab) => {
          const info = roleInfo(tab.role);
          const active = role === tab.role;
          return (
            <button
              key={tab.role}
              type="button"
              aria-pressed={active}
              onClick={() => setRole(tab.role)}
              className={`rounded-lg border px-4 py-3 text-left transition-colors ${
                active ? "border-escrow bg-white ring-1 ring-escrow" : "border-line bg-white/50 hover:bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{tab.label}</span>
                {info?.address && <span className="font-mono text-xs text-muted">{shortKey(info.address)}</span>}
              </div>
              <div className="mt-0.5 text-xs text-muted">{tab.blurb}</div>
              <div className="tabular mt-2 text-xs">
                {info?.address
                  ? `${info.tokens !== null ? `${formatUnits(info.tokens, token.decimals)} ${token.symbol}` : "—"} · ${(info.sol ?? 0).toFixed(3)} SOL`
                  : "No keypair yet"}
              </div>
            </button>
          );
        })}
      </nav>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">Campaign</span>
          <select
            className="rounded border border-line bg-white px-2.5 py-1.5 text-sm"
            value={selected ?? ""}
            onChange={(e) => setSelected(e.target.value || null)}
          >
            {campaignOptions.length === 0 && <option value="">No campaigns yet</option>}
            {campaignOptions.map((c) => (
              <option key={c.address} value={c.address}>
                #{c.campaignId} — {c.status === "active" ? "active" : "closed"} — {formatUnits(c.totalFunded, token.decimals)}{" "}
                {token.symbol}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={anyRole} onChange={(e) => setAnyRole(e.target.checked)} />
          Failure lab: let the current role attempt any action (to show wrong-signer rejections)
        </label>
      </div>

      {/* Result of the last action */}
      {notice && (
        <div
          role="status"
          className={`mt-4 flex flex-wrap items-start justify-between gap-3 rounded border px-4 py-3 text-sm ${
            notice.result.ok ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-900"
          }`}
        >
          <div className="min-w-0">
            {notice.result.ok ? (
              <div className="font-medium">{ACTION_DONE[notice.action]}.</div>
            ) : (
              <>
                <div className="font-medium">{notice.result.error?.message ?? "The transaction failed."}</div>
                <div className="mt-0.5 text-xs">
                  {notice.result.signature
                    ? "No funds moved. The rejected transaction is recorded on-chain."
                    : "No funds moved. Nothing was sent to the cluster."}
                  {notice.result.error?.name ? ` (${notice.result.error.name})` : ""}
                </div>
              </>
            )}
          </div>
          <div className="flex items-center gap-3">
            {notice.result.explorerUrl && <ExplorerLink href={notice.result.explorerUrl}>View transaction</ExplorerLink>}
            <button type="button" className="text-xs underline underline-offset-2" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Role actions */}
        <div className="space-y-5 lg:col-span-5">
          {showCreate && (
            <CreateCampaignForm
              decimals={token.decimals}
              symbol={token.symbol}
              brandTokens={roleInfo("brand")?.tokens ?? null}
              busy={busyKey === "create"}
              disabled={actionsDisabled}
              onSubmit={(body) => void run("create", { ...body, signer: "brand" })}
            />
          )}

          {role === "creator" && !campaign && (
            <Card title="File a claim">
              <p className="text-sm text-muted">
                {selected ? "Loading the campaign…" : "No campaign yet. The brand creates and funds one first."}
              </p>
            </Card>
          )}

          {showSubmit && detail && campaign && (
            <SubmitClaimForm
              campaign={campaign}
              claims={detail.claims}
              decimals={token.decimals}
              symbol={token.symbol}
              busy={busyKey === "submit"}
              disabled={actionsDisabled}
              onSubmit={(body) => void run("submit", { ...body, signer: role })}
            />
          )}

          {role === "arbiter" && (
            <Card title="Disputes to review">
              <p className="text-sm">
                {!campaign
                  ? "No campaign selected."
                  : challengedCount === 0
                    ? "Nothing is waiting for a ruling on this campaign."
                    : `${challengedCount} challenged claim${challengedCount === 1 ? " is" : "s are"} waiting for your ruling.`}
              </p>
              <p className="mt-2 text-sm text-muted">
                Challenged claims appear in the Claims list with Approve and Reject. Approving pays the creator from
                escrow; rejecting leaves the funds in escrow and frees the term for a new claim.
              </p>
            </Card>
          )}

          {showClose && campaign && (
            <Card title="Close campaign">
              <p className="text-sm text-muted">
                After the deadline, once every claim is settled, closing sends everything that was not earned back to
                the brand.
              </p>
              <ul className="mt-3 space-y-1 text-sm">
                <li>
                  {campaign.status === "closed"
                    ? "This campaign is already closed."
                    : campaign.deadline - chainNow > 0
                      ? `Deadline in ${formatDuration(campaign.deadline - chainNow)}.`
                      : "Deadline has passed."}
                </li>
                {campaignActive && (
                  <li>
                    {unsettledCount === 0
                      ? "No unsettled claims."
                      : `${unsettledCount} unsettled claim${unsettledCount === 1 ? "" : "s"} — these block closing.`}
                  </li>
                )}
              </ul>
              <div className="mt-4">
                <Button
                  variant="primary"
                  busy={busyKey === "close"}
                  disabled={actionsDisabled || !campaignActive}
                  onClick={() => void run("close", { action: "closeCampaign", campaign: campaign.address, signer: role })}
                >
                  Close and refund{" "}
                  {formatUnits(BigInt(campaign.totalFunded) - BigInt(campaign.totalPaid), token.decimals)} {token.symbol}
                </Button>
              </div>
            </Card>
          )}
        </div>

        {/* Campaign state */}
        <div className="space-y-5 lg:col-span-7">
          {detailError && (
            <div role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
              Could not load the campaign: {detailError}
            </div>
          )}
          {!selected && (
            <Card>
              <p className="text-sm text-muted">
                No campaigns yet. Switch to the Brand tab and create one — the maximum payout is escrowed in the same
                transaction.
              </p>
            </Card>
          )}
          {selected && !detail && !detailError && (
            <Card>
              <p className="text-sm text-muted">Reading the campaign from the chain…</p>
            </Card>
          )}
          {detail && (
            <>
              <CampaignSummary detail={detail} token={token} chainNow={chainNow} />
              <TermsPanel campaign={detail.campaign} token={token} />
              <ClaimsPanel
                detail={detail}
                token={token}
                chainNow={chainNow}
                role={role}
                anyRole={anyRole}
                busyKey={busyKey}
                disabled={actionsDisabled}
                onAction={(key, body) => void run(key, body)}
              />
              <TimelinePanel timeline={detail.timeline} token={token} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
