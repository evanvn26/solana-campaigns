// Plain, JSON-safe shapes shared by the web app (client + server) and the CLI scripts.
// All token amounts are strings in base units (u64 does not fit a JS number).

export type RoleName = "brand" | "creator" | "arbiter";

export type TermKindView =
  | { type: "gatedFlat"; amount: string }
  | { type: "thresholdBonus"; threshold: string; amount: string }
  | { type: "perUnit"; rate: string; cap: string };

/** What the brand submits when creating a campaign. */
export type TermInput = TermKindView;

export interface TermView {
  index: number;
  kind: TermKindView;
  /** The most this term can ever pay (what was escrowed for it). */
  max: string;
  paid: string;
  hasPending: boolean;
}

export type CampaignStatus = "active" | "closed";
export type ClaimStatus = "pending" | "challenged" | "paid" | "rejected";

export interface CampaignView {
  address: string;
  brand: string;
  creator: string;
  arbiter: string;
  mint: string;
  vault: string;
  campaignId: string;
  challengeWindowSecs: number;
  /** Unix seconds. */
  deadline: number;
  totalFunded: string;
  totalPaid: string;
  totalRefunded: string;
  status: CampaignStatus;
  terms: TermView[];
}

export interface ClaimView {
  address: string;
  campaign: string;
  termIndex: number;
  period: number;
  claimedValue: string;
  payout: string;
  /** Hex-encoded sha256 of the evidence. */
  evidenceHash: string;
  /** Unix seconds. */
  submittedAt: number;
  /** Unix seconds; 0 while unresolved. */
  resolvedAt: number;
  /** submittedAt + the campaign's challenge window. */
  windowEndsAt: number;
  status: ClaimStatus;
}

export interface FriendlyError {
  /** Program error number (e.g. 6013) when known. */
  code?: number;
  /** Program error name (e.g. "ClaimAlreadyExists") when known. */
  name?: string;
  /** Readable explanation to show a person. */
  message: string;
}

export interface TxResult {
  ok: boolean;
  /** Present when the transaction landed on-chain — including failed ones that were recorded. */
  signature?: string;
  explorerUrl?: string;
  error?: FriendlyError;
}

export type ActionName =
  | "createCampaign"
  | "submitClaim"
  | "challengeClaim"
  | "resolveClaim"
  | "finalizeClaim"
  | "closeCampaign";

export interface TimelineEvent {
  signature: string;
  explorerUrl: string;
  slot: number;
  /** Unix seconds (null if the RPC node no longer has it). */
  blockTime: number | null;
  action: ActionName | "unknown";
  /** Who paid for / signed the transaction. */
  actor: RoleName | "other";
  ok: boolean;
  error?: FriendlyError;
  termIndex?: number;
  period?: number;
  claimedValue?: string;
  /** resolveClaim only. */
  approve?: boolean;
  /** Change in the escrow vault's balance, in base units (signed). */
  vaultDelta?: string;
}

export interface CampaignDetail {
  campaign: CampaignView;
  claims: ClaimView[];
  /** Live vault token balance in base units. */
  vaultBalance: string;
  timeline: TimelineEvent[];
  /** The cluster's clock (unix seconds) — countdowns are measured against this, not the browser clock. */
  chainTime: number;
}

export interface RoleInfo {
  role: RoleName;
  address: string | null;
  sol: number | null;
  /** Token balance in base units. */
  tokens: string | null;
}

export interface AppConfigView {
  cluster: string;
  rpcUrl: string;
  programId: string | null;
  programDeployed: boolean;
  mint: string | null;
  tokenSymbol: string;
  tokenDecimals: number;
  demoSigning: boolean;
  roles: RoleInfo[];
  chainTime: number;
  /** Setup problems to show the operator (missing keys, program not deployed, …). */
  problems: string[];
}
