import type { Metadata } from "next";

import { DemoFrame } from "./DemoFrame";

export const metadata: Metadata = { title: "Solana Campaigns demo" };

/**
 * A separate page: the real app's screens at each stage of a deal, served from an in-browser
 * stand-in for the backend. The app itself has no demo mode.
 */
export default function DemoPage() {
  return <DemoFrame />;
}
