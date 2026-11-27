/** The bot's own small state, one JSON file in its volume: the device cookie, the Telegram
 * update offset and each user's last batch (what Undo reverts). Writes replace the file
 * atomically, so a crash never leaves it half written. */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Batch } from "./executor.ts";

export interface StateData {
  cookie: string | null;
  offset: number;
  batches: Record<string, Batch>;
  /** Household date of the last morning summary sent. */
  morningSent: string | null;
}

export interface StateStore {
  get(): StateData;
  update(change: (data: StateData) => void): void;
}

function empty(): StateData {
  return { cookie: null, offset: 0, batches: {}, morningSent: null };
}

export function fileState(dir: string): StateStore {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "state.json");
  let data: StateData;
  try {
    data = { ...empty(), ...(JSON.parse(readFileSync(path, "utf8")) as Partial<StateData>) };
  } catch {
    data = empty();
  }
  return {
    get: () => data,
    update(change) {
      change(data);
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

export function memoryState(initial: Partial<StateData> = {}): StateStore {
  const data: StateData = { ...empty(), ...initial };
  return {
    get: () => data,
    update: (change) => change(data),
  };
}
