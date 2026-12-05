# LOCALNET DEMO SPEC — run the full app with no devnet SOL (fallback)

Why: devnet SOL is unavailable, so we can't deploy. A local validator gives unlimited SOL, loads our
already-compiled program at genesis (no deploy transaction needed), and lets the app send real
transactions that open in the real Solana Explorer via a custom RPC URL. Devnet stays plan A: if
SOL arrives, deploy there instead and keep this as backup.

## Ground rules
- Other sessions are editing app/ and connectors. Do NOT edit programs/, tests/, tests-svm/,
  app/src/components/, app/src/lib/unchased/types.ts or memo.ts.
- Config changes go in a separate env file, never by changing defaults. Never commit keys/ or .env*.local.
- Commit only your own paths (`git add <files>`).

## Steps
1. **Toolchain (WSL).** If `solana-test-validator` isn't on PATH in WSL, install the Agave CLI with
   the official installer (`sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"`), or use
   Surfpool if already present. No Anchor needed.
2. **Start the validator with our program preloaded** (WSL, repo root):
   ```
   solana-test-validator --reset \
     --bpf-program MNC1Yztbeqqih6ytiKqqcYQnLqMbh3GSFS37659dhoE tests-svm/fixtures/unchased.so
   ```
   This binary is the exact Playground build that passed all 38 bankrun checks. Confirm it loaded:
   `solana program show MNC1Yztbeqqih6ytiKqqcYQnLqMbh3GSFS37659dhoE --url localhost`.
   SPL Token / Token-2022 / Associated Token programs are built into the test validator.
   Check from Windows that http://127.0.0.1:8899 answers (WSL2 forwards localhost).
3. **Env for localnet** — create `.env.localnet.local` (gitignored by `.env.*`), or override at runtime:
   `RPC_URL=http://127.0.0.1:8899`, `CLUSTER=localnet`,
   `PROGRAM_ID=MNC1Yztbeqqih6ytiKqqcYQnLqMbh3GSFS37659dhoE`, `MINT=` (empty → script creates tUSDG).
   Work out how config.ts / setup-devnet.ts load env and use the least invasive way to point them at
   localnet (process.env overrides win over file values per config.ts).
4. **Setup** — run scripts/setup-devnet.ts against localnet: airdrops work on a local validator, so it
   should fund roles, create the mint and mint to the brand. If it hard-codes devnet anywhere, report it;
   fix only inside scripts/ if needed.
5. **Explorer links** — make sure tx links for localnet use
   `https://explorer.solana.com/tx/<SIG>?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899`
   (check format.ts already does; if not, report it — don't edit lib/unchased yourself, tell me).
6. **Run scripts/demo.ts** on localnet and confirm every step lands: create + fund escrow, silence-pays
   finalize, challenge, arbiter resolve, duplicate rejected, close + refund.
7. **Run the web app** against localnet; click through Brand → Creator → Arbiter once, plus the
   connectors flow (tracked link → brand signup → auto-claim) if it's merged. Report anything broken.
8. **Document** — add a short "Running the demo locally" section to README: why (devnet faucet closed,
   no SOL available on the day), the exact commands above, and a note that the same binary passes the
   38-check suite. Keep the "Devnet proof" section honest: placeholder + explanation.

## Demo-day note
Every Explorer link only works while the validator is running on this laptop — record the video with it
running, and open a couple of tx pages in Explorer on camera to show they're real transactions.

---

## Status and handoff (written by the localnet session, 5 Dec 2026)

**Done and on `main` (commit 4034ba0).** All eight steps were carried out.

**How to run it**

```bash
# WSL: start the validator (leave running). Do NOT pass --bind-address 0.0.0.0: Agave 4.4.2 panics on it.
solana-test-validator --reset --ledger ~/unchased-localnet/test-ledger \
  --bpf-program MNC1Yztbeqqih6ytiKqqcYQnLqMbh3GSFS37659dhoE tests-svm/fixtures/unchased.so

# Any shell, repo root:
cp env.localnet.example .env.localnet.local     # first time only
npm run localnet:setup
npm run localnet:demo
npm run localnet:dev                            # app on http://localhost:3000
```

`scripts/with-env.ts <env-file> -- <command>` is the mechanism: it layers that file over `.env.local`
through the environment. To point any other dev server at localnet (for example the preview on
3001), start it the same way. `.env.local` (devnet) is never modified.

**Verified on the local validator**

- Agave CLI 4.4.2 installed in WSL (user-level, `~/.local/share/solana`); validator reachable from
  Windows at `http://127.0.0.1:8899`; program loaded and executable.
- `setup`: roles funded, tUSDG mint created, 10,000 minted to the brand.
- `demo`: all 33 transactions behaved as expected (14 confirmed, 19 rejected for the right reason);
  balances reconcile. Links are in `demo-proof.localnet.md` (gitignored).
- Web app, clicked through: deal proposed and signed (one transaction, both signatures, memo),
  tracked link created, signup on `/brand-demo`, postback, claim auto-filed and Pending with
  evidence matching its on-chain hash, second conversion → Waiting (no transaction sent), duplicate
  postback → `duplicate: true`, payout released after the window, next cumulative claim filed,
  brand dispute, arbiter approval. Vault equalled funded minus paid throughout.

**Found along the way**

1. `setup-devnet.ts` wrote to `.env.local` unconditionally and printed devnet Explorer links for
   airdrops and SOL transfers. Fixed in `scripts/` (it now writes to the env file in use and links
   to the right cluster).
2. `demo.ts` titled its output "Devnet proof" whatever the cluster. Fixed: local runs write
   `demo-proof.localnet.md`, titled as not devnet.
3. `format.ts` already builds the localnet Explorer URL correctly; no change needed.
4. **Not verified: opening a transaction in Solana Explorer.** The built-in browser pane blocks
   explorer.solana.com from calling `127.0.0.1` (`ERR_BLOCKED_BY_CLIENT`), so the page says "RPC is
   not responding" there. The validator itself answers Explorer's cross-origin requests correctly
   (checked with curl). Try it in a normal browser before recording; it may ask for permission to
   reach the local network.
5. For the UI session: in `TrackedLinksPanel`, the link box shrinks to "http:/…" in the narrow
   right-hand column because it shares a row with two buttons. Putting the link on its own row
   would fix it. Not changed here (components are out of scope for this task).

**Running right now on this laptop:** the validator (started from the localnet session; it stops if
that session's background task is stopped or WSL shuts down — `--reset` wipes all local deals on the
next start), and the app on port 3000 pointed at localnet.
