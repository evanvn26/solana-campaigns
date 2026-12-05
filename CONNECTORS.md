# CONNECTORS SPEC — neutral tracking that feeds claims (parallel task)

Why this matters: without connectors the creator types in their own numbers, so tracking is not
neutral. This adds a tracked referral link + a brand conversion postback, and files claims
automatically from that data. This is the "delegated, reliable tracking" half of the pitch.

## Ground rules (another Claude Code session is working in this same folder)
- **Do NOT edit**: `programs/`, `tests/`, `tests-svm/`, `Anchor.toml`, root `package.json`,
  `package-lock.json`, `tsconfig.json`, `app/src/lib/unchased/**`, `app/src/lib/server/actions.ts`.
  No program changes — connectors feed the existing `submit_claim` instruction.
- **New files only**, plus at most: one link/section added to an existing UI component, and one line
  in `.gitignore` for the data folder.
- **Commit only your own paths** (`git add <specific files>`), never `git add -A` / `git commit -a`.
  The other session has uncommitted work.
- No new npm dependencies unless unavoidable (Node `crypto` + Next.js are enough).
- Timebox: ~25 minutes. Working + simple beats complete.

## How to file a claim (existing code — reuse, don't modify)
Call `executeAction` from `app/src/lib/server/actions.ts` server-side:
```ts
executeAction({
  action: "submitClaim",
  campaign: "<campaign address>",
  params: { termIndex, period, claimedValue, evidence }, // evidence: string, hashed to evidence_hash
})
```
It signs as the creator demo wallet. Program rules to respect:
- PerUnit terms: `claimedValue` is the **cumulative** count; payout = min(value*rate, cap) - paid.
- Each claim needs a **new `period`** for that term (a reused period is a duplicate and is rejected).
- Only **one pending claim per term**: if one is pending, the program rejects — surface that as
  "Waiting for the current claim to settle", not an error.

## Build
1. **Data store** — `app/.data/connectors.json` (add `.data/` to `.gitignore`). Shape:
   `{ links: { [code]: { campaign, termIndex, createdAt } }, clicks: { [code]: number },
      conversions: { [code]: { [eventId]: { at } } }, periods: { [campaign:term]: number } }`.
   Write atomically (write temp file, then rename).
2. **Create link** — `POST /api/links { campaign, termIndex }` → `{ code, url: "/r/<code>" }`.
   Only allowed for a PerUnit term.
3. **Tracked redirect** — `GET /r/[code]`: increment clicks, then redirect to `/brand-demo?ref=<code>`.
4. **Fake brand site** — `/brand-demo`: a small branded signup page ("Acme Notes — create your
   account"). Submitting the form calls the postback with `ref` and a fresh event id
   (`crypto.randomUUID()`). Visually clearly a *different site* from the dashboard.
5. **Postback API** (what a real brand would integrate) — `POST /api/conversions { ref, eventId }`:
   - Unknown ref → 404. Missing eventId → 400.
   - **Idempotent by eventId**: a repeat returns `{ ok: true, duplicate: true }` and does not count twice.
   - After recording, try to auto-file a claim (step 6).
6. **Auto-claim** — `fileClaimFromConversions(code)`: count = number of unique conversions;
   period = next period for that (campaign, term); evidence = JSON of
   `{ code, clicks, eventIds (sorted) }`; call `executeAction` submitClaim with
   claimedValue = count. On a "pending claim" rejection, don't advance the period; return
   `{ waiting: true }`. Also expose `POST /api/links/[code]/claim` to retry manually.
7. **UI** — in the Creator view (or a small new panel component), for PerUnit terms: "Create tracked
   link" button, the link, live clicks / conversions / last claim result with Explorer link. Label
   claims from this path as **Source: tracked conversions** (vs manual).

## Test (quick, before demo)
- Click link → click counted → brand page → sign up → conversion counted → claim appears Pending with
  Explorer link.
- Send the same eventId twice with curl → second is `duplicate: true`, count unchanged.
- Sign up again while a claim is pending → recorded, `waiting: true`; after the window, finalize →
  manual retry files the next cumulative claim.
- `npm run build` (or the app's typecheck) passes.

## Pitch line this enables
"The brand integrates one postback URL — the same pattern affiliate networks already use. Clicks are
counted by us, conversions are reported by the brand, and claims file themselves. The creator never
types a number; the brand can only stop a payout by challenging it on the record."

---

## Status and handoff (written by the connectors session, 5 Dec 2026)

**Built and on `main`.** Everything in the Build list above exists. Files:

- `app/src/lib/server/connectors/` — `store.ts` (data file), `core.ts` (logic), `index.ts` (wiring to
  the chain and `executeAction`), `http.ts`, `connectors.test.ts`
- `app/src/app/api/links/`, `app/src/app/api/links/[code]/claim/`, `app/src/app/api/conversions/`,
  `app/src/app/r/[code]/`, `app/src/app/brand-demo/` (page, form, and its own `signup` backend route)
- `app/src/components/TrackedLinksPanel.tsx`, rendered from `Dashboard.tsx` right after `ClaimForm`:
  `{campaignActive && <TrackedLinksPanel campaign={campaign} decimals={token.decimals} disabled={!ready} />}`
  If `Dashboard.tsx` is rewritten, keep that line (and its import) or the feature disappears from the UI.
- `app/src/lib/trackedEvidence.ts` — browser-safe `parseTrackedEvidence(text)`.

**For the UI session**

- To label a claim's source in the claims list: `parseTrackedEvidence(claim.evidence?.text)` returns
  `{ link, clicks, conversions, eventsSha256 }` for an auto-filed claim and `null` for a manual one.
  Auto-filed evidence is JSON, so without this it shows as raw JSON.
- The panel uses `Panel`, `Button`, `Tag`, `ExplorerLink` from `ui.tsx` and `termName`, `termRule` from
  `format.ts`. Renaming or removing any of those breaks it.
- Nothing here edits `types.ts`, `memo.ts`, `actions.ts` or the program.

**Where it differs from the spec above, and why**

1. The postback needs `Authorization: Bearer <secret>`. Without it the creator could report their own
   conversions. The secret is `postbackSecret` in `app/.data/connectors.json` (gitignored, generated
   on first use). The brand-demo form therefore posts to `/brand-demo/signup`, which sends the
   postback server-to-server.
2. Evidence is `{ source, link, clicks, conversions, events_sha256 }`, not the list of event ids:
   on-chain evidence is capped at 280 characters. `GET /api/conversions?ref=<code>` returns the
   sorted ids and the same digest.
3. A term has one link (asking again returns it), because claims are cumulative per term.
4. The next period is one past the highest period any claim on the term has used, read from the
   chain, so manual and automatic claims cannot collide.
5. The postback returns immediately and files the claim in the background; add `?wait=1` to get the
   claim outcome in the response. Outcomes are also stored per link (`lastClaim` in `GET /api/links`).

**Tested:** `npx tsx app/src/lib/server/connectors/connectors.test.ts` (18 offline checks), and every
route with curl against the dev server. **Not tested:** a real claim transaction and the panel on
screen — both need a campaign on-chain, which needs the program deployed.
