// Where the interface gets its data and sends its actions. Two implementations with one shape:
// the live one talks to this app's route handlers (and through them the cluster); the demo one
// runs entirely in the browser.

import { getJson, postAction, postProposal, type ActionBody, type ActionResult, type ProposalResult } from "@/lib/api";
import type { AppConfigView, CampaignDetail, CampaignView, ProposalView } from "@/lib/unchased/types";

import type { DealDraftInput, DemoEngine } from "./demo/engine";

export type ProposalBody = { op: "create" | "decline" | "withdraw" } & Record<string, unknown>;

export interface Backend {
  demo: boolean;
  config(): Promise<AppConfigView>;
  campaigns(): Promise<CampaignView[]>;
  proposals(): Promise<ProposalView[]>;
  detail(address: string): Promise<CampaignDetail>;
  action(body: ActionBody): Promise<ActionResult>;
  proposal(body: ProposalBody): Promise<ProposalResult>;
}

export const liveBackend: Backend = {
  demo: false,
  config: () => getJson<AppConfigView>("/api/config"),
  campaigns: async () => (await getJson<{ campaigns: CampaignView[] }>("/api/campaigns")).campaigns,
  proposals: async () => (await getJson<{ proposals: ProposalView[] }>("/api/proposals")).proposals,
  detail: (address) => getJson<CampaignDetail>(`/api/campaign?address=${encodeURIComponent(address)}`),
  action: postAction,
  proposal: postProposal,
};

export function demoBackend(engine: DemoEngine): Backend {
  return {
    demo: true,
    config: async () => engine.config(),
    campaigns: async () => engine.campaigns(),
    proposals: async () => engine.proposals(),
    detail: async (address) => {
      const detail = engine.detail(address);
      if (!detail) throw new Error("That deal does not exist");
      return detail;
    },
    action: async (body) => engine.action(body),
    proposal: async (body) => {
      if (body.op === "create") return { ok: true, proposal: engine.propose(body as unknown as DealDraftInput) };
      if (body.op === "decline") engine.decline(String(body.id));
      else engine.withdraw(String(body.id));
      return { ok: true };
    },
  };
}
