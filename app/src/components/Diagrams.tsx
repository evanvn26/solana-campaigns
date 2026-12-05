"use client";

import type { ReactNode } from "react";

import { formatMoney } from "@/lib/unchased/format";

import { Icon } from "./ui";

// --- Track: a sequence of states joined by a line ----------------------------------------
// Used for a claim's life, a deal's timeline and the demo's steps. It is only ever given things
// that really happen in order.

/** `alert` is a state that needs attention without being a failure (a dispute); `bad` is a refusal. */
export type StepState = "done" | "current" | "todo" | "alert" | "bad";

export interface TrackStep {
  label: ReactNode;
  state: StepState;
  /** How much of the line leading into this step is filled, 0 to 1. Defaults from the state. */
  fill?: number;
  /** Colour of that fill. */
  fillTone?: "escrow" | "warn" | "danger";
  /** Shown inside the dot instead of a tick (step numbers in the demo guide). */
  mark?: ReactNode;
}

const DOT: Record<StepState, string> = {
  done: "border-escrow bg-escrow text-white",
  current: "border-ink bg-surface text-ink",
  todo: "border-line-strong bg-surface text-muted",
  alert: "border-danger bg-danger-tint text-danger",
  bad: "border-danger bg-danger text-white",
};

const FILL = { escrow: "bg-escrow", warn: "bg-warn", danger: "bg-danger" } as const;

function Dot({ step, className }: { step: TrackStep; className: string }) {
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full border font-medium ${className} ${DOT[step.state]}`} aria-hidden>
      {step.mark ?? (step.state === "done" ? <Icon name="check" size={10} /> : step.state === "bad" ? <Icon name="close" size={10} /> : null)}
    </span>
  );
}

function Line({ step, className }: { step: TrackStep; className: string }) {
  const fill = step.fill ?? (step.state === "todo" ? 0 : 1);
  return (
    <span className={`block h-0.5 overflow-hidden rounded-full bg-unearned ${className}`} aria-hidden>
      <span
        className={`block h-full origin-left transition-transform duration-1000 ease-linear ${FILL[step.fillTone ?? "escrow"]}`}
        style={{ transform: `scaleX(${Math.min(1, Math.max(0, fill))})` }}
      />
    </span>
  );
}

const LABEL: Record<StepState, string> = {
  done: "text-sub",
  current: "font-medium text-ink",
  todo: "text-muted",
  alert: "text-danger",
  bad: "text-danger",
};

/**
 * `stacked` puts each label under its dot in equal columns (many steps, short labels).
 * Otherwise labels sit beside their dots on one line (few steps, labels that carry a countdown).
 */
export function Track({ steps, stacked = false }: { steps: TrackStep[]; stacked?: boolean }) {
  if (stacked) {
    return (
      <ol className="flex">
        {steps.map((step, index) => (
          <li key={index} className="relative flex min-w-16 flex-1 basis-0 flex-col items-center">
            {/* From the previous dot's centre to this one's, minus the dots themselves. */}
            {index > 0 && <Line step={step} className="absolute left-[calc(-50%+16px)] right-[calc(50%+16px)] top-[11px]" />}
            <Dot step={step} className="h-6 w-6 text-xs" />
            <span className={`mt-2 px-1 text-center text-xs leading-4 ${LABEL[step.state]}`}>{step.label}</span>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <ol className="flex min-w-0 items-center">
      {steps.map((step, index) => (
        <li key={index} className={`flex items-center ${index === 0 ? "" : "min-w-4 flex-1"}`}>
          {index > 0 && <Line step={step} className="mx-2 min-w-4 flex-1" />}
          <Dot step={step} className="h-4 w-4" />
          <span className={`ml-2 whitespace-nowrap text-[13px] ${LABEL[step.state]}`}>{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

// --- Money flow: brand wallet, escrow, creator ---------------------------------------------

function Arrow({ direction, dashed = false }: { direction: "right" | "left"; dashed?: boolean }) {
  const head = (
    <svg width="7" height="10" viewBox="0 0 7 10" className={`shrink-0 ${direction === "left" ? "rotate-180" : ""}`} aria-hidden>
      <path d="M1 1l5 4-5 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <span className="flex items-center" aria-hidden>
      {direction === "left" && head}
      <span className={`h-0 flex-1 border-t-[1.5px] border-current ${dashed ? "border-dashed" : ""}`} />
      {direction === "right" && head}
    </span>
  );
}

function Flow({
  amount,
  label,
  direction,
  dashed,
  tone,
}: {
  /** Omitted when the amount is not known yet (a deal that has not been signed). */
  amount?: string;
  label: string;
  direction: "right" | "left";
  dashed?: boolean;
  tone: "escrow" | "muted";
}) {
  return (
    <div className={tone === "escrow" ? "text-escrow" : "text-muted"}>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-ink">
        {amount && <span className="text-sm font-medium">{amount}</span>}
        <span className="text-xs text-muted">{label}</span>
      </div>
      <Arrow direction={direction} dashed={dashed} />
    </div>
  );
}

export interface FlowSlice {
  key: string;
  label: string;
  amount: bigint;
  color: string;
}

/**
 * The deal as a picture: money enters from the brand, sits in escrow, leaves to the creator,
 * and whatever is never claimed goes back. The middle is the one large figure on the page.
 */
export function MoneyFlow({
  decimals,
  symbol,
  heldLabel,
  held,
  slices,
  funded,
  fundedLabel,
  paid,
  paidLabel,
  back,
  backLabel,
  backSettled = false,
  brand,
  creator,
}: {
  decimals: number;
  symbol: string;
  heldLabel: string;
  held: bigint;
  /** How everything funded at signing is split right now. Drawn as one bar under the figure. */
  slices: FlowSlice[];
  funded: bigint | null;
  fundedLabel: string;
  paid: bigint | null;
  paidLabel: string;
  /** What returns, or has returned, to the brand. */
  back: bigint | null;
  backLabel: string;
  /** True once the refund has actually happened (drawn solid instead of dashed). */
  backSettled?: boolean;
  brand?: ReactNode;
  creator?: ReactNode;
}) {
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0n);
  const money = (value: bigint) => formatMoney(value, decimals);
  const maybe = (value: bigint | null) => (value === null ? undefined : money(value));
  const party = "flex flex-col justify-center rounded-xl border border-line bg-page px-4 py-3";

  return (
    <div className="grid items-center gap-x-4 gap-y-4 lg:grid-cols-[minmax(0,1fr)_minmax(104px,0.9fr)_minmax(0,2.4fr)_minmax(104px,0.9fr)_minmax(0,1fr)]">
      <div className={party}>
        <div className="text-[13px] text-sub">Brand</div>
        {brand}
      </div>

      <div className="space-y-3">
        <Flow amount={maybe(funded)} label={fundedLabel} direction="right" tone="escrow" />
        <Flow amount={maybe(back)} label={backLabel} direction="left" dashed={!backSettled} tone="muted" />
      </div>

      <div className="rounded-xl border border-line-strong bg-surface px-5 py-4">
        <div className="text-[13px] text-sub">{heldLabel}</div>
        <div className="mt-1 text-[40px] font-medium leading-none tracking-[-0.02em]">
          {money(held)}
          <span className="ml-2 text-base font-normal tracking-normal text-muted">{symbol}</span>
        </div>
        <div className="mt-4 flex h-2.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label="How the funded amount is split">
          {total === 0n ? (
            <div className="h-full w-full bg-unearned" />
          ) : (
            slices
              .filter((slice) => slice.amount > 0n)
              .map((slice) => (
                <div
                  key={slice.key}
                  className={`h-full ${slice.color}`}
                  style={{ flexGrow: Number((slice.amount * 10_000n) / total), flexBasis: 0, minWidth: 4 }}
                />
              ))
          )}
        </div>
        <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
          {slices.map((slice) => (
            <div key={slice.key} className="flex items-center gap-2 text-[13px]">
              <span className={`h-2 w-2 rounded-sm ${slice.color}`} aria-hidden />
              <dt className="text-sub">{slice.label}</dt>
              <dd className="font-medium">{money(slice.amount)}</dd>
            </div>
          ))}
        </dl>
      </div>

      <Flow amount={maybe(paid)} label={paidLabel} direction="right" tone="escrow" />

      <div className={party}>
        <div className="text-[13px] text-sub">Creator</div>
        {creator}
      </div>
    </div>
  );
}

// --- Funnel: clicks, conversions, claimed -------------------------------------------------

/** Three counts that narrow left to right, with who vouches for each. */
export function Funnel({ stages }: { stages: { value: number; label: string; by: string }[] }) {
  return (
    <ol className="flex items-stretch">
      {stages.map((stage, index) => (
        <li key={stage.label} className="flex min-w-0 flex-1 items-center">
          {index > 0 && (
            <span className="mx-2 w-4 shrink-0 text-muted">
              <Arrow direction="right" />
            </span>
          )}
          <span className="min-w-0 flex-1 rounded-lg bg-raised px-3 py-2">
            <span className="block text-xl font-medium leading-7">{stage.value.toLocaleString()}</span>
            <span className="block truncate text-xs text-sub">{stage.label}</span>
            <span className="block truncate text-xs text-muted">{stage.by}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
