/**
 * Offline test of the connector logic. No network, no cluster, no deployed program.
 *
 *   npx tsx app/src/lib/server/connectors/connectors.test.ts      (from the repo root)
 *
 * The chain is replaced by `FakeChain`, which applies the same rules as the program's
 * submit_claim for a per-unit term (one unresolved claim per term, a period is used once,
 * payout = min(value * rate, cap) - paid, no claims after the deadline or close).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { TermKindView, TxResult } from "../../unchased/types";

import {
  ConnectorError,
  buildEvidence,
  conversionRecord,
  createLink,
  fileClaimFromConversions,
  getLink,
  getPostbackSecret,
  isPostbackAuthorized,
  listLinks,
  parseTrackedEvidence,
  recordClick,
  recordConversion,
  type ChainPort,
  type TermSnapshot,
} from "./core";
import { fileStore, memoryStore, type ConnectorStore } from "./store";

const CAMPAIGN = "CampaignAddress1111111111111111111111111111";

class FakeChain implements ChainPort {
  kinds: TermKindView[];
  paid = 0n;
  pending: { period: number; payout: bigint } | null = null;
  usedPeriods = new Set<number>();
  status: "active" | "closed" = "active";
  deadline = 2_000;
  chainTime = 1_000;
  submitted: { period: number; claimedValue: string; evidence: string }[] = [];
  /** When set, getTerm hides the pending claim so the program's own rejection path is exercised. */
  hidePending = false;

  constructor(perUnit: { rate: string; cap: string }) {
    this.kinds = [{ type: "gatedFlat", amount: "500" }, { type: "perUnit", ...perUnit }];
  }

  async getTerm(campaign: string, termIndex: number): Promise<TermSnapshot | null> {
    const kind = this.kinds[termIndex];
    if (campaign !== CAMPAIGN || !kind) return null;
    return {
      campaignStatus: this.status,
      deadline: this.deadline,
      chainTime: this.chainTime,
      kind,
      paid: this.paid.toString(),
      hasPending: this.hidePending ? false : this.pending !== null,
      maxPeriod: Math.max(0, ...this.usedPeriods),
    };
  }

  async submitClaim(request: { campaign: string; termIndex: number; period: number; claimedValue: string; evidence: string }): Promise<TxResult> {
    const kind = this.kinds[request.termIndex];
    if (kind.type !== "perUnit") throw new Error("test only claims the per-unit term");
    const reject = (name: string): TxResult => ({ ok: false, signature: `fail-${name}`, error: { name, message: name } });
    this.submitted.push({ period: request.period, claimedValue: request.claimedValue, evidence: request.evidence });

    if (this.usedPeriods.has(request.period)) return reject("ClaimAlreadyExists");
    if (this.status === "closed") return reject("CampaignClosed");
    if (this.chainTime >= this.deadline) return reject("DeadlinePassed");
    if (this.pending) return reject("TermHasPendingClaim");
    const earnedRaw = BigInt(request.claimedValue) * BigInt(kind.rate);
    const earned = earnedRaw > BigInt(kind.cap) ? BigInt(kind.cap) : earnedRaw;
    if (earned <= this.paid) return reject("NothingToPay");

    this.usedPeriods.add(request.period);
    this.pending = { period: request.period, payout: earned - this.paid };
    return { ok: true, signature: `sig-${request.period}`, explorerUrl: `https://explorer/tx/sig-${request.period}` };
  }

  /** Silence pays (or the arbiter approves). */
  pay(): void {
    assert.ok(this.pending, "a claim is pending");
    this.paid += this.pending.payout;
    this.pending = null;
  }

  /** The arbiter rejects a challenged claim. */
  rejectPending(): void {
    assert.ok(this.pending, "a claim is pending");
    this.pending = null;
  }
}

let passed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (cause) {
    failures.push(name);
    console.log(`  ✘ ${name}\n      ${String((cause as Error).message).split("\n").join("\n      ")}`);
  }
}

function expectStatus(fn: () => unknown, status: number): void {
  try {
    fn();
  } catch (cause) {
    assert.ok(cause instanceof ConnectorError, `expected a ConnectorError, got ${String(cause)}`);
    assert.equal(cause.status, status);
    return;
  }
  assert.fail(`expected a ${status} error`);
}

async function setup(perUnit = { rate: "2", cap: "400" }): Promise<{ store: ConnectorStore; chain: FakeChain; code: string }> {
  const store = memoryStore();
  const chain = new FakeChain(perUnit);
  const link = await createLink(store, chain, CAMPAIGN, 1);
  return { store, chain, code: link.code };
}

async function main(): Promise<void> {
  console.log("Links");
  await test("a link can only be created for a per-unit term on a real campaign", async () => {
    const store = memoryStore();
    const chain = new FakeChain({ rate: "2", cap: "400" });
    await assert.rejects(createLink(store, chain, CAMPAIGN, 0), (e: unknown) => e instanceof ConnectorError && e.status === 400);
    await assert.rejects(createLink(store, chain, CAMPAIGN, 9), (e: unknown) => e instanceof ConnectorError && e.status === 404);
    await assert.rejects(createLink(store, chain, "Nope", 1), (e: unknown) => e instanceof ConnectorError && e.status === 404);
    const link = await createLink(store, chain, CAMPAIGN, 1);
    assert.match(link.code, /^[a-z2-9]{8}$/);
    assert.equal(link.url, `/r/${link.code}`);
    assert.deepEqual([link.clicks, link.conversions, link.lastClaim], [0, 0, null]);
  });

  await test("a term has exactly one link: asking again returns the same one", async () => {
    const { store, chain, code } = await setup();
    assert.equal((await createLink(store, chain, CAMPAIGN, 1)).code, code);
    assert.equal(listLinks(store).length, 1);
    assert.equal(listLinks(store, CAMPAIGN).length, 1);
    assert.equal(listLinks(store, "other").length, 0);
  });

  await test("clicks are counted; an unknown code is not", async () => {
    const { store, code } = await setup();
    assert.equal(recordClick(store, code)?.clicks, 1);
    assert.equal(recordClick(store, code)?.clicks, 2);
    assert.equal(recordClick(store, "nosuchcd"), null);
    assert.equal(recordClick(store, "constructor"), null);
    assert.equal(recordClick(store, "__proto__"), null);
    assert.equal(getLink(store, code).clicks, 2);
  });

  console.log("Postback");
  await test("unknown ref is 404, missing eventId is 400", async () => {
    const { store, code } = await setup();
    expectStatus(() => recordConversion(store, "nosuchcd", "e1"), 404);
    expectStatus(() => recordConversion(store, "constructor", "e1"), 404);
    expectStatus(() => recordConversion(store, code, undefined), 400);
    expectStatus(() => recordConversion(store, code, "   "), 400);
    expectStatus(() => recordConversion(store, code, 42), 400);
    expectStatus(() => recordConversion(store, undefined, "e1"), 400);
    expectStatus(() => recordConversion(store, code, "x".repeat(129)), 400);
    assert.equal(getLink(store, code).conversions, 0);
  });

  await test("REPEATED REQUEST: the same eventId never counts twice", async () => {
    const { store, code } = await setup();
    assert.deepEqual(recordConversion(store, code, "order-1"), { duplicate: false, conversions: 1 });
    assert.deepEqual(recordConversion(store, code, "order-1"), { duplicate: true, conversions: 1 });
    assert.deepEqual(recordConversion(store, code, " order-1 "), { duplicate: true, conversions: 1 });
    assert.deepEqual(recordConversion(store, code, "order-2"), { duplicate: false, conversions: 2 });
    // Event ids that collide with object internals are ordinary ids.
    assert.deepEqual(recordConversion(store, code, "constructor"), { duplicate: false, conversions: 3 });
    assert.deepEqual(recordConversion(store, code, "__proto__"), { duplicate: false, conversions: 4 });
    assert.deepEqual(recordConversion(store, code, "__proto__"), { duplicate: true, conversions: 4 });
    assert.equal(getLink(store, code).conversions, 4);
  });

  await test("only the holder of the postback secret is authorized", async () => {
    const { store } = await setup();
    const secret = getPostbackSecret(store);
    assert.ok(secret.length >= 32);
    assert.equal(getPostbackSecret(store), secret, "the secret is stable");
    assert.equal(isPostbackAuthorized(store, secret), true);
    assert.equal(isPostbackAuthorized(store, null), false);
    assert.equal(isPostbackAuthorized(store, ""), false);
    assert.equal(isPostbackAuthorized(store, `${secret}x`), false);
    assert.equal(isPostbackAuthorized(store, secret.slice(0, -1)), false);
  });

  console.log("Auto-filed claims");
  await test("a conversion files a claim for the cumulative count", async () => {
    const { store, chain, code } = await setup();
    recordClick(store, code);
    recordConversion(store, code, "e1");
    const claim = await fileClaimFromConversions(store, chain, code);
    assert.equal(claim.status, "filed");
    assert.deepEqual([claim.period, claim.claimedValue, claim.conversions], [1, "1", 1]);
    assert.equal(claim.signature, "sig-1");
    assert.ok(claim.explorerUrl);
    assert.equal(chain.submitted.length, 1);
    assert.deepEqual(getLink(store, code).lastClaim, claim, "the outcome is stored on the link");
  });

  await test("NEEDS WAITING: while a claim is unresolved nothing is sent and the period is kept", async () => {
    const { store, chain, code } = await setup();
    recordConversion(store, code, "e1");
    await fileClaimFromConversions(store, chain, code);
    recordConversion(store, code, "e2");
    const waiting = await fileClaimFromConversions(store, chain, code);
    assert.equal(waiting.status, "waiting");
    assert.match(waiting.message, /Waiting for the current claim to settle/);
    assert.equal(waiting.conversions, 2, "the conversion is still recorded");
    assert.equal(chain.submitted.length, 1, "no second transaction was sent");
    assert.equal(store.read().periods[`${CAMPAIGN}:1`], 1, "the period did not advance");

    chain.pay();
    const next = await fileClaimFromConversions(store, chain, code);
    assert.equal(next.status, "filed");
    assert.deepEqual([next.period, next.claimedValue], [2, "2"], "the retry files the cumulative count under a new period");
  });

  await test("nothing is filed when there is nothing new to pay", async () => {
    const { store, chain, code } = await setup();
    assert.equal((await fileClaimFromConversions(store, chain, code)).status, "nothingNew");
    recordConversion(store, code, "e1");
    await fileClaimFromConversions(store, chain, code);
    chain.pay();
    const again = await fileClaimFromConversions(store, chain, code);
    assert.equal(again.status, "nothingNew");
    assert.equal(chain.submitted.length, 1);
  });

  await test("the cap is respected: conversions past it are recorded but not claimed", async () => {
    const { store, chain, code } = await setup({ rate: "2", cap: "4" });
    recordConversion(store, code, "e1");
    recordConversion(store, code, "e2");
    recordConversion(store, code, "e3"); // 3 * 2 = 6, capped at 4
    const claim = await fileClaimFromConversions(store, chain, code);
    assert.equal(claim.status, "filed");
    chain.pay();
    assert.equal(chain.paid, 4n);
    recordConversion(store, code, "e4");
    const capped = await fileClaimFromConversions(store, chain, code);
    assert.equal(capped.status, "capReached");
    assert.equal(capped.conversions, 4);
    assert.equal(chain.submitted.length, 1);
  });

  await test("a claim the arbiter rejected is filed again under a new period", async () => {
    const { store, chain, code } = await setup();
    recordConversion(store, code, "e1");
    await fileClaimFromConversions(store, chain, code);
    chain.rejectPending();
    const retry = await fileClaimFromConversions(store, chain, code);
    assert.equal(retry.status, "filed");
    assert.deepEqual([retry.period, retry.claimedValue], [2, "1"]);
  });

  await test("periods already used by manual claims are skipped", async () => {
    const { store, chain, code } = await setup();
    chain.usedPeriods.add(1).add(5); // the creator filed periods 1 and 5 by hand
    recordConversion(store, code, "e1");
    const claim = await fileClaimFromConversions(store, chain, code);
    assert.equal(claim.status, "filed");
    assert.equal(claim.period, 6);
  });

  await test("after the deadline or close, conversions are recorded but nothing is sent", async () => {
    const { store, chain, code } = await setup();
    recordConversion(store, code, "e1");
    chain.chainTime = chain.deadline;
    assert.equal((await fileClaimFromConversions(store, chain, code)).status, "closed");
    chain.chainTime = 1_000;
    chain.status = "closed";
    assert.equal((await fileClaimFromConversions(store, chain, code)).status, "closed");
    assert.equal(chain.submitted.length, 0);
    assert.equal(getLink(store, code).conversions, 1);
  });

  await test("conversions arriving together produce exactly one claim", async () => {
    const { store, chain, code } = await setup();
    const attempts = await Promise.all(
      ["a", "b", "c", "d", "e"].map((id) => {
        recordConversion(store, code, id);
        return fileClaimFromConversions(store, chain, code);
      }),
    );
    assert.equal(attempts.filter((a) => a.status === "filed").length, 1);
    assert.equal(attempts.filter((a) => a.status === "waiting").length, 4);
    assert.equal(chain.submitted.length, 1);
    assert.equal(chain.submitted[0].claimedValue, "5", "the one claim covers every conversion recorded before it ran");
  });

  await test("the program's own rejections map to the same outcomes (pre-checks can race)", async () => {
    const { store, chain, code } = await setup();
    recordConversion(store, code, "e1");
    await fileClaimFromConversions(store, chain, code);
    recordConversion(store, code, "e2");
    chain.hidePending = true; // our read says "no pending claim"; the program disagrees
    const raced = await fileClaimFromConversions(store, chain, code);
    assert.equal(raced.status, "waiting");
    assert.equal(raced.signature, "fail-TermHasPendingClaim");
    assert.equal(store.read().periods[`${CAMPAIGN}:1`], 1, "a rejected attempt does not use up a period");
  });

  console.log("Evidence");
  await test("evidence fits on-chain at any volume and commits to the exact event list", async () => {
    const { store, chain, code } = await setup({ rate: "1", cap: "1000000000" });
    for (let i = 0; i < 5000; i++) recordConversion(store, code, `order-${i}-${"x".repeat(40)}`);
    recordClick(store, code);
    const claim = await fileClaimFromConversions(store, chain, code);
    assert.equal(claim.status, "filed");
    const evidence = claim.evidence!;
    assert.ok([...evidence].length <= 280, `evidence is ${evidence.length} characters; the on-chain limit is 280`);
    const parsed = parseTrackedEvidence(evidence);
    assert.ok(parsed);
    assert.deepEqual([parsed.link, parsed.clicks, parsed.conversions], [code, 1, 5000]);
    const record = conversionRecord(store, code);
    assert.equal(record.eventIds.length, 5000);
    assert.equal(parsed.eventsSha256, record.digest, "the brand can recompute the digest from the event list");
    assert.equal(buildEvidence(code, 1, record.eventIds), evidence);
  });

  await test("manual evidence is not mistaken for tracked evidence", () => {
    assert.equal(parseTrackedEvidence("https://example.com/analytics"), null);
    assert.equal(parseTrackedEvidence('{"source":"something-else","link":"x"}'), null);
    assert.equal(parseTrackedEvidence(""), null);
    assert.equal(parseTrackedEvidence(null), null);
  });

  console.log("Storage");
  await test("the data file is written atomically and survives a reload", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unchased-connectors-"));
    try {
      const file = path.join(dir, "nested", "connectors.json");
      const chain = new FakeChain({ rate: "2", cap: "400" });
      const first = fileStore(file);
      const link = await createLink(first, chain, CAMPAIGN, 1);
      recordClick(first, link.code);
      recordConversion(first, link.code, "e1");
      recordConversion(first, link.code, "__proto__");
      await fileClaimFromConversions(first, chain, link.code);

      const reloaded = fileStore(file); // a new process would see exactly this
      const view = getLink(reloaded, link.code);
      assert.deepEqual([view.clicks, view.conversions, view.lastClaim?.status], [1, 2, "filed"]);
      assert.equal(getPostbackSecret(reloaded), getPostbackSecret(first));
      assert.deepEqual(recordConversion(reloaded, link.code, "e1"), { duplicate: true, conversions: 2 });
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ["connectors.json"], "no temporary files are left behind");
      assert.equal(({} as Record<string, unknown>).at, undefined, "Object.prototype was not polluted");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exit(1);
}

main().catch((cause) => {
  console.error(`\nTest run crashed: ${(cause as Error).stack ?? cause}`);
  process.exit(1);
});
