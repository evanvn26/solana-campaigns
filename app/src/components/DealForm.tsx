"use client";

import { useMemo, useState } from "react";

import { formatMoney, maxPayout, parseInteger, parseUnits } from "@/lib/unchased/format";
import type { TermInput } from "@/lib/unchased/types";

import { Button, Field, Icon, Money, Panel, inputClass } from "./ui";

type TermType = TermInput["type"];

interface TermDraft {
  name: string;
  type: TermType;
  /** Token amount (flat fee, bonus). */
  amount: string;
  /** Metric value that unlocks a bonus. */
  threshold: string;
  /** Tokens per unit. */
  rate: string;
  /** Maximum total payout for a per-unit term. */
  cap: string;
  /** What the metric counts: "views", "signups". */
  unit: string;
}

export interface DealDraft {
  title: string;
  terms: TermInput[];
  termNames: string[];
  termUnits: string[];
  challengeWindowSecs: number;
  deadlineInSecs: number;
}

const MAX_TERMS = 4;

const BLANK: TermDraft = { name: "", type: "gatedFlat", amount: "", threshold: "", rate: "", cap: "", unit: "" };

const DEFAULT_TERMS: TermDraft[] = [
  { ...BLANK, name: "Video goes live", type: "gatedFlat", amount: "500" },
  { ...BLANK, name: "100k views bonus", type: "thresholdBonus", amount: "300", threshold: "100000", unit: "views" },
  { ...BLANK, name: "Signups", type: "perUnit", rate: "2", cap: "400", unit: "signups" },
];

const TYPE_LABELS: Record<TermType, string> = {
  gatedFlat: "Flat fee, paid once",
  thresholdBonus: "Bonus at a target",
  perUnit: "Rate per unit, capped",
};

function toTermInput(draft: TermDraft, decimals: number, position: number): TermInput {
  const label = draft.name.trim() || `Term ${position}`;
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
        threshold = parseInteger(draft.threshold, "target").toString();
      } catch {
        throw new Error(`${label}: the target must be a whole number`);
      }
      return { type: "thresholdBonus", threshold, amount: amount(draft.amount, "bonus") };
    }
    case "perUnit":
      return { type: "perUnit", rate: amount(draft.rate, "rate"), cap: amount(draft.cap, "cap") };
  }
}

export function DealForm({
  decimals,
  symbol,
  brandTokens,
  busy,
  onSubmit,
  onCancel,
}: {
  decimals: number;
  symbol: string;
  /** The brand wallet's balance in base units, when known. */
  brandTokens: string | null;
  busy: boolean;
  onSubmit: (draft: DealDraft) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("Spring launch sponsorship");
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
      ? "Enter the challenge window in seconds and the deadline in minutes"
      : null;
  const formError = (!title.trim() ? "Give the deal a name" : null) ?? parsed.error ?? timingError;

  const balance = brandTokens !== null ? BigInt(brandTokens) : null;
  const short = parsed.total !== null && balance !== null && parsed.total > balance;

  const submit = () => {
    if (!parsed.inputs || formError) return;
    onSubmit({
      title: title.trim(),
      terms: parsed.inputs,
      termNames: terms.map((term) => term.name.trim()),
      termUnits: terms.map((term) => (term.type === "gatedFlat" ? "" : term.unit.trim())),
      challengeWindowSecs: Number(windowSecs),
      deadlineInSecs: Math.max(1, Math.round(Number(deadlineMins) * 60)),
    });
  };

  return (
    <div>
      <header className="flex items-start justify-between gap-6">
        <div>
          <h1 className="text-2xl font-medium leading-8">New deal</h1>
          <p className="mt-1 max-w-xl text-sub">
            Write the terms as agreed. The most they can pay out is locked in escrow when the creator signs.
          </p>
        </div>
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </header>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="space-y-6">
          <Panel title="Deal">
            <Field label="Deal name" hint="Shown to the creator and recorded with the signing transaction">
              <input className={inputClass} value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
            </Field>
          </Panel>

          <Panel title="Terms" aside={`${terms.length} of ${MAX_TERMS}`} flush>
            <ol className="divide-y divide-line">
              {terms.map((term, index) => (
                <li key={index} className="px-5 py-4">
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-3">
                    <Field label="Name">
                      <input
                        className={inputClass}
                        value={term.name}
                        maxLength={32}
                        placeholder={`Term ${index + 1}`}
                        onChange={(e) => update(index, { name: e.target.value })}
                      />
                    </Field>
                    <Field label="Pays as">
                      <select className={inputClass} value={term.type} onChange={(e) => update(index, { type: e.target.value as TermType })}>
                        {(Object.keys(TYPE_LABELS) as TermType[]).map((type) => (
                          <option key={type} value={type}>
                            {TYPE_LABELS[type]}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Button
                      variant="quiet"
                      className="w-9 px-0"
                      aria-label={`Remove ${term.name || `term ${index + 1}`}`}
                      disabled={terms.length <= 1}
                      onClick={() => setTerms((current) => current.filter((_, i) => i !== index))}
                    >
                      <Icon name="close" />
                    </Button>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-3">
                    {term.type === "gatedFlat" && (
                      <Field label={`Amount, ${symbol}`} hint="Paid when the creator reports the condition met">
                        <input className={inputClass} inputMode="decimal" value={term.amount} onChange={(e) => update(index, { amount: e.target.value })} />
                      </Field>
                    )}
                    {term.type === "thresholdBonus" && (
                      <>
                        <Field label="Target">
                          <input className={inputClass} inputMode="numeric" value={term.threshold} onChange={(e) => update(index, { threshold: e.target.value })} />
                        </Field>
                        <Field label="Counted in">
                          <input className={inputClass} value={term.unit} maxLength={16} placeholder="views" onChange={(e) => update(index, { unit: e.target.value })} />
                        </Field>
                        <Field label={`Bonus, ${symbol}`}>
                          <input className={inputClass} inputMode="decimal" value={term.amount} onChange={(e) => update(index, { amount: e.target.value })} />
                        </Field>
                      </>
                    )}
                    {term.type === "perUnit" && (
                      <>
                        <Field label={`Rate, ${symbol} each`}>
                          <input className={inputClass} inputMode="decimal" value={term.rate} onChange={(e) => update(index, { rate: e.target.value })} />
                        </Field>
                        <Field label="Counted in">
                          <input className={inputClass} value={term.unit} maxLength={16} placeholder="signups" onChange={(e) => update(index, { unit: e.target.value })} />
                        </Field>
                        <Field label={`Cap, ${symbol}`}>
                          <input className={inputClass} inputMode="decimal" value={term.cap} onChange={(e) => update(index, { cap: e.target.value })} />
                        </Field>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            {terms.length < MAX_TERMS && (
              <div className="border-t border-line px-5 py-3">
                <Button size="sm" onClick={() => setTerms((current) => [...current, { ...BLANK }])}>
                  <Icon name="plus" />
                  Add term
                </Button>
              </div>
            )}
          </Panel>

          <Panel title="Timing">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Challenge window, seconds" hint="How long the brand has to dispute each claim">
                <input className={inputClass} inputMode="numeric" value={windowSecs} onChange={(e) => setWindowSecs(e.target.value)} />
              </Field>
              <Field label="Claims close, minutes after signing" hint="After this the brand can close the deal">
                <input className={inputClass} inputMode="decimal" value={deadlineMins} onChange={(e) => setDeadlineMins(e.target.value)} />
              </Field>
            </div>
          </Panel>
        </div>

        <aside className="lg:sticky lg:top-8">
          <Panel>
            <div className="text-[13px] text-sub">Escrow required</div>
            <div className="mt-2 text-[32px] font-medium leading-none tracking-[-0.01em]">
              {parsed.total !== null ? <Money value={parsed.total} decimals={decimals} symbol={symbol} /> : <span className="text-muted">0.00</span>}
            </div>
            <div className="mt-2 text-[13px] text-muted">The most these terms can pay</div>

            {balance !== null && parsed.total !== null && (
              <dl className="mt-5 space-y-1 border-t border-line pt-4 text-[13px]">
                <div className="flex justify-between gap-4">
                  <dt className="text-sub">Brand wallet now</dt>
                  <dd>{formatMoney(balance, decimals)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-sub">After signing</dt>
                  <dd className={short ? "text-danger" : ""}>{short ? "Not enough" : formatMoney(balance - parsed.total, decimals)}</dd>
                </div>
              </dl>
            )}

            <ol className="mt-5 list-decimal space-y-2 border-t border-line pl-4 pt-4 text-[13px] text-sub marker:text-muted">
              <li>The creator reviews these terms and signs</li>
              <li>In that same transaction the escrow amount leaves the brand wallet</li>
              <li>Whatever is never claimed returns when the brand closes the deal</li>
            </ol>

            <Button variant="primary" className="mt-5 w-full" busy={busy} disabled={!!formError} onClick={submit}>
              Send to creator to sign
            </Button>
            {formError && <p className="mt-3 text-[13px] text-danger">{formError}</p>}
            {!formError && short && (
              <p className="mt-3 text-[13px] text-warn">
                The brand wallet holds less than this escrow. You can still send it, and signing will fail
              </p>
            )}
          </Panel>
        </aside>
      </div>
    </div>
  );
}
