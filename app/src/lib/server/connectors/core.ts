// Connector logic: tracked links, clicks, conversions, and filing claims from them.
//
// The chain is reached only through `ChainPort`, so this file can be exercised without a
// cluster (see connectors.test.ts). It imports nothing from Next.js or Solana.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { TRACKED_SOURCE, parseTrackedEvidence } from "../../trackedEvidence";
import type { FriendlyError, TermKindView, TxResult } from "../../unchased/types";

import type { ClaimAttempt, ConnectorStore, TrackedLink } from "./store";

// --- The chain, as far as connectors need it --------------------------------------------

export interface TermSnapshot {
  campaignStatus: "active" | "closed";
  /** Unix seconds. */
  deadline: number;
  /** The cluster's clock, unix seconds. */
  chainTime: number;
  kind: TermKindView;
  /** Base units already paid on this term. */
  paid: string;
  /** True while a claim on this term is Pending or Challenged. */
  hasPending: boolean;
  /** Highest period any claim on this term has used (0 if none), including manual claims. */
  maxPeriod: number;
}

export interface ChainPort {
  /** null when the campaign or the term does not exist. */
  getTerm(campaign: string, termIndex: number): Promise<TermSnapshot | null>;
  submitClaim(request: {
    campaign: string;
    termIndex: number;
    period: number;
    claimedValue: string;
    evidence: string;
  }): Promise<TxResult>;
}

export { TRACKED_SOURCE, parseTrackedEvidence };

// --- Errors the HTTP layer maps to status codes -----------------------------------------

export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 401 | 404,
  ) {
    super(message);
  }
}

// --- Links --------------------------------------------------------------------------------

export interface LinkView extends TrackedLink {
  code: string;
  /** Path of the tracked redirect, e.g. "/r/ab12cd34". */
  url: string;
  clicks: number;
  conversions: number;
  lastClaim: ClaimAttempt | null;
}

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (0/o, 1/l/i)
const MAX_EVENT_ID_CHARS = 128;

/** Own-property test: a code or event id such as "constructor" must never match the prototype. */
function has(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function newCode(taken: Record<string, unknown>): string {
  for (;;) {
    const bytes = randomBytes(8);
    let code = "";
    for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    if (!has(taken, code)) return code;
  }
}

function view(store: ConnectorStore, code: string): LinkView | null {
  const data = store.read();
  if (!has(data.links, code)) return null;
  const link = data.links[code];
  return {
    ...link,
    code,
    url: `/r/${code}`,
    clicks: data.clicks[code] ?? 0,
    conversions: Object.keys(data.conversions[code] ?? {}).length,
    lastClaim: data.lastClaims[code] ?? null,
  };
}

export function getLink(store: ConnectorStore, code: string): LinkView {
  const link = view(store, code);
  if (!link) throw new ConnectorError("Unknown tracking link.", 404);
  return link;
}

/** Links for one campaign (or all), oldest first. */
export function listLinks(store: ConnectorStore, campaign?: string): LinkView[] {
  const data = store.read();
  return Object.keys(data.links)
    .filter((code) => !campaign || data.links[code].campaign === campaign)
    .map((code) => view(store, code)!)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Create the tracked link for a per-unit term. A term has exactly one link: its claims are
 * cumulative for the whole term, so every conversion must be counted in one place.
 * Asking again returns the existing link.
 */
export async function createLink(
  store: ConnectorStore,
  chain: ChainPort,
  campaign: string,
  termIndex: number,
): Promise<LinkView> {
  const term = await chain.getTerm(campaign, termIndex);
  if (!term) throw new ConnectorError("That campaign or term does not exist on this cluster.", 404);
  if (term.kind.type !== "perUnit") {
    throw new ConnectorError("Tracked links are only for per-unit terms (a rate per signup, sale or install).", 400);
  }

  const code = store.update((data) => {
    const existing = Object.keys(data.links).find(
      (c) => data.links[c].campaign === campaign && data.links[c].termIndex === termIndex,
    );
    if (existing) return existing;
    const created = newCode(data.links);
    data.links[created] = { campaign, termIndex, createdAt: Date.now() };
    data.clicks[created] = 0;
    data.conversions[created] = {};
    return created;
  });
  return getLink(store, code);
}

/** Count a visit through the tracked link. Returns the link, or null for an unknown code. */
export function recordClick(store: ConnectorStore, code: string): LinkView | null {
  const known = store.update((data) => {
    if (!has(data.links, code)) return false;
    data.clicks[code] = (data.clicks[code] ?? 0) + 1;
    return true;
  });
  return known ? view(store, code) : null;
}

// --- Conversions (the brand's postback) ------------------------------------------------------

/** Constant-time check of the secret the brand's server presents. */
export function isPostbackAuthorized(store: ConnectorStore, presented: string | null): boolean {
  const secret = getPostbackSecret(store);
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The shared postback secret, generated on first use. Never send this to a browser. */
export function getPostbackSecret(store: ConnectorStore): string {
  const existing = store.read().postbackSecret;
  return existing || store.update((data) => data.postbackSecret);
}

export interface ConversionResult {
  /** True when this event id had already been reported: nothing was counted again. */
  duplicate: boolean;
  /** Unique conversions on this link after the call. */
  conversions: number;
}

/**
 * Record one conversion reported by the brand. Idempotent by `eventId`: reporting the same
 * event again changes nothing, so the brand can safely retry a postback that timed out.
 */
export function recordConversion(store: ConnectorStore, code: unknown, eventId: unknown): ConversionResult {
  if (typeof code !== "string" || !code) throw new ConnectorError("ref is required.", 400);
  if (typeof eventId !== "string" || !eventId.trim()) throw new ConnectorError("eventId is required.", 400);
  const id = eventId.trim();
  if (id.length > MAX_EVENT_ID_CHARS) {
    throw new ConnectorError(`eventId must be ${MAX_EVENT_ID_CHARS} characters or fewer.`, 400);
  }

  return store.update((data) => {
    if (!has(data.links, code)) throw new ConnectorError("Unknown ref: no tracked link has that code.", 404);
    const events = (data.conversions[code] ??= {});
    const duplicate = has(events, id);
    if (!duplicate) {
      // defineProperty, not assignment: the id "__proto__" must become an ordinary key.
      Object.defineProperty(events, id, { value: { at: Date.now() }, enumerable: true, writable: true, configurable: true });
    }
    return { duplicate, conversions: Object.keys(events).length };
  });
}

/** The event ids behind a link's count, sorted, with the digest that claims commit to. */
export function conversionRecord(store: ConnectorStore, code: string): { eventIds: string[]; digest: string } {
  getLink(store, code);
  const eventIds = Object.keys(store.read().conversions[code] ?? {}).sort();
  return { eventIds, digest: digestOf(eventIds) };
}

function digestOf(sortedEventIds: string[]): string {
  return createHash("sha256").update(sortedEventIds.join("\n")).digest("hex");
}

// --- Evidence -----------------------------------------------------------------------------------

/**
 * Evidence published with an auto-filed claim. On-chain evidence text is limited to 280
 * characters, so the event ids themselves are not listed: the claim commits to a SHA-256
 * digest of the sorted ids, and the brand can fetch the list and recompute it.
 * (`parseTrackedEvidence` in lib/trackedEvidence.ts reads it back.)
 */
export function buildEvidence(code: string, clicks: number, sortedEventIds: string[]): string {
  return JSON.stringify({
    source: TRACKED_SOURCE,
    link: code,
    clicks,
    conversions: sortedEventIds.length,
    events_sha256: digestOf(sortedEventIds),
  });
}

// --- Filing claims ---------------------------------------------------------------------------------

// One claim attempt at a time per term. Two conversions arriving together must not both try
// to open the same period.
const queues = new Map<string, Promise<unknown>>();

function inOrder<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}

/**
 * File a claim for everything this link has converted so far.
 *
 * The claimed value is the cumulative count of unique conversions, which is what a per-unit
 * term expects. Nothing is sent when the program would refuse it anyway (a claim is already
 * unresolved, nothing new is payable, the campaign is over); the program still has the final
 * say, and its own rejections are mapped to the same outcomes.
 */
export function fileClaimFromConversions(store: ConnectorStore, chain: ChainPort, code: string): Promise<ClaimAttempt> {
  const link = getLink(store, code);
  return inOrder(`${link.campaign}:${link.termIndex}`, () => attemptClaim(store, chain, code));
}

async function attemptClaim(store: ConnectorStore, chain: ChainPort, code: string): Promise<ClaimAttempt> {
  const link = getLink(store, code);
  const key = `${link.campaign}:${link.termIndex}`;
  const data = store.read();
  const eventIds = Object.keys(data.conversions[code] ?? {}).sort();
  const count = eventIds.length;
  const clicks = data.clicks[code] ?? 0;

  const finish = (attempt: Omit<ClaimAttempt, "at" | "conversions">, usedPeriod?: number): ClaimAttempt => {
    const recorded: ClaimAttempt = { ...attempt, at: Date.now(), conversions: count };
    store.update((d) => {
      d.lastClaims[code] = recorded;
      if (usedPeriod !== undefined) d.periods[key] = Math.max(d.periods[key] ?? 0, usedPeriod);
    });
    return recorded;
  };

  if (count === 0) {
    return finish({ status: "nothingNew", message: "No conversions have been reported yet." });
  }

  let term: TermSnapshot | null;
  try {
    term = await chain.getTerm(link.campaign, link.termIndex);
  } catch (cause) {
    return finish({ status: "failed", message: `Could not read the campaign: ${messageOf(cause)}` });
  }
  if (!term || term.kind.type !== "perUnit") {
    return finish({ status: "failed", message: "The campaign or term behind this link no longer exists." });
  }

  // Mirror the program's rules so we do not send a transaction it would only reject.
  if (term.campaignStatus === "closed") {
    return finish({ status: "closed", message: "The campaign is closed. Conversions are still recorded but earn nothing." });
  }
  if (term.chainTime >= term.deadline) {
    return finish({ status: "closed", message: "The campaign deadline has passed. New claims are no longer accepted." });
  }
  if (term.hasPending) {
    return finish({
      status: "waiting",
      message: "Waiting for the current claim to settle. New conversions are recorded and will be included in the next claim.",
    });
  }
  const cap = BigInt(term.kind.cap);
  const paid = BigInt(term.paid);
  const earnedUncapped = BigInt(count) * BigInt(term.kind.rate);
  const earned = earnedUncapped > cap ? cap : earnedUncapped;
  if (earned <= paid) {
    return paid >= cap
      ? finish({ status: "capReached", message: "This term has paid its cap. Further conversions are recorded but earn nothing." })
      : finish({ status: "nothingNew", message: "Every conversion so far is already covered by what has been paid." });
  }

  // A new period every time; never reuse one, including periods taken by manual claims.
  const period = Math.max(data.periods[key] ?? 0, term.maxPeriod) + 1;
  const evidence = buildEvidence(code, clicks, eventIds);

  let result: TxResult;
  try {
    result = await chain.submitClaim({
      campaign: link.campaign,
      termIndex: link.termIndex,
      period,
      claimedValue: String(count),
      evidence,
    });
  } catch (cause) {
    return finish({ status: "failed", message: messageOf(cause) });
  }

  if (result.ok) {
    return finish(
      {
        status: "filed",
        message: `Claim filed for ${count} conversion${count === 1 ? "" : "s"}. It pays when the challenge window closes unless the brand disputes it.`,
        period,
        claimedValue: String(count),
        evidence,
        signature: result.signature,
        explorerUrl: result.explorerUrl,
      },
      period,
    );
  }
  return finish(fromRejection(result.error, result), rejectionConsumesPeriod(result.error) ? period : undefined);
}

/** A period is used up only if a claim account now exists for it. */
function rejectionConsumesPeriod(error: FriendlyError | undefined): boolean {
  return error?.name === "ClaimAlreadyExists";
}

/** Map the program's own refusals onto the same outcomes as the pre-checks (they can race). */
function fromRejection(error: FriendlyError | undefined, result: TxResult): Omit<ClaimAttempt, "at" | "conversions"> {
  const link = { signature: result.signature, explorerUrl: result.explorerUrl };
  switch (error?.name) {
    case "TermHasPendingClaim":
      return {
        status: "waiting",
        message: "Waiting for the current claim to settle. New conversions are recorded and will be included in the next claim.",
        ...link,
      };
    case "NothingToPay":
      return { status: "nothingNew", message: "Every conversion so far is already covered by what has been paid.", ...link };
    case "DeadlinePassed":
    case "CampaignClosed":
      return { status: "closed", message: error.message, ...link };
    case "ClaimAlreadyExists":
      return { status: "failed", message: "That period was already claimed. Retry to file under the next one.", ...link };
    default:
      return { status: "failed", message: error?.message ?? "The claim transaction failed.", ...link };
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
