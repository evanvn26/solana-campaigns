"use client";

import { useMemo, useState } from "react";

import type { ActionBody } from "@/lib/api";
import { formatUnits, maxPayout, parseInteger, parseUnits } from "@/lib/unchased/format";
import type { TermInput } from "@/lib/unchased/types";

import { Button, Card, Field, inputClass } from "./ui";

type TermType = TermInput["type"];

interface TermDraft {
  type: TermType;
  /** Token amount (gated flat, threshold bonus). */
  amount: string;
  /** Metric value that unlocks a threshold bonus. */
  threshold: string;
  /** Tokens per unit (per-unit). */
  rate: string;
  /** Maximum total payout (per-unit). */
  cap: string;
}

const MAX_TERMS = 4;

const DEFAULT_TERMS: TermDraft[] = [
  { type: "gatedFlat", amount: "500", threshold: "", rate: "", cap: "" },
  { type: "thresholdBonus", amount: "300", threshold: "100000", rate: "", cap: "" },
  { type: "perUnit", amount: "", threshold: "", rate: "2", cap: "400" },
];

const TYPE_LABELS: Record<TermType, string> = {
  gatedFlat: "Gated flat fee",
  thresholdBonus: "Threshold bonus",
  perUnit: "Per-unit rate",
};

function toTermInput(draft: TermDraft, decimals: number, position: number): TermInput {
  const label = `Term ${position}`;
  const amount = (text: string, what: string) => {
    try {
      return parseUnits(text, decimals).toString();
    } catch {
      throw new Error(`${label}: enter a valid ${what}`);
    }
  };
  switch (draft.type) {
    case "gatedFlat":
      return { type: "gatedFlat", amount: amount(draft.amount, "amount") };
    case "thresholdBonus": {
      let threshold: string;
      try {
        threshold = parseInteger(draft.threshold, "threshold").toString();
      } catch {
        throw new Error(`${label}: the threshold must be a whole number`);
      }
      return { type: "thresholdBonus", threshold, amount: amount(draft.amount, "amount") };
    }
    case "perUnit":
      return { type: "perUnit", rate: amount(draft.rate, "rate"), cap: amount(draft.cap, "cap") };
  }
}

export function CreateCampaignForm({
  decimals,
  symbol,
  brandTokens,
  busy,
  disabled,
  onSubmit,
}: {
  decimals: number;
  symbol: string;
  brandTokens: string | null;
  busy: boolean;
  disabled: boolean;
  onSubmit: (body: ActionBody) => void;
}) {
  const [terms, setTerms] = useState<TermDraft[]>(DEFAULT_TERMS);
  const [windowSecs, setWindowSecs] = useState("60");
  const [deadlineMins, setDeadlineMins] = useState("10");

  const parsed = useMemo(() => {
    try {
      const inputs = terms.map((draft, i) => toTermInput(draft, decimals, i + 1));
      return { inputs, total: maxPayout(inputs), error: null as string | null };
    } catch (cause) {
      return { inputs: null, total: null, error: (cause as Error).message };
    }
  }, [terms, decimals]);

  const update = (index: number, patch: Partial<TermDraft>) =>
    setTerms((current) => current.map((term, i) => (i === index ? { ...term, ...patch } : term)));

  const timingError =
    !/^\d+$/.test(windowSecs.trim()) || !/^\d+(\.\d+)?$/.test(deadlineMins.trim())
      ? "Enter the challenge window in seconds and the deadline in minutes."
      : null;
  const formError = parsed.error ?? timingError;

  const shortOfFunds =
    parsed.total !== null && brandTokens !== null && parsed.total > BigInt(brandTokens)
      ? `The brand wallet holds ${formatUnits(brandTokens, decimals)} ${symbol} — less than this escrow. The program will refuse it.`
      : null;

  const submit = () => {
    if (!parsed.inputs || formError) return;
    onSubmit({
      action: "createCampaign",
      params: {
        terms: parsed.inputs,
        challengeWindowSecs: Number(windowSecs),
        deadlineInSecs: Math.max(1, Math.round(Number(deadlineMins) * 60)),
      },
    });
  };

  return (
    <Card title="New campaign">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Encode the deal terms. The maximum possible payout is moved into escrow when you create the campaign.
        </p>

        <ol className="space-y-3">
          {terms.map((term, index) => (
            <li key={index} className="rounded border border-line p-3">
              <div className="mb-3 flex items-center gap-2">
                <span className="text-xs font-semibold text-muted">Term {index + 1}</span>
                <select
                  className={`${inputClass} max-w-[12rem]`}
                  value={term.type}
                  aria-label={`Term ${index + 1} type`}
                  onChange={(e) => update(index, { type: e.target.value as TermType })}
                >
                  {(Object.keys(TYPE_LABELS) as TermType[]).map((type) => (
                    <option key={type} value={type}>
                      {TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
                {terms.length > 1 && (
                  <button
                    type="button"
                    className="ml-auto text-xs text-muted underline underline-offset-2 hover:text-red-700"
                    onClick={() => setTerms((current) => current.filter((_, i) => i !== index))}
                  >
                    Remove
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                {term.type === "gatedFlat" && (
                  <Field label={`Amount (${symbol})`} hint="Paid once the creator confirms the gate is met.">
                    <input className={inputClass} inputMode="decimal" value={term.amount} onChange={(e) => update(index, { amount: e.target.value })} />
                  </Field>
                )}
                {term.type === "thresholdBonus" && (
                  <>
                    <Field label="Threshold (metric value)" hint="For example, 100000 views.">
                      <input className={inputClass} inputMode="numeric" value={term.threshold} onChange={(e) => update(index, { threshold: e.target.value })} />
                    </Field>
                    <Field label={`Bonus (${symbol})`}>
                      <input className={inputClass} inputMode="decimal" value={term.amount} onChange={(e) => update(index, { amount: e.target.value })} />
                    </Field>
                  </>
                )}
                {term.type === "perUnit" && (
                  <>
                    <Field label={`Rate (${symbol} per unit)`} hint="For example, 2 per signup.">
                      <input className={inputClass} inputMode="decimal" value={term.rate} onChange={(e) => update(index, { rate: e.target.value })} />
                    </Field>
                    <Field label={`Cap (${symbol})`}>
                      <input className={inputClass} inputMode="decimal" value={term.cap} onChange={(e) => update(index, { cap: e.target.value })} />
                    </Field>
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>

        {terms.length < MAX_TERMS && (
          <Button onClick={() => setTerms((current) => [...current, { type: "gatedFlat", amount: "", threshold: "", rate: "", cap: "" }])}>
            Add term
          </Button>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Challenge window (seconds)" hint="How long the brand has to dispute a claim.">
            <input className={inputClass} inputMode="numeric" value={windowSecs} onChange={(e) => setWindowSecs(e.target.value)} />
          </Field>
          <Field label="Deadline (minutes from now)" hint="After this, no new claims; the brand can close.">
            <input className={inputClass} inputMode="decimal" value={deadlineMins} onChange={(e) => setDeadlineMins(e.target.value)} />
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div>
            <div className="text-xs text-muted">Escrow required (maximum payout)</div>
            <div className="tabular text-lg font-semibold">
              {parsed.total !== null ? `${formatUnits(parsed.total, decimals)} ${symbol}` : "—"}
            </div>
          </div>
          <Button variant="primary" busy={busy} disabled={disabled || !!formError} onClick={submit}>
            Create and fund escrow
          </Button>
        </div>

        {formError && <p className="text-sm text-red-700">{formError}</p>}
        {!formError && shortOfFunds && <p className="text-sm text-amber-800">{shortOfFunds}</p>}
      </div>
    </Card>
  );
}
