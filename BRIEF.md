# Project brief — Alfrd Hackathon (shared working doc — remove or keep at end)

_Status as of Sat 5 Dec 2026, ~12:30. Concept chosen; not yet validated with a mentor._

## Hackathon context
- Event: Alfrd Hackathon. Main track: **Solana x Superteam UK — "Money That Moves"**.
- Brief: build a product for a real finance/payments workflow where Solana's
  settlement, cost, or programmability makes a difference to someone.
- **Everything on devnet with test funds.** Starter kit has templates for payouts,
  invoices and sandbox agent payments — check it before building from scratch.
- Prizes (main track): 500 / 300 / 200 USDG.
- Optional add-on challenges (can enter alongside main track):
  - **ElevenLabs "Money Talks"**: voice with a real job (explain a payment, let the user
    correct an amount, retry, or confirm an action that moves money).
  - **n8n "Flow State"**: connect 2+ tools for a recurring finance task, show a run and a
    point where a person reviews/retries/intervenes.
- Credits available: Devin, ElevenLabs, Gemini, n8n (1 month each).

### Hard requirements from the brief
1. One payment working end to end on devnet.
2. Save the devnet tx signature; put an **Explorer link in the README**.
3. Show and explain a **failed payment** and a **repeated request** (no double pay).
4. One real input, an observable result, and one case that needs review.
5. **No keys in the repo or the screen recording.**

## The idea: escrowed, performance-based creator sponsorship payouts
Working names: **Unchased** (preferred), Termsheet, Dealbound, Cleared.

**Problem.** Creator brand deals are written as contracts but paid like favours.
Payment comes Net 30/60/90+ after invoicing, often late; agencies sit in the middle
and hold funds. Deals include conditions (go-live gates, view targets, per-signup
rates, stretch bonuses, caps) where **neither party should control the outcome** — yet
today the brand controls both the money and the data that decides payout.
UK angle: proposed reforms would cap supplier payment terms at 60 days.

**Product.** At signing, deal terms are encoded and the brand funds the **maximum possible
payout** into an on-chain escrow. Payouts release on verified or uncontested performance.

### Core mechanisms (the differentiators)
1. **Terms from the real contract.** An LLM (Gemini) parses a negotiated brief into
   structured terms (base + gate, tiered bonuses, per-unit rate with cap, deadline,
   clawback window, splits). Both parties review and sign. Program computes payouts
   deterministically from terms + metrics.
2. **Two kinds of metrics:**
   - *Publicly verifiable* (e.g. YouTube views via YouTube Data API) → oracle/attestor.
   - *Brand-controlled* (signups, sales) → **optimistic settlement**: creator files a
     claim with evidence; brand has a challenge window; **silence = payout**; a challenge
     sends it to review with funds still locked.
3. **Atomic splits at release** (creator / manager / agency) — nobody in the middle holds money.
4. **Unearned escrow auto-refunds** to the brand at campaign end.
5. **Idempotency:** each claim is a PDA keyed by (campaign, metric, period) → can't pay twice.

### Value proposition (and the honest caveats)
- Creator: guaranteed funds exist from day one; no chasing invoices; brand can't stall.
- Brand: pays only for verified performance; unearned budget refunded; no invoice/reconciliation
  admin; audit trail; access to creators who refuse long terms (and potentially lower rates
  in exchange for certainty). **Caveat:** brands give up float (Net-90 is a cash benefit to
  them) — pitch must justify this.
- Fees: strong argument **cross-border only** (UK→Brazil/Nigeria/Philippines). Domestic UK
  Faster Payments is already free/instant, and off-ramping has fees. Lead with neutrality +
  programmability + global reach; cost is supporting.
- Arbiter: for the demo, a neutral reviewer named at signing + silence-pays defaults.
  Decentralised arbitration = roadmap.

### Competitive landscape (we are NOT first — differentiate)
Existing hackathon projects/products do escrow + view-based payouts (incl. one on Solana devnet
using zkTLS view proofs; Chainlink-oracle tweet verification; Circle partner "Tunnl").
Mostly cover public metrics only. Our angle: **brand-controlled metrics via optimistic
settlement + contract-to-terms parsing + agency splits.** Avoid "pact" in the name (Pactory exists).

### Pitch line
"Creator deals are written as contracts but paid like favours. We escrow the money at signing,
encode the terms, and release on verified or uncontested performance — the creator never chases
an invoice, and the brand only pays for performance that actually happened."

## Solana concepts (quick reference)
- State = global key-value store of **accounts** {lamports, data, owner program, executable}.
- **Programs** = stateless sBPF executables (Rust/Anchor); only the owner program can write an
  account's data. One program serves all users (class/instance analogy).
- **PDAs** = addresses derived from seeds + program ID; program can "sign" for them → escrow vaults,
  per-campaign/per-claim records.
- **CPI** = our program calls the Token Program to move USDG out of escrow.
- **Mint** defines a currency (USDG); token accounts reference the mint; ATAs may need creating.
- Chain is **passive**: nothing runs on a schedule. Off-chain keeper (backend / n8n) must trigger
  deadline checks, challenge-window expiries, refunds.
- Txs expire with their recent blockhash (~60-90s) — relevant to retry handling.

## Proposed architecture (draft)
- **On-chain (Anchor program):** `create_campaign` (terms + fund escrow PDA), `submit_claim`,
  `challenge_claim`, `resolve_claim` (arbiter), `finalize_claim` (after window, silence = pay,
  atomic split via CPI), `close_campaign` (refund unearned).
- **Off-chain:** web app (brand + creator views, live status, Explorer links), terms parser
  (Gemini), metrics attestor (YouTube API), keeper for window expiry.
- **Optional:** ElevenLabs voice ("how far am I from the views bonus / why was my claim
  challenged?") and n8n (referral events → evidence → claim → notify brand).

## Demo script (draft)
1. Brand pastes deal brief → parsed terms → both sign → max payout escrowed (Explorer link).
2. Go-live gate met → base payout releases (split to creator + manager).
3. Views cross target (real YouTube count) → bonus pays.
4. Creator claims signups → brand silent → window expires → pays.
5. Second claim challenged → goes to review, funds stay locked.
6. Replay a claim → rejected, no double pay.
7. Campaign ends → unearned budget refunds to brand.

## Open questions / next steps
- [ ] Validate with a Superteam UK mentor: how do they pay bounties/grants/creators, what goes wrong?
- [ ] Ask mentor for devnet SOL + test USDG; check starter kit templates.
- [ ] Decide scope: full Anchor program vs. client-side + SPL approve fallback.
- [ ] Decide which optional challenges to enter (ElevenLabs / n8n / both).
- [ ] Split work across team; pick product name.
