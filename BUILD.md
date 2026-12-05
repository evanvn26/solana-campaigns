# Build and deploy

Two ways to get the program onto devnet:

- **Path A — WSL (Ubuntu):** full toolchain, runs the Anchor tests. Use this if you have ~30 minutes for installs.
- **Path B — Solana Playground:** builds and deploys in the browser, no Rust install. Fastest route to a deployed program.

Either way, the scripts and web app only need **Node 20+** and run on Windows, macOS, Linux or WSL.

> **What has been verified so far** (see the README's "Stubbed or unverified" section for detail):
> the TypeScript side typechecks, the web app builds and renders, `npm run selfcheck` passes, the
> Rust program **builds in Solana Playground**, and that compiled binary **passes all 38 checks of
> `npm run test:svm`**. It has **not** been deployed, built with a local Anchor 0.31.1 toolchain, or
> run through `anchor test` — nothing has executed on devnet yet.

---

## 0. Node setup (everyone)

```bash
npm install        # from the repo root; installs the app workspace too
npm run selfcheck  # offline: IDL and client agree (no network, no keys)
```

`bigint: Failed to load bindings, pure JS will be used` is a harmless warning.

---

## Test the program without a toolchain or SOL

`npm run test:svm` runs the compiled program (`tests-svm/fixtures/unchased.so`, or your own
`target/deploy/unchased.so` if you have built one) inside an in-process Solana runtime. It needs
only Node, on **Linux, macOS or WSL** — the runtime has no Windows build.

```bash
npm install --ignore-scripts
npm run test:svm      # 38 checks, a few seconds, no network
```

Use `--ignore-scripts` on Linux: it stops npm compiling an optional native add-on
(`bigint-buffer`) that is not needed. That is how the suite was run and verified.

The committed binary goes stale when `lib.rs` changes — see `tests-svm/fixtures/README.md`.

---

## Path A — WSL (Ubuntu)

Clone the repo **inside the WSL filesystem** (for example `~/solana-payouts`), not under `/mnt/c/…` —
builds on the Windows drive are several times slower.

### A1. Install the toolchain (once)

```bash
# System packages
sudo apt-get update
sudo apt-get install -y build-essential pkg-config libudev-dev llvm libclang-dev protobuf-compiler libssl-dev curl git

# Rust
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
. "$HOME/.cargo/env"

# Solana CLI (Agave)
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"   # also add this line to ~/.bashrc

# Anchor 0.31.1 via avm
cargo install --git https://github.com/coral-xyz/anchor avm --force
avm install 0.31.1
avm use 0.31.1

# Node (skip if you already have Node 20+)
curl -fsSL https://fnm.vercel.app/install | bash
source ~/.bashrc
fnm install --lts
```

Check:

```bash
rustc --version && solana --version && anchor --version && node --version
```

`anchor --version` must print `anchor-cli 0.31.1` (the version pinned in `Anchor.toml`).
If `anchor build` complains about the Solana version, pin the CLI to the 2.1 line that Anchor 0.31
targets: `agave-install init 2.1.21`.

### A2. Build, set the program ID, test

```bash
npm install
anchor build          # first build generates target/deploy/unchased-keypair.json
anchor keys sync      # writes your program ID into lib.rs and Anchor.toml
anchor build          # rebuild with the real ID
anchor test           # local validator; runs tests/unchased.ts
```

`target/` is gitignored, so `target/deploy/unchased-keypair.json` (the program's upgrade identity)
never reaches the repo. Whoever deploys owns that file — keep it if you want to upgrade the same
program ID later.

### A3. Deploy to devnet

```bash
solana config set --url devnet
solana-keygen new --no-bip39-passphrase   # only if ~/.config/solana/id.json does not exist yet
solana address                            # fund this address — see "Getting devnet SOL" below
solana balance                            # deploying needs roughly 3 SOL of rent

anchor deploy --provider.cluster devnet
anchor keys list                          # prints the program ID
```

To ship a new version to the same ID later: `anchor build && anchor upgrade target/deploy/unchased.so --program-id <PROGRAM_ID> --provider.cluster devnet`.

### A4. Wire up the app

```bash
npm run idl:sync      # copy the generated IDL over the hand-written bootstrap IDL
npm run selfcheck     # confirm the generated IDL still matches the client
```

Then continue at **"After deploying"** below.

---

## Path B — Solana Playground

1. Open <https://beta.solpg.io> and create a new project: **Anchor (Rust)**, name `unchased`.
2. Replace the whole of `src/lib.rs` with the contents of [`programs/unchased/src/lib.rs`](programs/unchased/src/lib.rs).
   The program is a single file for exactly this reason.
3. Click **Build** (🔨 in the sidebar, or type `build` in the terminal). Playground rewrites
   `declare_id!` with its own program ID.
4. Connect the Playground wallet (bottom-left "Not connected" → follow the prompt; **save the keypair
   it offers somewhere outside this repo**). Fund that wallet's address with devnet SOL — see
   "Getting devnet SOL" below. Deploying needs roughly 3 SOL.
5. Click **Deploy**. Copy the **Program ID** shown in the Build & Deploy panel.
6. **Do not export Playground's IDL into this repo.** Playground runs an older Anchor and emits the
   pre-0.30 IDL format, which the 0.31 TypeScript client used here cannot load. The IDL committed at
   `app/src/lib/unchased/idl/unchased.json` is already in the right format and has been checked
   field-by-field against the one Playground generates. You only need the program ID: the client
   takes the address from `PROGRAM_ID` in `.env.local`.

Notes for Playground:

- **Verified:** `lib.rs` builds there as-is ("Build successful"), using `anchor-lang` with
  `init-if-needed` and `anchor-spl`, both available by default.
- If you change the program's instructions, accounts or errors, update the committed IDL by hand to
  match (or build with Anchor 0.31.1 via Path A and run `npm run idl:sync`), then `npm run selfcheck`.
- You cannot run `tests/unchased.ts` there; use `npm run demo` against devnet instead.

---

## After deploying (both paths)

```bash
# 1. Role wallets, SOL and the tUSDG test mint. Writes .env.local. Safe to re-run.
npm run setup:devnet

# 2. Put the program ID in .env.local
#    PROGRAM_ID=<the ID from `anchor keys list` or Playground>

# 3. CLI walkthrough: happy path + every failure case, each with an Explorer link.
#    Takes about 3 minutes. Writes the links to demo-proof.md.
npm run demo

# 4. Web app
npm run dev           # http://localhost:3000
```

`setup:devnet` funds the three role wallets with SOL in this order: `DEPLOYER_KEYPAIR` from
`.env.local` → `~/.config/solana/id.json` → a devnet airdrop with retry. When no funded wallet is
available and the airdrop is refused, it prints the brand address to fund by hand and exits;
re-run it afterwards and it carries on from where it stopped.

### Getting devnet SOL

**Devnet's RPC airdrop is closed** (checked 5 Dec 2026: `requestAirdrop` and `solana airdrop`
answer `410 — The RPC faucet is closed on this cluster`). Scripts cannot fund themselves, so:

- Use the web faucet at <https://faucet.solana.com> (sign in with GitHub for a higher limit), or
- ask a hackathon mentor to send devnet SOL.

You need about **3 SOL on the deploying wallet** (program rent) and about **1 SOL on the brand
wallet** (setup shares it with the creator and arbiter). The simplest route is to fund one wallet
with ~4 SOL, deploy from it, and set `DEPLOYER_KEYPAIR` to it so setup funds the roles from there.

To use real devnet USDG (or any other mint) instead of the test token, set `MINT=<address>` in
`.env.local` before running setup and send the brand wallet some of it. Token-2022 mints are
supported; mints that charge a transfer fee are rejected by design.

### Keys

- `keys/brand-keypair.json`, `keys/creator-keypair.json`, `keys/arbiter-keypair.json` — created by setup, gitignored (`keys/*` and `*-keypair.json`).
- `.env.local` — gitignored; holds addresses and file paths only.
- Never paste a keypair file's contents anywhere, and keep `keys/` and terminals showing key files out of the screen recording. The scripts and app print public addresses only.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| App shows "Setup is not finished" | Follow the listed items: run `npm run setup:devnet`, set `PROGRAM_ID`, deploy. |
| App is unstyled after changing config | Stop the dev server, delete `app/.next`, start again. |
| `RPC faucet is closed` / `Airdrop … rate-limited` | See "Getting devnet SOL": use <https://faucet.solana.com>, or set `DEPLOYER_KEYPAIR` to a funded wallet. |
| `429 Too Many Requests` from the RPC | The public devnet RPC is rate-limited. Set `RPC_URL` in `.env.local` to a devnet endpoint from a provider (Helius, QuickNode, Triton…). |
| Demo stops with "should have been rejected but SUCCEEDED" on a window step | The RPC was slow and a window closed mid-step. Raise `DEMO_WINDOW_SECS` (and `DEMO_DEADLINE_SECS`) in `.env.local`. |
| Demo stops with `DeadlinePassed` | Raise `DEMO_DEADLINE_SECS`. |
| `Error: Access violation in stack frame` on-chain | An accounts struct outgrew the stack; make sure large accounts stay wrapped in `Box<…>`. |
| Program errors `AccountDidNotDeserialize` after changing account layouts | Old campaigns were created with the old layout. Deploy under a new program ID or create new campaigns only. |
| `anchor test` fails to start the validator | Another validator is running: `pkill solana-test-validator`. |
