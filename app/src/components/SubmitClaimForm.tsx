"use client";

import { useEffect, useMemo, useState } from "react";

import type { ActionBody } from "@/lib/api";
import { estimatePayout, formatUnits, parseInteger, termSummary, termTitle } from "@/lib/unchased/format";
import type { CampaignView, ClaimView } from "@/lib/unchased/types";

import { Button, Card, Field, inputClass } from "./ui";

export function SubmitClaimForm({
  campaign,
  claims,
  decimals,
  symbol,
  busy,
  disabled,
  onSubmit,
}: {
  campaign: CampaignView;
  claims: ClaimView[];
  decimals: number;
  symbol: string;
  busy: boolean;
  disabled: boolean;
  onSubmit: (body: ActionBody) => void;
}) {
  const [termIndex, setTermIndex] = useState(0);
  const [period, setPeriod] = useState("1");
  const [value, setValue] = useState("");
  const [evidence, setEvidence] = useState("");

  const term = campaign.terms[termIndex] ?? campaign.terms[0];
  const isGate = term?.kind.type === "gatedFlat";

  // Suggest the next unused period for the chosen term (a used period is rejected as a duplicate).
  const nextPeriod = useMemo(() => {
    const used = claims.filter((claim) => claim.termIndex === termIndex).map((claim) => claim.period);
    return used.length ? Math.max(...used) + 1 : 1;
  }, [claims, termIndex]);

  useEffect(() => {
    setPeriod(String(nextPeriod));
  }, [nextPeriod, campaign.address]);

  useEffect(() => {
    setTermIndex(0);
    setValue("");
    setEvidence("");
  }, [campaign.address]);

  if (!term) return null;

  const effectiveValue = isGate ? "1" : value;
  let claimedValue: bigint | null = null;
  let inputError: string | null = null;
  try {
    if (effectiveValue.trim() !== "") claimedValue = parseInteger(effectiveValue, "The claimed value");
  } catch (cause) {
    inputError = (cause as Error).message;
  }
  if (!/^\d+$/.test(period.trim())) inputError = inputError ?? "The period must be a whole number.";

  const estimate = claimedValue !== null ? estimatePayout(term, claimedValue) : null;

  const submit = () => {
    if (claimedValue === null || inputError) return;
    onSubmit({
      action: "submitClaim",
      campaign: campaign.address,
      params: { termIndex, period: Number(period), claimedValue: claimedValue.toString(), evidence },
    });
  };

  return (
    <Card title="File a claim">
      <div className="space-y-4">
        <Field label="Term" hint={termSummary(term.kind, decimals, symbol)}>
          <select className={inputClass} value={termIndex} onChange={(e) => setTermIndex(Number(e.target.value))}>
            {campaign.terms.map((t) => (
              <option key={t.index} value={t.index}>
                Term {t.index + 1} — {termTitle(t.kind)}
              </option>
            ))}
          </select>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Period" hint="One claim per term and period. Reusing a period is blocked as a duplicate.">
            <input className={inputClass} inputMode="numeric" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
          {isGate ? (
            <Field label="Claimed value" hint="Filing this claim states that the gate has been met.">
              <input className={`${inputClass} bg-stone-50 text-muted`} value="1 (gate met)" readOnly />
            </Field>
          ) : (
            <Field
              label={term.kind.type === "perUnit" ? "Total units so far (cumulative)" : "Metric value reached"}
              hint={term.kind.type === "perUnit" ? "Report the running total, not just the new units." : undefined}
            >
              <input className={inputClass} inputMode="numeric" value={value} placeholder="0" onChange={(e) => setValue(e.target.value)} />
            </Field>
          )}
        </div>

        <Field label="Evidence (link or note)" hint="Only its SHA-256 hash is stored on-chain.">
          <input className={inputClass} value={evidence} placeholder="https://…" onChange={(e) => setEvidence(e.target.value)} />
        </Field>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div>
            <div className="text-xs text-muted">Estimated payout</div>
            <div className="tabular text-lg font-semibold">
              {estimate ? `${formatUnits(estimate.payout, decimals)} ${symbol}` : "—"}
            </div>
          </div>
          <Button variant="primary" busy={busy} disabled={disabled || claimedValue === null || !!inputError} onClick={submit}>
            Submit claim
          </Button>
        </div>

        {inputError && <p className="text-sm text-red-700">{inputError}</p>}
        {!inputError && estimate?.reason && (
          <p className="text-sm text-amber-800">{estimate.reason}. You can still send it — the program will refuse it.</p>
        )}
        {!inputError && !estimate?.reason && term.hasPending && (
          <p className="text-sm text-amber-800">
            This term already has an unresolved claim. You can still send this one — the program will refuse it.
          </p>
        )}
      </div>
    </Card>
  );
}
