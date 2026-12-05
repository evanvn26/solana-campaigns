import type { Metadata } from "next";

import { Dashboard } from "@/components/Dashboard";

export const metadata: Metadata = { title: "Solana Campaigns demo" };

/** The whole product simulated in the browser: no server, no cluster. See lib/demo. */
export default function DemoPage() {
  return <Dashboard mode="demo" />;
}
