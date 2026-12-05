// Sample data for /preview: lets the interface be reviewed without a deployed program
// or funded wallets. Nothing here is read from or sent to a cluster.

import type { AppConfigView, CampaignDetail, ProposalView, TimelineEvent } from "@/lib/unchased/types";

export interface SampleData {
  config: AppConfigView;
  detail: CampaignDetail;
  proposals: ProposalView[];
}

const UNIT = 1_000_000n;
const t = (n: number) => (BigInt(n) * UNIT).toString();

// Placeholder addresses, shaped like real ones so layout is true to life.
const ADDR = {
  brand: "BrandSampLe1111111111111111111111111111111x",
  creator: "CreatrSampLe11111111111111111111111111111x",
  arbiter: "ArbtrSampLe111111111111111111111111111111x",
  campaign: "DeaLSampLe1111111111111111111111111111111x",
  vault: "VauLtSampLe111111111111111111111111111111x",
  mint: "MintSampLe1111111111111111111111111111111x",
  program: "ProgSampLe1111111111111111111111111111111x",
};

export function buildSample(): SampleData {
  const now = Math.floor(Date.now() / 1000);
  const windowSecs = 60;

  const event = (index: number, secondsAgo: number, rest: Partial<TimelineEvent>): TimelineEvent => ({
    signature: `SampLeSignature${index}`.padEnd(64, "1"),
    explorerUrl: "#",
    slot: 1000 - index,
    blockTime: now - secondsAgo,
    action: "unknown",
    actor: "other",
    ok: true,
    ...rest,
  });

  const detail: CampaignDetail = {
    chainTime: now,
    vaultBalance: t(580),
    campaign: {
      address: ADDR.campaign,
      brand: ADDR.brand,
      creator: ADDR.creator,
      arbiter: ADDR.arbiter,
      mint: ADDR.mint,
      vault: ADDR.vault,
      campaignId: "1796478000000",
      challengeWindowSecs: windowSecs,
      deadline: now + 6 * 60,
      totalFunded: t(1200),
      totalPaid: t(620),
      totalRefunded: "0",
      status: "active",
      meta: {
        title: "Spring launch sponsorship",
        termNames: ["Video goes live", "100k views bonus", "Signups"],
        termUnits: ["", "views", "signups"],
        creatorSigned: true,
        signature: "SampLeSignature0".padEnd(64, "1"),
      },
      terms: [
        { index: 0, kind: { type: "gatedFlat", amount: t(500) }, max: t(500), paid: t(500), hasPending: false, name: "Video goes live" },
        {
          index: 1,
          kind: { type: "thresholdBonus", threshold: "100000", amount: t(300) },
          max: t(300),
          paid: "0",
          hasPending: true,
          name: "100k views bonus",
          unit: "views",
        },
        {
          index: 2,
          kind: { type: "perUnit", rate: t(2), cap: t(400) },
          max: t(400),
          paid: t(120),
          hasPending: true,
          name: "Signups",
          unit: "signups",
        },
      ],
    },
    claims: [
      {
        address: "CLaimSampLe4".padEnd(43, "1"),
        campaign: ADDR.campaign,
        termIndex: 2,
        period: 2,
        claimedValue: "105",
        payout: t(90),
        evidenceHash: "00".repeat(32),
        submittedAt: now - 15,
        resolvedAt: 0,
        windowEndsAt: now - 15 + windowSecs,
        status: "pending",
        evidence: { text: "Referral dashboard export, 105 signups through code MIRA as of today", matchesHash: true },
      },
      {
        address: "CLaimSampLe3".padEnd(43, "1"),
        campaign: ADDR.campaign,
        termIndex: 1,
        period: 1,
        claimedValue: "104212",
        payout: t(300),
        evidenceHash: "00".repeat(32),
        submittedAt: now - 140,
        resolvedAt: 0,
        windowEndsAt: now - 80,
        status: "challenged",
        evidence: { text: "https://example.com/analytics/spring-launch-views", matchesHash: true },
      },
      {
        address: "CLaimSampLe2".padEnd(43, "1"),
        campaign: ADDR.campaign,
        termIndex: 2,
        period: 1,
        claimedValue: "60",
        payout: t(120),
        evidenceHash: "00".repeat(32),
        submittedAt: now - 400,
        resolvedAt: now - 330,
        windowEndsAt: now - 340,
        status: "paid",
        evidence: null,
      },
      {
        address: "CLaimSampLe1".padEnd(43, "1"),
        campaign: ADDR.campaign,
        termIndex: 0,
        period: 1,
        claimedValue: "1",
        payout: t(500),
        evidenceHash: "00".repeat(32),
        submittedAt: now - 520,
        resolvedAt: now - 455,
        windowEndsAt: now - 460,
        status: "paid",
        evidence: { text: "https://example.com/watch/spring-launch", matchesHash: true },
      },
    ],
    timeline: [
      event(8, 15, { action: "submitClaim", actor: "creator", termIndex: 2, period: 2, claimedValue: "105" }),
      event(7, 60, {
        action: "submitClaim",
        actor: "creator",
        ok: false,
        termIndex: 2,
        period: 1,
        error: { name: "ClaimAlreadyExists", message: "Claim already exists for this period. Duplicate blocked, nothing is paid twice" },
      }),
      event(6, 100, { action: "challengeClaim", actor: "brand", termIndex: 1, period: 1 }),
      event(5, 140, { action: "submitClaim", actor: "creator", termIndex: 1, period: 1, claimedValue: "104212" }),
      event(4, 330, { action: "finalizeClaim", actor: "creator", termIndex: 2, period: 1, vaultDelta: `-${t(120)}` }),
      event(3, 400, { action: "submitClaim", actor: "creator", termIndex: 2, period: 1, claimedValue: "60" }),
      event(2, 455, { action: "finalizeClaim", actor: "creator", termIndex: 0, period: 1, vaultDelta: `-${t(500)}` }),
      event(1, 520, { action: "submitClaim", actor: "creator", termIndex: 0, period: 1, claimedValue: "1" }),
      event(0, 600, { action: "createCampaign", actor: "brand", vaultDelta: t(1200) }),
    ],
  };

  const proposals: ProposalView[] = [
    {
      id: "sample-proposal",
      createdAt: Date.now() - 60_000,
      title: "Summer giveaway series",
      terms: [
        { type: "gatedFlat", amount: t(800) },
        { type: "perUnit", rate: t(3), cap: t(600) },
      ],
      termNames: ["Three videos published", "Giveaway entries"],
      termUnits: ["", "entries"],
      challengeWindowSecs: windowSecs,
      deadlineInSecs: 600,
      status: "awaitingCreator",
    },
  ];

  const config: AppConfigView = {
    cluster: "devnet",
    rpcUrl: "",
    programId: ADDR.program,
    programDeployed: true,
    mint: ADDR.mint,
    tokenSymbol: "tUSDG",
    tokenDecimals: 6,
    demoSigning: true,
    roles: [
      { role: "brand", address: ADDR.brand, sol: 0.482, tokens: t(8800) },
      { role: "creator", address: ADDR.creator, sol: 0.196, tokens: t(620) },
      { role: "arbiter", address: ADDR.arbiter, sol: 0.2, tokens: "0" },
    ],
    chainTime: now,
    problems: [],
  };

  return { config, detail, proposals };
}
