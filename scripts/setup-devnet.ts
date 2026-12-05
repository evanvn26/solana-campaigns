/**
 * One-time devnet setup. Safe to re-run: it only creates what is missing.
 *
 *   npm run setup:devnet
 *
 * 1. Creates brand / creator / arbiter keypairs in keys/ (gitignored) if missing.
 * 2. Funds them with SOL — from a deployer wallet if one is available, otherwise by
 *    devnet airdrop with retry and backoff.
 * 3. Creates a 6-decimal test mint ("tUSDG") unless MINT is already set.
 * 4. Tops the brand up to 10,000 tokens (when we control the mint).
 * 5. Writes .env.local (gitignored).
 *
 * Only public addresses are ever printed. Secret keys stay in keys/.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  TOKEN_PROGRAM_ID,
  createMint,
  getAssociatedTokenAddressSync,
  getMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

import { getTokenBalance } from "../app/src/lib/unchased/client";
import { ROLES, loadConfig, loadKeypair, parseEnv } from "../app/src/lib/unchased/config";
import { explorerAddress, explorerTx, formatUnits } from "../app/src/lib/unchased/format";
import type { RoleName } from "../app/src/lib/unchased/types";

const TOKEN_DECIMALS = 6;

/** SOL each role should hold: the brand pays rent for campaigns and vaults, so it gets more. */
const SOL_TARGET: Record<RoleName, number> = { brand: 0.5, creator: 0.2, arbiter: 0.2 };
/** SOL each role gets on a local validator, where it is free. */
const LOCALNET_SOL = 10;
/** Top up only when a wallet falls below this fraction of its target. */
const SOL_MIN_FRACTION = 0.5;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Cluster name for Explorer links; set from the config in main(). */
let cluster = "devnet";

function loadOrCreateKeypair(file: string, label: string): Keypair {
  if (fs.existsSync(file)) {
    const existing = loadKeypair(file);
    console.log(`  ${label.padEnd(8)} ${existing.publicKey.toBase58()}  (existing)`);
    return existing;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const created = Keypair.generate();
  fs.writeFileSync(file, JSON.stringify(Array.from(created.secretKey)), { mode: 0o600 });
  console.log(`  ${label.padEnd(8)} ${created.publicKey.toBase58()}  (created)`);
  return created;
}

function findDeployer(configured: string | null): Keypair | null {
  const candidates = [configured, path.join(os.homedir(), ".config", "solana", "id.json")].filter(
    (p): p is string => !!p,
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        return loadKeypair(candidate);
      } catch (cause) {
        console.warn(`  Skipping deployer wallet at ${candidate}: ${(cause as Error).message}`);
      }
    }
  }
  return null;
}

type AirdropOutcome = "ok" | "closed" | "failed";

/**
 * Devnet airdrop with retry and backoff.
 * "closed" means the cluster's RPC faucet is switched off (HTTP 410) — retrying cannot help.
 */
async function airdropWithRetry(connection: Connection, to: PublicKey, sol: number): Promise<AirdropOutcome> {
  const attempts = 5;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const signature = await connection.requestAirdrop(to, Math.round(sol * LAMPORTS_PER_SOL));
      const latest = await connection.getLatestBlockhash("confirmed");
      await connection.confirmTransaction({ signature, ...latest }, "confirmed");
      console.log(`  Airdropped ${sol} SOL -> ${explorerTx(signature, cluster)}`);
      return "ok";
    } catch (cause) {
      const message = (cause as Error).message ?? String(cause);
      if (/\b410\b|faucet is closed/i.test(message)) {
        console.warn("  This cluster's RPC faucet is closed: airdrops by script are not available.");
        return "closed";
      }
      const rateLimited = /429|rate limit|too many requests|airdrop limit|faucet has run dry/i.test(message);
      if (attempt === attempts) {
        console.warn(`  Airdrop failed after ${attempts} attempts: ${message.split("\n")[0].slice(0, 200)}`);
        return "failed";
      }
      const waitSeconds = 2 ** attempt * (rateLimited ? 3 : 1);
      console.warn(
        `  Airdrop attempt ${attempt}/${attempts} ${rateLimited ? "was rate-limited" : "failed"}; retrying in ${waitSeconds}s…`,
      );
      await sleep(waitSeconds * 1000);
    }
  }
  return "failed";
}

function printFundingHelp(brand: PublicKey, outcome: AirdropOutcome): void {
  const reason =
    outcome === "closed"
      ? "Devnet no longer hands out SOL over RPC (the faucet is closed), so the role wallets could not be funded automatically."
      : "The devnet faucet is rate-limiting this machine, so the role wallets could not be funded.";
  console.error(`
${reason}
Do ONE of the following, then run \`npm run setup:devnet\` again (it picks up where it stopped):

  a) Send at least 1 devnet SOL to the brand wallet using the web faucet (or ask a mentor):
       https://faucet.solana.com   ->  ${brand.toBase58()}
     Setup will share it out to the creator and arbiter.

  b) Point setup at a devnet wallet that already has SOL (it will be used as the funder):
       add  DEPLOYER_KEYPAIR=/path/to/funded-keypair.json  to .env.local
     (~/.config/solana/id.json is used automatically when it exists)
`);
}

async function fundWithSol(
  connection: Connection,
  roles: Record<RoleName, Keypair>,
  deployer: Keypair | null,
): Promise<void> {
  const balances = {} as Record<RoleName, number>;
  for (const role of ROLES) {
    balances[role] = (await connection.getBalance(roles[role].publicKey, "confirmed")) / LAMPORTS_PER_SOL;
  }
  const shortfall = (role: RoleName) =>
    balances[role] < SOL_TARGET[role] * SOL_MIN_FRACTION ? SOL_TARGET[role] - balances[role] : 0;
  const needed = ROLES.reduce((sum, role) => sum + shortfall(role), 0);

  if (cluster === "localnet") {
    // A local validator hands out SOL freely: give each role plenty, directly.
    for (const role of ROLES) {
      if (balances[role] >= LOCALNET_SOL / 2) continue;
      const outcome = await airdropWithRetry(connection, roles[role].publicKey, LOCALNET_SOL);
      if (outcome !== "ok") {
        throw new Error(`Could not airdrop on the local validator at ${connection.rpcEndpoint}. Is it running?`);
      }
    }
    return;
  }

  if (needed === 0) {
    console.log("  All role wallets already have enough SOL.");
    return;
  }

  // Pick the funder: the deployer wallet if it can cover everything, otherwise the brand
  // wallet after an airdrop (one airdrop request instead of three keeps us under the rate limit).
  let funder: Keypair | null = null;
  if (deployer) {
    const deployerSol = (await connection.getBalance(deployer.publicKey, "confirmed")) / LAMPORTS_PER_SOL;
    if (deployerSol >= needed + 0.01) {
      funder = deployer;
      console.log(`  Funding from deployer wallet ${deployer.publicKey.toBase58()} (${deployerSol.toFixed(3)} SOL)`);
    } else {
      console.warn(
        `  Deployer wallet ${deployer.publicKey.toBase58()} has only ${deployerSol.toFixed(3)} SOL (need ${needed.toFixed(3)}); trying an airdrop instead.`,
      );
    }
  }

  if (!funder) {
    const totalTarget = ROLES.reduce((sum, role) => sum + SOL_TARGET[role], 0);
    const brandNeeds = totalTarget + 0.05 - balances.brand;
    if (brandNeeds > 0) {
      console.log(`  Requesting an airdrop for the brand wallet (${roles.brand.publicKey.toBase58()})…`);
      const outcome = await airdropWithRetry(connection, roles.brand.publicKey, Math.min(2, Math.ceil(brandNeeds)));
      if (outcome !== "ok") {
        printFundingHelp(roles.brand.publicKey, outcome);
        process.exit(1);
      }
      balances.brand = (await connection.getBalance(roles.brand.publicKey, "confirmed")) / LAMPORTS_PER_SOL;
    }
    funder = roles.brand;
  }

  const tx = new Transaction();
  for (const role of ROLES) {
    if (roles[role].publicKey.equals(funder.publicKey)) continue;
    const amount = shortfall(role);
    if (amount > 0) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: funder.publicKey,
          toPubkey: roles[role].publicKey,
          lamports: Math.round(amount * LAMPORTS_PER_SOL),
        }),
      );
      console.log(`  ${role.padEnd(8)} +${amount.toFixed(3)} SOL`);
    }
  }
  if (tx.instructions.length > 0) {
    const signature = await sendAndConfirmTransaction(connection, tx, [funder], { commitment: "confirmed" });
    console.log(`  SOL transfers -> ${explorerTx(signature, cluster)}`);
  }
}

/**
 * The env file setup reads its starting point from and writes its results to:
 * .env.local by default, or the file named by UNCHASED_ENV_FILE (set by scripts/with-env.ts)
 * when working against another cluster. Devnet settings are never overwritten by a localnet run.
 */
function targetEnvFile(root: string): string {
  const override = process.env.UNCHASED_ENV_FILE;
  if (!override) return path.join(root, ".env.local");
  return path.isAbsolute(override) ? override : path.join(root, override);
}

function writeEnvLocal(root: string, existing: Record<string, string>, updates: Record<string, string>): void {
  const merged = { ...existing, ...updates };
  const ordered = [
    "RPC_URL",
    "CLUSTER",
    "PROGRAM_ID",
    "MINT",
    "TOKEN_SYMBOL",
    "TOKEN_DECIMALS",
    "BRAND_KEYPAIR",
    "CREATOR_KEYPAIR",
    "ARBITER_KEYPAIR",
    "DEPLOYER_KEYPAIR",
    "DEMO_SIGNING",
    "DEMO_WINDOW_SECS",
    "DEMO_DEADLINE_SECS",
  ];
  const lines = [
    "# Written by scripts/setup-devnet.ts. Gitignored. Contains addresses and paths only — no secrets.",
    ...(process.env.UNCHASED_ENV_FILE ? ["# Use it with: npx tsx scripts/with-env.ts <this file> -- <command>"] : []),
    ...ordered.map((key) => `${key}=${merged[key] ?? ""}`),
    ...Object.keys(merged)
      .filter((key) => !ordered.includes(key))
      .map((key) => `${key}=${merged[key]}`),
  ];
  fs.writeFileSync(targetEnvFile(root), `${lines.join("\n")}\n`);
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.cluster === "mainnet-beta" || /mainnet/.test(config.rpcUrl)) {
    throw new Error("Refusing to run setup against mainnet. This project is devnet-only.");
  }
  cluster = config.cluster;
  const connection = new Connection(config.rpcUrl, "confirmed");
  const envFile = targetEnvFile(config.root);
  const envFileLabel = path.relative(config.root, envFile) || envFile;
  console.log(`Cluster: ${config.cluster} (${config.rpcUrl})`);
  console.log(`Env file: ${envFileLabel}\n`);

  // A mint belongs to one cluster. When working from a separate env file, take MINT from that
  // file only, so a devnet mint recorded in .env.local is never used on another cluster.
  const targetEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, "utf8")) : {};
  const startingMint = process.env.UNCHASED_ENV_FILE
    ? targetEnv.MINT
      ? new PublicKey(targetEnv.MINT)
      : null
    : config.mint;

  console.log("1. Role keypairs (keys/ is gitignored):");
  const roles = {} as Record<RoleName, Keypair>;
  for (const role of ROLES) {
    roles[role] = loadOrCreateKeypair(config.keyPaths[role], role);
  }

  // Write the env file early so a later failure (e.g. airdrop limits) does not lose progress.
  const baseEnv: Record<string, string> = {
    RPC_URL: config.rpcUrl,
    CLUSTER: config.cluster,
    PROGRAM_ID: config.env.PROGRAM_ID ?? "",
    MINT: startingMint?.toBase58() ?? "",
    TOKEN_SYMBOL: config.env.TOKEN_SYMBOL || "tUSDG",
    TOKEN_DECIMALS: config.env.TOKEN_DECIMALS || String(TOKEN_DECIMALS),
    BRAND_KEYPAIR: config.env.BRAND_KEYPAIR || "keys/brand-keypair.json",
    CREATOR_KEYPAIR: config.env.CREATOR_KEYPAIR || "keys/creator-keypair.json",
    ARBITER_KEYPAIR: config.env.ARBITER_KEYPAIR || "keys/arbiter-keypair.json",
    DEPLOYER_KEYPAIR: config.env.DEPLOYER_KEYPAIR ?? "",
    DEMO_SIGNING: config.env.DEMO_SIGNING || "true",
    DEMO_WINDOW_SECS: config.env.DEMO_WINDOW_SECS || "10",
    DEMO_DEADLINE_SECS: config.env.DEMO_DEADLINE_SECS || "180",
  };
  writeEnvLocal(config.root, config.env, baseEnv);

  console.log("\n2. SOL for fees and rent:");
  await fundWithSol(connection, roles, findDeployer(config.deployerKeyPath));

  console.log("\n3. Token mint:");
  let mint = startingMint;
  let decimals = TOKEN_DECIMALS;
  let tokenProgram = TOKEN_PROGRAM_ID;
  let mintAuthority: PublicKey | null = null;

  if (mint) {
    const info = await connection.getAccountInfo(mint, "confirmed");
    if (!info) throw new Error(`MINT ${mint.toBase58()} does not exist on ${config.cluster}`);
    tokenProgram = info.owner;
    const mintInfo = await getMint(connection, mint, "confirmed", tokenProgram);
    decimals = mintInfo.decimals;
    mintAuthority = mintInfo.mintAuthority;
    console.log(`  Using existing mint ${mint.toBase58()} (${decimals} decimals)`);
  } else {
    // The brand is the mint authority of the test token so re-runs can top it up.
    mint = await createMint(connection, roles.brand, roles.brand.publicKey, null, TOKEN_DECIMALS, undefined, {
      commitment: "confirmed",
    });
    mintAuthority = roles.brand.publicKey;
    console.log(`  Created test mint tUSDG ${mint.toBase58()} (${TOKEN_DECIMALS} decimals)`);
    console.log(`  ${explorerAddress(mint.toBase58(), config.cluster)}`);
  }
  writeEnvLocal(config.root, config.env, { ...baseEnv, MINT: mint.toBase58(), TOKEN_DECIMALS: String(decimals) });

  console.log("\n4. Brand token balance:");
  const target = 10_000n * 10n ** BigInt(decimals);
  const brandToken = getAssociatedTokenAddressSync(mint, roles.brand.publicKey, false, tokenProgram);
  const current = await getTokenBalance(connection, brandToken);
  if (current >= target) {
    console.log(`  Brand already holds ${formatUnits(current, decimals)} ${baseEnv.TOKEN_SYMBOL}.`);
  } else if (mintAuthority && mintAuthority.equals(roles.brand.publicKey)) {
    const ata = await getOrCreateAssociatedTokenAccount(
      connection,
      roles.brand,
      mint,
      roles.brand.publicKey,
      false,
      "confirmed",
      { commitment: "confirmed" },
      tokenProgram,
    );
    const signature = await mintTo(
      connection,
      roles.brand,
      mint,
      ata.address,
      roles.brand,
      target - current,
      [],
      { commitment: "confirmed" },
      tokenProgram,
    );
    console.log(`  Minted ${formatUnits(target - current, decimals)} ${baseEnv.TOKEN_SYMBOL} to the brand -> ${explorerTx(signature, config.cluster)}`);
  } else {
    console.warn(
      `  Brand holds ${formatUnits(current, decimals)} ${baseEnv.TOKEN_SYMBOL} and we do not control this mint.\n` +
        `  Send test tokens to the brand wallet: ${roles.brand.publicKey.toBase58()}`,
    );
  }

  console.log(`\n5. Wrote ${envFileLabel}`);
  console.log("\nDone. Addresses:");
  for (const role of ROLES) {
    console.log(`  ${role.padEnd(8)} ${explorerAddress(roles[role].publicKey.toBase58(), config.cluster)}`);
  }
  console.log(`  mint     ${explorerAddress(mint.toBase58(), config.cluster)}`);
  if (!baseEnv.PROGRAM_ID) {
    console.log(`\nNext: deploy the program (see BUILD.md) and set PROGRAM_ID in ${envFileLabel}.`);
  } else {
    console.log("\nNext: `npm run demo` for the CLI walkthrough, or `npm run dev` for the web app.");
  }
}

main().catch((cause) => {
  console.error(`\nSetup failed: ${(cause as Error).message ?? cause}`);
  process.exit(1);
});
