"use client";

import { useCallback, useEffect, useState } from "react";

import { termName, termRule } from "@/lib/unchased/format";
import type { CampaignView, TermView } from "@/lib/unchased/types";

import { Button, ExplorerLink, Panel, Tag, type Tone } from "./ui";

// Mirrors LinkView / ClaimAttempt from lib/server/connectors (server-only, so not imported here).
interface ClaimAttempt {
  status: "filed" | "waiting" | "nothingNew" | "capReached" | "closed" | "failed";
  message: string;
  at: number;
  conversions: number;
  period?: number;
  claimedValue?: string;
  explorerUrl?: string;
}

interface TrackedLink {
  code: string;
  url: string;
  campaign: string;
  termIndex: number;
  clicks: number;
  conversions: number;
  lastClaim: ClaimAttempt | null;
}

const POLL_MS = 3_000;

const CLAIM_TAG: Record<ClaimAttempt["status"], { tone: Tone; label: string }> = {
  filed: { tone: "green", label: "Claim filed" },
  waiting: { tone: "amber", label: "Waiting" },
  nothingNew: { tone: "neutral", label: "Up to date" },
  capReached: { tone: "neutral", label: "Cap reached" },
  closed: { tone: "neutral", label: "Deal ended" },
  failed: { tone: "red", label: "Not filed" },
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => null)) as (T & { ok?: boolean; error?: { message: string } }) | null;
  if (!response.ok || !body || body.ok === false) {
    throw new Error(body?.error?.message ?? `The request failed (${response.status}).`);
  }
  return body;
}

/**
 * Tracked links for a deal's per-unit terms. Clicks are counted by Solana Campaigns, conversions are
 * reported by the brand's server, and claims are filed from those numbers, so the creator
 * never types one in. Renders nothing when the deal has no per-unit term.
 */
export function TrackedLinksPanel({
  campaign,
  decimals,
  disabled = false,
}: {
  campaign: CampaignView;
  /** Token decimals, for showing the rate. */
  decimals: number;
  disabled?: boolean;
}) {
  const [links, setLinks] = useState<TrackedLink[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  const refresh = useCallback(async () => {
    try {
      const body = await request<{ links: TrackedLink[] }>(`/api/links?campaign=${encodeURIComponent(campaign.address)}`);
      setLinks(body.links);
    } catch {
      // Keep showing the last known numbers; the next poll retries.
    }
  }, [campaign.address]);

  useEffect(() => {
    setOrigin(window.location.origin);
    setLinks([]);
    setError(null);
    void refresh();
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const perUnitTerms = campaign.terms.filter((term) => term.kind.type === "perUnit");
  if (perUnitTerms.length === 0) return null;

  const act = async (key: string, url: string, body?: unknown) => {
    setBusy(key);
    setError(null);
    try {
      await request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      setError((cause as Error).message);
    }
    await refresh();
    setBusy(null);
  };

  const copy = async (code: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(code);
      setTimeout(() => setCopied((current) => (current === code ? null : current)), 1500);
    } catch {
      setError("Could not copy. Select the link and copy it by hand.");
    }
  };

  return (
    <Panel title="Tracked conversions" aside="Counted for you, not typed in">
      <div className="space-y-6">
        {perUnitTerms.map((term) => {
          const link = links.find((candidate) => candidate.termIndex === term.index);
          return (
            <TermBlock
              key={term.index}
              term={term}
              link={link}
              origin={origin}
              decimals={decimals}
              busy={busy}
              disabled={disabled}
              copied={copied === link?.code}
              onCreate={() => void act(`create:${term.index}`, "/api/links", { campaign: campaign.address, termIndex: term.index })}
              onClaim={(code) => void act(`claim:${code}`, `/api/links/${code}/claim`)}
              onCopy={copy}
            />
          );
        })}

        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
      </div>
    </Panel>
  );
}

function TermBlock({
  term,
  link,
  origin,
  decimals,
  busy,
  disabled,
  copied,
  onCreate,
  onClaim,
  onCopy,
}: {
  term: TermView;
  link: TrackedLink | undefined;
  origin: string;
  decimals: number;
  busy: string | null;
  disabled: boolean;
  copied: boolean;
  onCreate: () => void;
  onClaim: (code: string) => void;
  onCopy: (code: string, text: string) => void;
}) {
  const unit = term.unit || "conversions";

  if (!link) {
    return (
      <div>
        <div className="text-sm font-medium">{termName(term)}</div>
        <p className="mt-1 text-[13px] text-sub">
          Share one link. Solana Campaigns counts the clicks, the brand reports each of the {unit} from its own server, and the
          claim files itself.
        </p>
        <div className="mt-3">
          <Button size="sm" variant="primary" busy={busy === `create:${term.index}`} disabled={disabled || busy !== null} onClick={onCreate}>
            Create tracked link
          </Button>
        </div>
      </div>
    );
  }

  const fullUrl = `${origin}${link.url}`;
  const claim = link.lastClaim;
  const tag = claim ? CLAIM_TAG[claim.status] : null;
  // Conversions recorded since the last attempt are not in any claim yet.
  const unclaimed = claim ? link.conversions - claim.conversions : link.conversions;

  return (
    <div>
      <div className="text-sm font-medium">{termName(term)}</div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-raised px-3 py-2 font-mono text-xs" title={fullUrl}>
          {fullUrl}
        </code>
        <Button size="sm" onClick={() => onCopy(link.code, fullUrl)}>
          {copied ? "Copied" : "Copy link"}
        </Button>
        <a
          href={link.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 items-center rounded-lg px-3 text-[13px] font-medium text-sub transition-colors duration-150 ease-out hover:bg-raised hover:text-ink"
        >
          Open as a visitor
        </a>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-4">
        <div>
          <dt className="text-xs text-muted">Clicks, counted by Solana Campaigns</dt>
          <dd className="text-2xl font-medium leading-8">{link.clicks.toLocaleString()}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{capitalise(unit)}, reported by the brand</dt>
          <dd className="text-2xl font-medium leading-8">{link.conversions.toLocaleString()}</dd>
        </div>
      </dl>

      <div className="mt-4 border-t border-line pt-4">
        {claim && tag ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone={tag.tone}>{tag.label}</Tag>
              <span className="text-xs text-muted">Source: tracked conversions</span>
              {claim.explorerUrl && <ExplorerLink href={claim.explorerUrl}>View transaction</ExplorerLink>}
            </div>
            <p className="mt-2 text-[13px] text-sub">{claim.message}</p>
            {claim.status !== "filed" && unclaimed > 0 && (
              <p className="mt-1 text-[13px] text-sub">
                {unclaimed.toLocaleString()} recorded since then and not in a claim yet.
              </p>
            )}
          </>
        ) : (
          <p className="text-[13px] text-sub">
            No claim yet. The first reported conversion files one automatically at {termRule(term.kind, decimals, unit)}.
          </p>
        )}

        {link.conversions > 0 && (
          <div className="mt-3">
            <Button size="sm" busy={busy === `claim:${link.code}`} disabled={disabled || busy !== null} onClick={() => onClaim(link.code)}>
              File claim now
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
