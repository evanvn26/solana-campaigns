// Configuration and role keypairs, read from the repo-root .env.local and keys/ directory.
// Node-side only. Secret keys are loaded into memory and never logged or returned.

import fs from "node:fs";
import path from "node:path";

import { Keypair, PublicKey } from "@solana/web3.js";

import { IDL_ADDRESS, PLACEHOLDER_PROGRAM_ID } from "./client";
import type { RoleName } from "./types";

export const ROLES: RoleName[] = ["brand", "creator", "arbiter"];

export interface UnchasedConfig {
  /** Absolute path of the repo root (the directory that holds Anchor.toml). */
  root: string;
  rpcUrl: string;
  cluster: string;
  /** null until the program has been deployed and PROGRAM_ID is set. */
  programId: PublicKey | null;
  mint: PublicKey | null;
  tokenSymbol: string;
  tokenDecimals: number;
  /** Absolute keypair paths per role. */
  keyPaths: Record<RoleName, string>;
  deployerKeyPath: string | null;
  demoSigning: boolean;
  /** Raw merged environment (file values overridden by process.env). */
  env: Record<string, string>;
}

/** Walk up from `start` until the directory containing Anchor.toml is found. */
export function findRepoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, "Anchor.toml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`Could not find the repo root (no Anchor.toml above ${start})`);
    }
    dir = parent;
  }
}

/** Minimal KEY=VALUE parser (comments, blank lines and optional quotes). */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function readEnvFile(root: string): Record<string, string> {
  const file = path.join(root, ".env.local");
  return fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {};
}

const KNOWN_KEYS = [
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

function parsePublicKey(value: string | undefined, label: string): PublicKey | null {
  if (!value) return null;
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`${label} in .env.local is not a valid address: "${value}"`);
  }
}

function expandHome(p: string): string {
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) {
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
    return path.join(home, p.slice(2));
  }
  return p;
}

function resolvePath(root: string, p: string): string {
  const expanded = expandHome(p);
  return path.isAbsolute(expanded) ? expanded : path.join(root, expanded);
}

/** Load config fresh from disk (cheap), so edits to .env.local apply without restarting anything. */
export function loadConfig(): UnchasedConfig {
  const root = findRepoRoot();
  const env = readEnvFile(root);
  for (const key of KNOWN_KEYS) {
    const override = process.env[key];
    if (override !== undefined && override !== "") env[key] = override;
  }

  // PROGRAM_ID wins; otherwise fall back to the IDL address once it is no longer the placeholder.
  const programIdText = env.PROGRAM_ID || (IDL_ADDRESS !== PLACEHOLDER_PROGRAM_ID ? IDL_ADDRESS : "");
  const programId =
    programIdText && programIdText !== PLACEHOLDER_PROGRAM_ID ? parsePublicKey(programIdText, "PROGRAM_ID") : null;

  const rpcUrl = env.RPC_URL || "https://api.devnet.solana.com";
  const cluster = env.CLUSTER || (/127\.0\.0\.1|localhost/.test(rpcUrl) ? "localnet" : "devnet");

  return {
    root,
    rpcUrl,
    cluster,
    programId,
    mint: parsePublicKey(env.MINT, "MINT"),
    tokenSymbol: env.TOKEN_SYMBOL || "tUSDG",
    tokenDecimals: Number(env.TOKEN_DECIMALS || "6"),
    keyPaths: {
      brand: resolvePath(root, env.BRAND_KEYPAIR || "keys/brand-keypair.json"),
      creator: resolvePath(root, env.CREATOR_KEYPAIR || "keys/creator-keypair.json"),
      arbiter: resolvePath(root, env.ARBITER_KEYPAIR || "keys/arbiter-keypair.json"),
    },
    deployerKeyPath: env.DEPLOYER_KEYPAIR ? resolvePath(root, env.DEPLOYER_KEYPAIR) : null,
    demoSigning: (env.DEMO_SIGNING || "").toLowerCase() === "true",
    env,
  };
}

/** Load a keypair file (Solana CLI format: a JSON array of 64 bytes). The secret never leaves this process. */
export function loadKeypair(file: string): Keypair {
  if (!fs.existsSync(file)) {
    throw new Error(`Keypair file not found: ${file} — run \`npm run setup:devnet\` first`);
  }
  let bytes: unknown;
  try {
    bytes = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Keypair file is not valid JSON: ${file}`);
  }
  if (!Array.isArray(bytes) || bytes.length !== 64) {
    throw new Error(`Keypair file has an unexpected format: ${file}`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
}

export function loadRoleKeypair(config: UnchasedConfig, role: RoleName): Keypair {
  return loadKeypair(config.keyPaths[role]);
}

/** Public key for a role, or null when its keypair file does not exist yet. */
export function rolePublicKey(config: UnchasedConfig, role: RoleName): PublicKey | null {
  try {
    return loadRoleKeypair(config, role).publicKey;
  } catch {
    return null;
  }
}

export function requireProgramId(config: UnchasedConfig): PublicKey {
  if (!config.programId) {
    throw new Error("PROGRAM_ID is not set in .env.local — deploy the program first (see BUILD.md)");
  }
  return config.programId;
}

export function requireMint(config: UnchasedConfig): PublicKey {
  if (!config.mint) {
    throw new Error("MINT is not set in .env.local — run `npm run setup:devnet` first");
  }
  return config.mint;
}
