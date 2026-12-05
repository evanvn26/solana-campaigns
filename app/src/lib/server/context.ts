// Per-request server context: config from disk, a shared RPC connection, the program client.

import { Connection } from "@solana/web3.js";

import { getProgram, type UnchasedProgram } from "@/lib/unchased/client";
import { loadConfig, type UnchasedConfig } from "@/lib/unchased/config";

const connections = new Map<string, Connection>();

function getConnection(rpcUrl: string): Connection {
  let connection = connections.get(rpcUrl);
  if (!connection) {
    connection = new Connection(rpcUrl, "confirmed");
    connections.set(rpcUrl, connection);
  }
  return connection;
}

export interface ServerContext {
  config: UnchasedConfig;
  connection: Connection;
  /** null until PROGRAM_ID is configured. */
  program: UnchasedProgram | null;
}

export function getContext(): ServerContext {
  const config = loadConfig();
  const connection = getConnection(config.rpcUrl);
  const program = config.programId ? getProgram(connection, config.programId) : null;
  return { config, connection, program };
}

/** Uniform JSON error body for route handlers. */
export function errorResponse(cause: unknown, status = 500): Response {
  const message = cause instanceof Error ? cause.message : String(cause);
  return Response.json({ error: message }, { status });
}
