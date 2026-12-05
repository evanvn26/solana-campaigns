"use client";

import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode } from "react";

import { explorerAddress, formatMoney, shortKey } from "@/lib/unchased/format";

/** True inside the backend-free demo: there is no chain, so nothing links out to an explorer. */
export const DemoContext = createContext(false);

// --- Icons: one set, one size, one stroke ----------------------------------------------

const ICON_PATHS = {
  external: ["M7 7h10v10", "M7 17 17 7"],
  plus: ["M5 12h14", "M12 5v14"],
  check: ["M20 6 9 17l-5-5"],
  alert: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", "M12 9v4", "M12 17h.01"],
  close: ["M18 6 6 18", "m6 6 12 12"],
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 16, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={`shrink-0 ${className}`}
    >
      {ICON_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

// --- Status tag --------------------------------------------------------------------------

export type Tone = "neutral" | "green" | "amber" | "red";

const TAG_TONES: Record<Tone, string> = {
  neutral: "bg-raised text-sub",
  green: "bg-escrow-tint text-escrow",
  amber: "bg-warn-tint text-warn",
  red: "bg-danger-tint text-danger",
};

export function Tag({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-xs font-medium ${TAG_TONES[tone]}`}>
      {children}
    </span>
  );
}

// --- Buttons -----------------------------------------------------------------------------

type ButtonVariant = "primary" | "secondary" | "danger" | "quiet";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-escrow text-white hover:bg-escrow-dark disabled:bg-raised disabled:text-muted",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-raised disabled:text-muted disabled:hover:bg-surface",
  danger: "border border-danger/30 bg-surface text-danger hover:bg-danger-tint disabled:border-line disabled:text-muted disabled:hover:bg-surface",
  quiet: "text-sub hover:bg-raised hover:text-ink disabled:text-muted",
};

export function Button({
  variant = "secondary",
  size = "md",
  busy = false,
  className = "",
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md"; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-colors duration-150 ease-out active:scale-[0.98] disabled:cursor-not-allowed disabled:active:scale-100 ${
        size === "sm" ? "h-8 px-3 text-[13px]" : "h-9 px-4 text-sm"
      } ${BUTTON_VARIANTS[variant]} ${className}`}
    >
      {busy ? "Sending" : children}
    </button>
  );
}

// --- Surfaces ----------------------------------------------------------------------------

/** A titled block of the page. `flush` drops the body padding for lists and tables that run edge to edge. */
export function Panel({
  title,
  aside,
  flush = false,
  children,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-surface">
      {(title || aside) && (
        <header className="flex min-h-12 items-center justify-between gap-4 border-b border-line px-5 py-3">
          <h2 className="text-sm font-medium">{title}</h2>
          {aside && <div className="text-[13px] text-muted">{aside}</div>}
        </header>
      )}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

// --- Forms -------------------------------------------------------------------------------

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] text-sub">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

/** Shared look of text inputs, without a height (for textareas). */
export const inputBase =
  "w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-ink outline-none transition-colors duration-150 ease-out placeholder:text-muted focus:border-escrow focus:ring-1 focus:ring-escrow";

export const inputClass = `${inputBase} h-9`;

// --- Figures and links -------------------------------------------------------------------

/** A money amount: figure in the current text style, currency quieter beside it. */
export function Money({ value, decimals, symbol }: { value: string | bigint; decimals: number; symbol?: string }) {
  return (
    <span className="whitespace-nowrap">
      {formatMoney(value, decimals)}
      {symbol && <span className="ml-1 text-[0.72em] font-normal text-muted">{symbol}</span>}
    </span>
  );
}

export function ExplorerLink({ href, children }: { href: string; children: ReactNode }) {
  if (useContext(DemoContext)) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 whitespace-nowrap rounded text-[13px] text-sub underline decoration-line-strong underline-offset-4 transition-colors duration-150 ease-out hover:text-ink hover:decoration-ink"
    >
      {children}
      <Icon name="external" size={14} className="text-muted" />
    </a>
  );
}

export function AddressLink({ value, cluster, chars = 4 }: { value: string; cluster: string; chars?: number }) {
  if (useContext(DemoContext)) return <span className="font-mono text-xs text-sub">{shortKey(value, chars)}</span>;
  return (
    <a
      href={explorerAddress(value, cluster)}
      target="_blank"
      rel="noreferrer"
      title={value}
      className="rounded font-mono text-xs text-sub underline decoration-line-strong underline-offset-4 transition-colors duration-150 ease-out hover:text-ink hover:decoration-ink"
    >
      {shortKey(value, chars)}
    </a>
  );
}
