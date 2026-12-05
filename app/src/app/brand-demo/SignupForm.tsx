"use client";

import { useState, type FormEvent } from "react";

interface SignupResult {
  eventId: string;
  tracked: boolean;
}

const sans = { fontFamily: "system-ui, 'Segoe UI', sans-serif" };

/** The brand's signup form. It talks only to the brand's own backend (/brand-demo/signup). */
export function SignupForm({ referralCode }: { referralCode: string | null }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SignupResult | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/brand-demo/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, ref: referralCode }),
      });
      const body = (await response.json().catch(() => null)) as
        | { ok: boolean; eventId?: string; tracked?: boolean; error?: { message: string } }
        | null;
      if (!response.ok || !body?.ok || !body.eventId) {
        setError(body?.error?.message ?? "We could not create your account. Try again.");
      } else {
        setResult({ eventId: body.eventId, tracked: !!body.tracked });
      }
    } catch {
      setError("We could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="mt-4" style={sans}>
        <p className="text-lg font-semibold">You are in. Welcome to Acme Notes.</p>
        <p className="mt-2 text-sm text-[#241a05]/70">This is a demo, so no account was created and your email was not stored.</p>
        <div className="mt-5 rounded-xl bg-[#fff7df] p-3 text-xs text-[#241a05]/80">
          <div className="font-semibold">What Acme's server just did</div>
          {result.tracked ? (
            <p className="mt-1">
              Reported this signup to the partner network as event <code className="break-all">{result.eventId}</code>, for
              referral <code>{referralCode}</code>.
            </p>
          ) : referralCode ? (
            <p className="mt-1">Tried to report this signup for referral <code>{referralCode}</code>, but the report was not accepted.</p>
          ) : (
            <p className="mt-1">Nothing: this visit did not come through a referral link.</p>
          )}
        </div>
        <button
          type="button"
          className="mt-4 text-sm underline underline-offset-4"
          onClick={() => {
            setResult(null);
            setEmail("");
          }}
        >
          Sign up another person
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-4" style={sans}>
      <label className="block">
        <span className="mb-1 block text-sm font-medium">Email</span>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          className="h-11 w-full rounded-xl border-2 border-[#241a05] px-3 text-base outline-none focus:ring-2 focus:ring-[#ffd84d]"
        />
      </label>
      <button
        type="submit"
        disabled={busy}
        className="h-11 w-full rounded-xl bg-[#ffd84d] text-base font-bold text-[#241a05] transition-transform active:translate-y-px disabled:opacity-60"
        style={{ border: "2px solid #241a05" }}
      >
        {busy ? "Creating your account" : "Create free account"}
      </button>
      {error && (
        <p role="alert" className="text-sm text-[#a1260d]">
          {error}
        </p>
      )}
      <p className="text-xs text-[#241a05]/60">
        {referralCode ? `You were referred by a partner (code ${referralCode}).` : "No referral code on this visit."}
      </p>
    </form>
  );
}
