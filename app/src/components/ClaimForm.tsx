"use client";

import { useEffect, useMemo, useState } from "react";

import type { ActionBody } from "@/lib/api";
import { estimatePayout, parseInteger, termName, termRule } from "@/lib/unchased/format";
import type { CampaignView, ClaimView } from "@/lib/unchased/types";

import { Button, Field, Money, Panel, inputBase, inputClass } from "./ui";

const MAX_EVIDENCE_CHARS = 280;

export function ClaimForm({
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
  const unit = term?.unit || "units";

  // Suggest the next unused report number for the chosen term (a used one is rejected as a duplicate).
  const nextPeriod = useMemo(() => {
    const used = claims.filter((claim) => claim.termIndex === termIndex).map((claim) => claim.period);
    return used.length ? Math.max(...used) + 1 : 1;
  }, [claims, termIndex]);

  useEffect(() => {
    setPeriod(String(nextPeriod));
  }, [nextPeriod, campaign.address]);

  // Start on the first term that can still take a claim, not one that is already settled.
  useEffect(() => {
    const open = campaign.terms.find((t) => !t.hasPending && BigInt(t.paid) < BigInt(t.max));
    setTermIndex(open?.index ?? 0);
    setValue("");
    setEvidence("");
    // Only when the deal changes: the choice must not jump while someone is filling the form in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign.address]);

  if (!term) return null;

  const effectiveValue = isGate ? "1" : value;
  let claimedValue: bigint | null = null;
  let inputError: string | null = null;
  try {
    if (effectiveValue.trim() !== "") claimedValue = parseInteger(effectiveValue, "The reported number");
  } catch (cause) {
    inputError = (cause as Error).message;
  }
  if (!/^\d+$/.test(period.trim())) inputError = inputError ?? "The report number must be a whole number";

  const estimate = claimedValue !== null ? estimatePayout(term, claimedValue) : null;
  const warning = inputError
    ? null
    : estimate?.reason
      ? `${estimate.reason}. You can still send it and the program will refuse it`
      : term.hasPending
        ? "This term already has an open claim. You can still send this one and the program will refuse it"
        : null;

  const submit = () => {
    if (claimedValue === null || inputError) return;
    onSubmit({
      action: "submitClaim",
      campaign: campaign.address,
      params: { termIndex, period: Number(period), claimedValue: claimedValue.toString(), evidence },
    });
  };

  return (
    <Panel title="File a claim">
      <div className="space-y-4">
        <Field label="Term" hint={termRule(term.kind, decimals, term.unit)}>
          <select className={inputClass} value={termIndex} onChange={(e) => setTermIndex(Number(e.target.value))}>
            {campaign.terms.map((t) => (
              <option key={t.index} value={t.index}>
                {termName(t)}
              </option>
            ))}
          </select>
        </Field>

        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          {isGate ? (
            <Field label="What you are reporting">
              <div className="flex h-9 items-center rounded-lg bg-raised px-3 text-sub">The condition is met</div>
            </Field>
          ) : (
            <Field
              label={term.kind.type === "perUnit" ? `Total ${unit} so far` : `${unit[0].toUpperCase()}${unit.slice(1)} reached`}
              hint={term.kind.type === "perUnit" ? "The running total, not only the new ones" : undefined}
            >
              <input className={inputClass} inputMode="numeric" value={value} placeholder="0" onChange={(e) => setValue(e.target.value)} />
            </Field>
          )}
          <Field label="Report no.">
            <input className={inputClass} inputMode="numeric" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
        </div>

        <Field label="Evidence" hint="A link or a short note. Published with the claim so the brand can check it before the window closes">
          <textarea
            className={`${inputBase} block h-20 resize-none py-2`}
            value={evidence}
            maxLength={MAX_EVIDENCE_CHARS}
            placeholder="https://"
            onChange={(e) => setEvidence(e.target.value)}
          />
        </Field>

        <div className="flex items-end justify-between gap-4 border-t border-line pt-4">
          <div>
            <div className="text-[13px] text-sub">Estimated payout</div>
            <div className="mt-1 text-xl font-medium leading-7">
              {estimate ? <Money value={estimate.payout} decimals={decimals} symbol={symbol} /> : <span className="text-muted">0.00</span>}
            </div>
          </div>
          <Button variant="primary" busy={busy} disabled={disabled || claimedValue === null || !!inputError} onClick={submit}>
            File claim
          </Button>
        </div>

        {inputError && <p className="text-[13px] text-danger">{inputError}</p>}
        {warning && <p className="text-[13px] text-warn">{warning}</p>}
      </div>
    </Panel>
  );
}
