// One place that signs, simulates, sends and confirms transactions.
// Node-side only.

import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";

import { describeFailure, isInstructionError } from "./errors";
import { explorerTx } from "./format";
import type { TxResult } from "./types";

export interface SendOptions {
  /** Cluster name used to build Explorer links. */
  cluster?: string;
  /**
   * When the program would reject the transaction, send it anyway so the failure is
   * recorded on-chain with its own signature and Explorer link. (Costs the normal fee.)
   * When false, a rejected transaction is reported from simulation and never sent.
   */
  recordFailures?: boolean;
  /** Compute unit limit for the transaction. */
  computeUnits?: number;
}

/**
 * Sign, simulate, send and confirm a transaction.
 *
 * - `payer` pays the fee; `extraSigners` are any additional required signers.
 * - Never throws for program rejections: returns `{ ok: false, error }` with a readable message.
 * - A program rejection is known from simulation before anything is sent, so the returned
 *   error is exact even when the failed transaction is then recorded on-chain.
 */
export async function sendInstructions(
  connection: Connection,
  instructions: TransactionInstruction[],
  payer: Keypair,
  extraSigners: Keypair[] = [],
  options: SendOptions = {},
): Promise<TxResult> {
  const cluster = options.cluster ?? "devnet";
  const recordFailures = options.recordFailures ?? false;

  try {
    const latest = await connection.getLatestBlockhash("confirmed");
    const message = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: latest.blockhash,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: options.computeUnits ?? 300_000 }),
        ...instructions,
      ],
    }).compileToV0Message();

    const tx = new VersionedTransaction(message);
    const signers = [payer, ...extraSigners.filter((s) => !s.publicKey.equals(payer.publicKey))];
    tx.sign(signers);

    // 1. Simulate first: this is where we learn exactly why a transaction would fail.
    const simulation = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" });
    const simError = simulation.value.err;

    if (simError) {
      const error = describeFailure(simulation.value.logs, simError);
      // Only failures raised by a program can land on-chain; anything else (no SOL,
      // missing program, expired blockhash) would simply be dropped by the cluster.
      if (!recordFailures || !isInstructionError(simError)) {
        return { ok: false, error };
      }
      const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
      const landed = await connection.confirmTransaction({ signature, ...latest }, "confirmed").catch(() => null);
      if (landed && !landed.value.err) {
        // Rare: the rejection was time-dependent (e.g. a window that closed between the
        // simulation and the block). The chain is the source of truth, so report success.
        return { ok: true, signature, explorerUrl: explorerTx(signature, cluster) };
      }
      if (!landed) {
        // Never confirmed (dropped or expired): the simulated reason stands, but there is no on-chain record.
        return { ok: false, error };
      }
      return { ok: false, error, signature, explorerUrl: explorerTx(signature, cluster) };
    }

    // 2. Send and confirm.
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    const confirmation = await connection.confirmTransaction({ signature, ...latest }, "confirmed");

    if (confirmation.value.err) {
      // Passed simulation but failed on-chain (state changed in between). Read the real reason.
      const landed = await connection
        .getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })
        .catch(() => null);
      return {
        ok: false,
        signature,
        explorerUrl: explorerTx(signature, cluster),
        error: describeFailure(landed?.meta?.logMessages, confirmation.value.err),
      };
    }

    return { ok: true, signature, explorerUrl: explorerTx(signature, cluster) };
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause);
    if (/block height exceeded|expired/i.test(text)) {
      return {
        ok: false,
        error: {
          message:
            "The transaction expired before the cluster confirmed it. It is safe to retry: a claim can only ever be created and paid once.",
        },
      };
    }
    return { ok: false, error: { message: `Could not send the transaction: ${text}` } };
  }
}
