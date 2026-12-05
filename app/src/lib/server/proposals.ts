// Deals the brand has drafted and the creator has not signed yet.
//
// A proposal is not on-chain: nothing has been agreed and no money has moved. It is held in
// this server's memory until the creator signs (it then becomes a campaign, and the chain is
// the record) or it is declined or withdrawn. Restarting the server drops unsigned proposals.

import { randomUUID } from "node:crypto";

import { MAX_TERM_NAME_CHARS, MAX_TITLE_CHARS, MAX_UNIT_CHARS } from "@/lib/unchased/memo";
import type { ProposalView } from "@/lib/unchased/types";

import { BadRequest, parseTerms, requireInt, requireText } from "./validate";

const YEAR_SECS = 365 * 24 * 60 * 60;

// Kept on globalThis so the dev server's module reloads do not empty it.
const globalStore = globalThis as unknown as { __unchasedProposals?: Map<string, ProposalView> };
const store = (globalStore.__unchasedProposals ??= new Map<string, ProposalView>());

/** Newest first. */
export function listProposals(): ProposalView[] {
  return [...store.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function getProposal(id: unknown): ProposalView {
  const proposal = typeof id === "string" ? store.get(id) : undefined;
  if (!proposal) throw new BadRequest("That proposal no longer exists. It may have been signed, withdrawn or lost in a server restart.");
  return proposal;
}

export function createProposal(input: Record<string, unknown>): ProposalView {
  const terms = parseTerms(input.terms);
  if (terms.length === 0) throw new BadRequest("Add at least one term");

  const texts = (value: unknown, label: string, max: number): string[] => {
    const list = Array.isArray(value) ? value : [];
    return terms.map((_, i) => requireText(list[i], `Term ${i + 1} ${label}`, max, { optional: true }));
  };

  const proposal: ProposalView = {
    id: randomUUID(),
    createdAt: Date.now(),
    title: requireText(input.title, "Deal name", MAX_TITLE_CHARS),
    terms,
    termNames: texts(input.termNames, "name", MAX_TERM_NAME_CHARS),
    termUnits: texts(input.termUnits, "metric", MAX_UNIT_CHARS),
    challengeWindowSecs: requireInt(input.challengeWindowSecs, "Challenge window", 0, YEAR_SECS),
    deadlineInSecs: requireInt(input.deadlineInSecs, "Deadline", 1, YEAR_SECS),
    status: "awaitingCreator",
  };
  store.set(proposal.id, proposal);
  return proposal;
}

export function declineProposal(id: unknown): ProposalView {
  const proposal = getProposal(id);
  const declined: ProposalView = { ...proposal, status: "declined" };
  store.set(declined.id, declined);
  return declined;
}

export function removeProposal(id: unknown): void {
  if (typeof id === "string") store.delete(id);
}
