# Solana Campaigns

**Escrowed, performance-based creator sponsorship payouts on Solana devnet.**

Creator deals are written as contracts but paid like favours. Solana Campaigns escrows the money at
signing, encodes the terms, and releases it on verified or uncontested performance — the creator
never chases an invoice, and the brand only pays for performance that actually happened.

The project is called Solana Campaigns for now; the on-chain program keeps its original name,
`unchased`.

This is the **base build**: a working, non-final MVP whose priority is a correct, reliable state
machine. It is built for **devnet with test funds**, but it is **not deployed there yet**: there was
no devnet SOL to deploy with on the day (see [Devnet proof](#devnet-proof)). Everything below has
been run on a local validator instead, with the same compiled program and real transactions. See
[BRIEF.md](BRIEF.md) for the product context and [BUILD.md](BUILD.md) for build and deploy steps.

## How it works

1. **Brand creates a campaign** with up to four terms and funds the *maximum possible payout* into
   an escrow vault owned by the program.
2. **Creator files a claim** against a term for a period, with a hash of the evidence. The payout is
   computed on-chain from the term's rule.
3. **Brand has a challenge window.** Silence pays: once the window closes, anyone can finalize the
   claim and the vault pays the creator. A challenge locks the funds and sends the claim to the
   **arbiter**, who approves (pays) or rejects it.
4. **After the deadline**, the brand closes the campaign and everything not earned is refunded.

Term types:

| Term | Pays | Example |
|---|---|---|
| `GatedFlat { amount }` | `amount`, once, when the claimed value is ≥ 1 | 500 when the video goes live |
| `ThresholdBonus { threshold, amount }` | `amount`, once, when the claimed value ≥ `threshold` | 300 at 100,000 views |
| `PerUnit { rate, cap }` | `min(value × rate, cap) − already paid` (value is cumulative) | 2 per signup, capped at 400 |

```
Campaign:  Active ──close_campaign──▶ Closed

Claim:     (none) ──submit_claim──▶ Pending ──finalize_claim (window over)──▶ Paid
                                       │
                                       └─challenge_claim (window open)──▶ Challenged
                                                                             ├─resolve_claim(true)──▶ Paid
                                                                             └─resolve_claim(false)─▶ Rejected
```

A claim is a PDA keyed by `(campaign, term, period)`, so the same claim can never be created — or
paid — twice.

## Repo layout

| Path | What |
|---|---|
| `programs/unchased/src/lib.rs` | The Anchor program (one file, so it can be pasted into Solana Playground) |
| `tests/unchased.ts` | Anchor tests: happy path for all three term types and every invariant |
| `tests-svm/unchased.svm.ts` | The same cases run against the compiled program in an in-process runtime — no toolchain, no SOL |
| `scripts/setup-devnet.ts` | Creates role wallets, funds them, creates the tUSDG test mint, writes `.env.local` |
| `scripts/demo.ts` | CLI walkthrough of the happy path and failure cases, with Explorer links |
| `scripts/selfcheck.ts` | Offline check that the IDL and the TypeScript client agree |
| `scripts/sync-idl.ts` | Copies the IDL from `anchor build` into the app |
| `app/` | Next.js web app (Brand and Creator views) |
| `app/src/lib/server/connectors/` | Tracked links, conversion postback and auto-filed claims |
| `app/src/lib/unchased/` | Client library shared by the app and the scripts |

## Quick start

```bash
npm install
npm run selfcheck        # offline sanity check

# Deploy the program — see BUILD.md (WSL + Anchor, or Solana Playground)

npm run setup:devnet     # role wallets, SOL, tUSDG mint, .env.local
#   then set PROGRAM_ID=<deployed program ID> in .env.local
npm run demo             # full walkthrough from the CLI (~3 minutes)
npm run dev              # web app at http://localhost:3000
```

## Running the demo locally

Devnet's RPC faucet is closed and the web faucet's limit was used up on the day, so there was no
SOL to deploy with. A local validator has unlimited SOL and loads the compiled program at
genesis, so the whole product runs with real transactions and no deployment. The binary it loads
(`tests-svm/fixtures/unchased.so`) is the same one that passes the 38-check suite.

**1. Start the validator** (WSL, Linux or macOS; needs the Solana CLI — see BUILD.md):

```bash
solana-test-validator --reset \
  --bpf-program MNC1Yztbeqqih6ytiKqqcYQnLqMbh3GSFS37659dhoE tests-svm/fixtures/unchased.so
```

Leave it running. From Windows, `http://127.0.0.1:8899` reaches a validator inside WSL.

**2. Point the scripts and the app at it** (any shell, including PowerShell):

```bash
cp env.localnet.example .env.localnet.local
npm run localnet:setup     # 10 SOL per role, tUSDG mint, 10,000 to the brand
npm run localnet:demo      # the full CLI walkthrough: 33 transactions
npm run localnet:dev       # the web app on http://localhost:3000
```

These go through `scripts/with-env.ts`, which layers `.env.localnet.local` over `.env.local`.
Devnet settings are never changed, and setup writes the local mint to the localnet file only.

Explorer links use `?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899`, so the real Solana
Explorer reads the local validator. They only open on this machine while the validator runs, and
your browser may ask for permission to let explorer.solana.com reach the local network.

## Devnet proof

_Nothing has been deployed to devnet yet, so the links below are placeholders. Deploying needs about
6 devnet SOL, and on the day the RPC faucet was closed and the web faucet's limit was used up. The
same flow has been run end to end on a local validator instead (see "Running the demo locally")._

_Fill these in after running `npm run demo` — it writes every link to `demo-proof.md`._

| What | Explorer link |
|---|---|
| Program | `https://explorer.solana.com/address/<PROGRAM_ID>?cluster=devnet` |
| Campaign created, max payout escrowed | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| **Payment end to end** — claim filed | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| **Payment end to end** — finalized after silent window, creator paid | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| **Failed payment** — claim below threshold rejected (`ConditionNotMet`) | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| **Repeated request** — same claim again rejected (`ClaimAlreadyExists`), no double pay | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| **Needs review** — claim challenged, funds stay locked | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| Arbiter resolves the challenged claim | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |
| Campaign closed, unearned escrow refunded | `https://explorer.solana.com/tx/<SIGNATURE>?cluster=devnet` |

Rejected transactions have links too: the demo and the app send a transaction the program will
refuse *on purpose* (after simulation has told us why), so the failure is recorded on-chain.

## Invariants

Each is enforced with an explicit program error and covered in `tests/unchased.ts` and
`tests-svm/unchased.svm.ts`.

| Invariant | Enforced by | Error |
|---|---|---|
| Vault holds `total_funded − total_paid` while Active | Re-checked after every transfer in `create_campaign`, `pay_claim`, `close_campaign` | `VaultInvariantViolated` |
| `term.paid` never exceeds the term's maximum | `pay_claim` | `TermOverpaid` |
| Same `(campaign, term, period)` claim can never be created twice | Claim PDA + freshness check in `submit_claim` | `ClaimAlreadyExists` |
| One unresolved claim per term | `term.has_pending` | `TermHasPendingClaim` |
| No challenge after the window | `challenge_claim` | `ChallengeWindowClosed` |
| No finalize before the window, or on a challenged claim | `finalize_claim` | `ChallengeWindowOpen`, `ClaimNotPending` |
| No claims after the deadline or after close | `submit_claim` | `DeadlinePassed`, `CampaignClosed` |
| No close before the deadline or with unresolved claims | `close_campaign` | `DeadlineNotReached`, `PendingClaimsExist` |
| Only the right role signs each instruction | `has_one` constraints | `NotBrand`, `NotCreator`, `NotArbiter` |
| All arithmetic is checked | `checked_*` everywhere; per-unit maths widened to `u128` | `MathOverflow` |
| Accounts from another campaign cannot be substituted | `has_one` + PDA seeds | `AccountMismatch` |

Two deliberate design choices worth knowing:

- **The vault check is `>=` at payout, not `==`.** In normal operation the two sides are equal (the
  tests assert equality). The program only requires that the vault *covers* what is owed, because
  with strict equality anyone could freeze a campaign by sending one stray token to the vault.
  Any such excess is refunded to the brand at close.
- **Duplicate claims use `init_if_needed` plus a freshness check** rather than plain `init`, so a
  replay fails with the readable `ClaimAlreadyExists` instead of a generic System Program error.

## Web app

One screen per deal, laid out like a statement: where the money is first, detail after.

- **Sidebar** — switch between the Brand and Creator wallets, and pick a deal. Each deal
  shows what it currently holds.
- **Statement** — the amount held in escrow, and one bar splitting everything funded at signing into
  paid, awaiting its challenge window, frozen and not yet claimed. Under it, one line saying what
  the current role should do next.
- **Claims** — each with the evidence the creator published, a check that it matches the hash on the
  claim, a line that drains as the challenge window runs out, and the actions that role can take
  (Dispute, Joint release, Release payout).
- **Terms, Activity, Parties** — per-term progress, every transaction with an Explorer link, and the
  three wallets.

**Proposing and signing.** The brand writes the terms (*New deal*) and sends them to the creator.
Nothing is on-chain at that point. When the creator clicks *Sign and accept*, one transaction creates
the campaign, moves the escrow out of the brand wallet, and carries the creator's signature — so
either both parties are bound or neither is. Unsigned proposals live in the dev server's memory and
are lost if it restarts.

**Names and evidence are on-chain, not in a database.** The program stores numbers only. The app
adds an SPL Memo instruction to the same transaction (`app/src/lib/unchased/memo.ts`):

- beside `create_campaign`: the deal name and each term's name and unit, with the creator as a
  required memo signer (this is how the creator's acceptance is recorded);
- beside `submit_claim`: the evidence text. The app hashes it and compares it with the evidence hash
  the program stored.

The program does not read these memos. A campaign created without one (for example by
`npm run demo`) still works; the app shows it as unnamed and not co-signed.

**Demo without a backend.** `http://localhost:3000/demo` is a separate page, not a mode of the app.
A bar at the top picks a stage of one deal (proposal sent, signed, claim in window, window closed,
first payout, claim frozen, joint release, tracked signups, deadline passed, closed). Everything
under the bar is the real app, unchanged, showing what the Brand or the Creator sees at that point;
its buttons work.

How: while that page is open, the app's `/api/...` requests are answered in the browser
(`app/src/lib/demo/mockApi.ts`) by an engine that applies the program's rules and the connectors'
behaviour (`engine.ts`) and returns the route handlers' response shapes. Each stage is produced by
replaying the deal's history through that engine (`stages.ts`), with a 48-hour challenge window and
30 days to claim. Nothing reaches the server or a cluster, so Explorer links are switched off there.
The engine is a simulation written for this page, not the program itself.

```mermaid
flowchart LR
  P[Brand proposes] --> S[Creator signs<br/>escrow funded]
  S --> C[Creator claims]
  C -->|brand silent,<br/>window closes| Paid[Paid from escrow]
  C -->|brand disputes| F[Frozen:<br/>fraud review]
  F -->|joint release| Paid
  T[Tracked link:<br/>brand reports signups] --> C
  Paid --> X[Deadline: brand closes,<br/>unclaimed refunded]
```

On-chain state is the source of truth for everything that has been signed: the app polls the
campaign, its claims and its transaction history. Countdowns run against the cluster's clock, not the
browser's. Program errors are shown as plain sentences. A **Failure lab** checkbox lets the current
role attempt any action, to show what the program refuses.

> **Demo signing.** The app's `/api/tx` route signs with keypairs stored on the server
> (`DEMO_SIGNING=true`). That is for demos on devnet only: the route has no authentication, so do
> not expose the dev server publicly or point it at wallets holding real funds.

## Connectors: tracked conversions

Without a connector the creator types in their own numbers. This adds neutral tracking for
per-unit terms, using the pattern affiliate networks already use:

1. **Tracked link.** `POST /api/links { campaign, termIndex }` gives a per-unit term its link,
   `/r/<code>`. A term has exactly one link, because its claims are cumulative.
2. **Clicks are counted by Solana Campaigns.** `GET /r/<code>` counts the visit and redirects to the
   brand's site with `?ref=<code>`.
3. **Conversions are reported by the brand.** The brand's server calls one postback:

   ```
   POST /api/conversions
   Authorization: Bearer <postback secret>
   { "ref": "<code>", "eventId": "<the brand's own id for this signup or order>" }
   ```

   It is idempotent by `eventId` (a retry answers `duplicate: true` and counts nothing), and it
   requires the brand's secret, so the creator cannot report conversions for themselves.
4. **Claims file themselves.** Each new conversion triggers a `submit_claim` for the cumulative
   count, signed by the creator wallet, with evidence
   `{ source, link, clicks, conversions, events_sha256 }`. `GET /api/conversions?ref=<code>`
   returns the event ids and the same digest, so the brand can check a claim against its own
   records before the challenge window closes.
5. While a claim is unresolved, new conversions are recorded and the link shows **Waiting**;
   nothing is sent. `POST /api/links/<code>/claim` (the panel's "File claim now") files the next
   cumulative claim once the previous one has settled.

`/brand-demo` is a stand-in brand site ("Acme Notes") with its own backend route that sends the
postback server-to-server. Connector data lives in `app/.data/connectors.json` (gitignored); it
is the input to claims, not a record of money.

```bash
npx tsx app/src/lib/server/connectors/connectors.test.ts   # 18 offline checks of the logic
```

Not yet done: the postback secret is one shared demo secret rather than one per brand; clicks
are raw counts with no bot or duplicate filtering; and nothing files the next claim on a
schedule after a window closes.

## Stubbed or unverified

Being straight about where this stands:

**Verified**
- TypeScript typechecks (`npm run typecheck`), the web app builds (`npm run build:app`) and renders.
- `npm run selfcheck`: the committed IDL loads in Anchor's client; every instruction encodes with the
  right discriminator and account list; account layouts match the sizes allocated in `lib.rs`.
- `programs/unchased/src/lib.rs` **compiles in Solana Playground** as-is.
- **The compiled program passes `npm run test:svm`: 38 of 38 checks** (19 cases, each run on SPL
  Token and on Token-2022). This executes the real binary in an in-process Solana runtime
  (solana-bankrun) with the real token programs: every invariant in the table above, exact
  window and deadline boundaries, replay protection, wrong signers, account substitution,
  overflow, and creation of the creator's token account on first payout. Highest compute use
  seen is about 80,000 units (`finalize_claim`), well under the 200,000 default.
- The committed IDL (`app/src/lib/unchased/idl/unchased.json`) is hand-written in the Anchor 0.30+
  format. It was compared against the IDL Playground generated from the same source: instructions,
  account order and flags, argument and account types, and all 27 error codes match.

- **Run end to end on a local validator** (the same binary, real RPC, real transactions):
  - `scripts/setup-devnet.ts`, and `scripts/demo.ts`: all 33 steps, each success and each expected
    rejection, with balances reconciling.
  - The web app's current screens, clicked through as brand and creator: propose and sign (one
    transaction, both signatures, deal memo), a claim with evidence that matches its on-chain hash,
    dispute, and joint release.
  - The connectors flow, on the previous version of the screens (before the arbiter view was
    replaced by joint release): tracked link → signup on the brand site → postback → auto-filed
    claim → waiting → release after a silent window → next cumulative claim.

**Not yet verified — nothing has executed on devnet**
- The program has **not been deployed** (waiting on devnet SOL), so nothing has run on a real
  cluster. The in-process runtime runs the same binary and token programs, but it is not a
  validator: fees, RPC behaviour and real clock drift are not exercised.
- `tests/unchased.ts` has **not been run** (it needs `anchor test` and a local toolchain). Its
  cases are the ones ported to `tests-svm/`, which do pass.
- The program has not been built with a local Anchor 0.31.1 toolchain (only in Playground, which
  uses an older Anchor).
- `scripts/demo.ts` and the app's transaction paths have not been run against devnet (they need the
  deployed program).
- Token-2022 is exercised with a plain Token-2022 mint only. Real USDG may carry extensions that
  have not been tried.

**Stubbed / simplified in the base build**
- The arbiter is a single key named at campaign creation. The app has no arbiter view: a disputed
  claim shows as "Frozen — fraud review", and **Joint release** signs `resolve_claim(true)` with that
  key, standing in for a 2-of-2 brand + creator release the program does not have yet. Rejecting a
  claim (`resolve_claim(false)`) is still in the program but no longer reachable from the app.
- Evidence is a SHA-256 hash on the claim plus the text in a memo; the app checks they match, but
  nothing judges whether the evidence is true.
- The creator's signature on a deal is recorded on-chain but not required by the program: the app
  enforces the propose-then-sign flow, the program would still accept a brand-only `create_campaign`.
- The memo transactions (deal names, co-signature, evidence) have been run on the local validator
  only, not on devnet.
- No keeper: someone has to click *Finalize* (or run the instruction) after a window closes.
- A challenged claim the arbiter never resolves blocks `close_campaign` indefinitely.
- Claim accounts and the vault token account are not closed, so their rent is not reclaimed.
- Not in base (see BRIEF.md): payout splits, YouTube views attestor, Gemini terms parser, voice, n8n.

## License

MIT — see [LICENSE](LICENSE).
