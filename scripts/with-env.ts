/**
 * Run a command with the settings from another env file layered over .env.local.
 *
 *   tsx scripts/with-env.ts <env-file> -- <command> [args...]
 *   tsx scripts/with-env.ts .env.localnet.local -- npm run dev
 *
 * This is how the scripts and the app are pointed at a different cluster (for example a
 * local validator) without touching .env.local or any default. Values from the file are
 * placed in the environment, where they take priority over .env.local. The file's path is
 * also exported as UNCHASED_ENV_FILE so that setup writes its results back to that file.
 *
 * Works the same from PowerShell, cmd and bash, which is why it exists.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { parseEnv } from "../app/src/lib/unchased/config";

const repoRoot = path.resolve(__dirname, "..");
const separator = process.argv.indexOf("--");
const envFileArg = process.argv[2];
const command = separator >= 0 ? process.argv.slice(separator + 1) : [];

if (!envFileArg || envFileArg === "--" || command.length === 0) {
  console.error("Usage: tsx scripts/with-env.ts <env-file> -- <command> [args...]");
  process.exit(2);
}

const envFile = path.isAbsolute(envFileArg) ? envFileArg : path.join(repoRoot, envFileArg);
if (!fs.existsSync(envFile)) {
  console.error(`Env file not found: ${envFile}`);
  process.exit(2);
}

const overrides = parseEnv(fs.readFileSync(envFile, "utf8"));
const env: NodeJS.ProcessEnv = { ...process.env, UNCHASED_ENV_FILE: envFile };
for (const [key, value] of Object.entries(overrides)) {
  // An empty value means "not set yet" (for example MINT before setup has created one).
  if (value !== "") env[key] = value;
}

// Always run from the repo root, whatever directory this was started in.
// One command line for the shell (needed for `npm` on Windows); arguments with spaces are quoted.
const commandLine = command.map((part) => (/\s/.test(part) ? `"${part.replace(/"/g, '\\"')}"` : part)).join(" ");
const child = spawn(commandLine, { cwd: repoRoot, env, stdio: "inherit", shell: true });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on("error", (cause) => {
  console.error(`Could not start "${command.join(" ")}": ${cause.message}`);
  process.exit(1);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
