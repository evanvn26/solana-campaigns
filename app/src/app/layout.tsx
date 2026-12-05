import type { Metadata } from "next";
import type { ReactNode } from "react";

import "./globals.css";

export const metadata: Metadata = {
  title: "Unchased — escrowed creator payouts",
  description: "Performance-based creator sponsorship payouts, escrowed on Solana devnet.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans text-ink">{children}</body>
    </html>
  );
}
