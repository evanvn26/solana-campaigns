// Connector data: tracked links, click counts and brand-reported conversions.
//
// This is the one piece of state the app keeps off-chain, because it is the *input* to a
// claim, not a record of money. Everything that happens to money is still on-chain: a claim
// filed from this data carries a hash of it, and the brand can challenge it like any other.
//
// Stored as one JSON file. Every change is a synchronous read-modify-write with an atomic
// rename, so within this single server process no update can interleave with another.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface TrackedLink {
  campaign: string;
  termIndex: number;
  /** Milliseconds since epoch. */
  createdAt: number;
}

/** Outcome of the most recent attempt to file a claim from a link's conversions. */
export interface ClaimAttempt {
  /**
   * filed      — a claim transaction was confirmed; it is now Pending on-chain.
   * waiting    — the term already has an unresolved claim; conversions keep accumulating.
   * nothingNew — every conversion so far is already covered by what has been paid.
   * capReached — the term has paid its cap; further conversions earn nothing.
   * closed     — the campaign is closed or past its deadline.
   * failed     — anything else (see `message`).
   */
  status: "filed" | "waiting" | "nothingNew" | "capReached" | "closed" | "failed";
  message: string;
  /** Milliseconds since epoch. */
  at: number;
  /** Unique conversions counted when this attempt was made. */
  conversions: number;
  period?: number;
  /** Cumulative value claimed (equals `conversions` for a filed claim). */
  claimedValue?: string;
  /** The evidence text published with the claim. */
  evidence?: string;
  signature?: string;
  explorerUrl?: string;
}

export interface ConnectorData {
  links: Record<string, TrackedLink>;
  clicks: Record<string, number>;
  /** code -> eventId -> when the brand reported it. Keys are unique, which is what makes the postback idempotent. */
  conversions: Record<string, Record<string, { at: number }>>;
  /** "campaign:termIndex" -> last period used by an auto-filed claim. */
  periods: Record<string, number>;
  lastClaims: Record<string, ClaimAttempt>;
  /**
   * Shared secret the brand's server sends with each postback. Generated on first use.
   * In production this would be issued per brand; the demo has one brand.
   */
  postbackSecret: string;
}

function emptyData(): ConnectorData {
  return { links: {}, clicks: {}, conversions: {}, periods: {}, lastClaims: {}, postbackSecret: "" };
}

export interface ConnectorStore {
  read(): ConnectorData;
  /** Apply a change and persist it. The callback must be synchronous. */
  update<T>(change: (data: ConnectorData) => T): T;
}

/** File-backed store. `file` is created on first write. */
export function fileStore(file: string): ConnectorStore {
  const read = (): ConnectorData => {
    let data = emptyData();
    if (fs.existsSync(file)) {
      try {
        data = { ...data, ...(JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ConnectorData>) };
      } catch {
        throw new Error(`Connector data file is not valid JSON: ${file}`);
      }
    }
    return data;
  };

  const write = (data: ConnectorData): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Write beside the target, then rename over it: readers see the old file or the new one, never half of one.
    const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
    fs.renameSync(temp, file);
  };

  return {
    read,
    update(change) {
      const data = read();
      if (!data.postbackSecret) data.postbackSecret = randomBytes(24).toString("hex");
      const result = change(data);
      write(data);
      return result;
    },
  };
}

/** In-memory store with the same behaviour, for tests. */
export function memoryStore(): ConnectorStore {
  let data = emptyData();
  return {
    read: () => JSON.parse(JSON.stringify(data)) as ConnectorData,
    update(change) {
      const draft = JSON.parse(JSON.stringify(data)) as ConnectorData;
      if (!draft.postbackSecret) draft.postbackSecret = randomBytes(24).toString("hex");
      const result = change(draft);
      data = draft;
      return result;
    },
  };
}
