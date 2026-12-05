import type { Metadata } from "next";

import { SignupForm } from "./SignupForm";

export const metadata: Metadata = {
  title: "Acme Notes: create your account",
  description: "A stand-in brand site used to demonstrate conversion tracking.",
};

/**
 * A stand-in for the brand's own website. It is deliberately styled as a different product
 * from the Solana Campaigns dashboard: in a real deal this page lives on the brand's domain, and the
 * only thing it shares with Solana Campaigns is one server-to-server postback.
 */
export default async function BrandDemoPage({ searchParams }: { searchParams: Promise<{ ref?: string | string[] }> }) {
  const { ref } = await searchParams;
  const code = typeof ref === "string" && ref ? ref : null;

  return (
    <div className="min-h-screen bg-[#fff7df] text-[#241a05]" style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}>
      <header className="mx-auto flex max-w-4xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-2 text-xl font-bold">
          <span aria-hidden className="grid h-8 w-8 place-items-center rounded-full bg-[#241a05] text-base text-[#ffd84d]">
            A
          </span>
          Acme Notes
        </div>
        <span className="rounded-full border border-[#241a05]/20 px-3 py-1 text-xs" style={{ fontFamily: "system-ui, sans-serif" }}>
          Demo brand site, not part of Solana Campaigns
        </span>
      </header>

      <main className="mx-auto grid max-w-4xl gap-10 px-6 pb-16 pt-6 md:grid-cols-2 md:items-center">
        <div>
          <h1 className="text-4xl font-bold leading-tight md:text-5xl">Notes that keep up with you.</h1>
          <p className="mt-4 text-lg text-[#241a05]/75">
            Write it down once and find it anywhere. Create a free account in under a minute.
          </p>
        </div>

        <div className="rounded-3xl border-2 border-[#241a05] bg-white p-6 shadow-[6px_6px_0_#241a05]">
          <h2 className="text-2xl font-bold">Create your account</h2>
          <SignupForm referralCode={code} />
        </div>
      </main>
    </div>
  );
}
