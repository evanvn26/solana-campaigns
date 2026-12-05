// The stages of one deal, for the /demo page. Picking a stage replays the deal's history up to
// that point through the engine (so every figure is the result of the real rules, not typed in)
// and leaves the clock a little after the last event, as if you had just opened the app.
//
// Durations are the ones a real deal would use: a 48-hour challenge window and 30 days to claim.

import { tokens, type DealDraftInput, type DemoEngine, type DemoResult } from "./engine";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const DEAL: DealDraftInput = {
  title: "Spring launch sponsorship",
  terms: [
    { type: "gatedFlat", amount: tokens(500) },
    { type: "thresholdBonus", threshold: "100000", amount: tokens(300) },
    { type: "perUnit", rate: tokens(2), cap: tokens(400) },
  ],
  termNames: ["Video goes live", "100k views bonus", "Signups"],
  termUnits: ["", "views", "signups"],
  challengeWindowSecs: 48 * HOUR,
  deadlineInSecs: 30 * DAY,
};

const LIVE = 0;
const VIEWS = 1;
const SIGNUPS = 2;

/** Something that happens, `wait` seconds after the previous thing. Omit `run` for time simply passing. */
interface Happening {
  wait: number;
  run?: (engine: DemoEngine) => DemoResult | void;
}

export interface DemoStage {
  id: string;
  label: string;
  /** What happens between the previous stage and this one. */
  happenings: Happening[];
  /** How long after the last of them you are looking at the app. */
  viewedAfter: number;
}

function deal(engine: DemoEngine): string {
  const address = engine.dealAddress();
  if (!address) throw new Error("Demo stage needs a signed deal");
  return address;
}

function claim(engine: DemoEngine, termIndex: number, period: number, claimedValue: string, evidence: string): DemoResult {
  return engine.action({ action: "submitClaim", campaign: deal(engine), params: { termIndex, period, claimedValue, evidence } });
}

function release(engine: DemoEngine, termIndex: number): DemoResult {
  return engine.action({ action: "finalizeClaim", campaign: deal(engine), claim: engine.latestClaim(termIndex)?.address });
}

export const DEMO_STAGES: DemoStage[] = [
  { id: "new", label: "No deals yet", happenings: [], viewedAfter: 0 },
  {
    id: "proposed",
    label: "Proposal sent",
    happenings: [{ wait: 0, run: (e) => void e.propose(DEAL) }],
    viewedAfter: 25 * MINUTE,
  },
  {
    id: "signed",
    label: "Signed",
    happenings: [
      {
        wait: 3 * HOUR + 12 * MINUTE,
        run: (e) => e.action({ action: "createCampaign", params: { proposalId: e.proposals()[0]?.id } }),
      },
    ],
    viewedAfter: 10 * MINUTE,
  },
  {
    id: "window",
    label: "Claim in window",
    happenings: [{ wait: 2 * DAY + 100 * MINUTE, run: (e) => claim(e, LIVE, 1, "1", "https://example.com/watch/spring-launch") }],
    viewedAfter: 5 * HOUR + 12 * MINUTE,
  },
  {
    id: "unchallenged",
    label: "Window closed",
    happenings: [{ wait: 49 * HOUR }],
    viewedAfter: 0,
  },
  {
    id: "paid",
    label: "First payout",
    happenings: [{ wait: 48 * MINUTE, run: (e) => release(e, LIVE) }],
    viewedAfter: 10 * MINUTE,
  },
  {
    id: "frozen",
    label: "Claim frozen",
    happenings: [
      { wait: 4 * DAY + 185 * MINUTE, run: (e) => claim(e, VIEWS, 1, "104212", "https://example.com/analytics/spring-launch") },
      {
        wait: 19 * HOUR + 22 * MINUTE,
        run: (e) => e.action({ action: "challengeClaim", campaign: deal(e), claim: e.latestClaim(VIEWS)?.address }),
      },
    ],
    viewedAfter: 3 * HOUR,
  },
  {
    id: "released",
    label: "Joint release",
    happenings: [
      {
        wait: DAY + 129 * MINUTE,
        run: (e) =>
          e.action({
            action: "resolveClaim",
            campaign: deal(e),
            claim: e.latestClaim(VIEWS)?.address,
            signer: "arbiter",
            params: { approve: true },
          }),
      },
    ],
    viewedAfter: 10 * MINUTE,
  },
  {
    id: "tracked",
    label: "Tracked signups",
    happenings: [
      { wait: 111 * MINUTE, run: (e) => void e.createLink(deal(e), SIGNUPS) },
      {
        wait: 2 * DAY + 390 * MINUTE,
        run: (e) => {
          const code = e.links(deal(e))[0]?.code ?? "";
          e.click(code, 214);
          for (let n = 1; n <= 37; n += 1) e.postback(code, `signup-${1000 + n}`, { file: false });
          const attempt = e.fileFromLink(code);
          if (attempt?.status !== "filed") throw new Error(`Demo stage "tracked": ${attempt?.message}`);
        },
      },
    ],
    viewedAfter: 6 * HOUR,
  },
  {
    id: "deadline",
    label: "Deadline passed",
    happenings: [
      { wait: 50 * HOUR + 14 * MINUTE, run: (e) => release(e, SIGNUPS) },
      {
        wait: 0,
        run: (e) => {
          const detail = e.detail(deal(e));
          if (detail) e.skip(detail.campaign.deadline - e.now() + 2 * HOUR);
        },
      },
    ],
    viewedAfter: 0,
  },
  {
    id: "closed",
    label: "Closed",
    happenings: [{ wait: 37 * MINUTE, run: (e) => e.action({ action: "closeCampaign", campaign: deal(e) }) }],
    viewedAfter: 15 * MINUTE,
  },
];

function replay(engine: DemoEngine, upTo: number): void {
  for (const stage of DEMO_STAGES.slice(0, upTo + 1)) {
    for (const happening of stage.happenings) {
      engine.skip(happening.wait);
      const result = happening.run?.(engine);
      if (result && !result.ok) throw new Error(`Demo stage "${stage.id}": ${result.error?.message}`);
    }
  }
  engine.skip(DEMO_STAGES[upTo].viewedAfter);
}

/** Put the engine in the state of stage `index`, with its history in the past and "now" at the real time. */
export function seedStage(engine: DemoEngine, index: number): void {
  // Once to measure how long the history is, then again starting that far back.
  engine.reset();
  replay(engine, index);
  engine.reset(-engine.clockOffset());
  replay(engine, index);
}
