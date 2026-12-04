import type { EnvSnapshot } from "./env/source";

const MIB = 1024 * 1024;
export const RELAY_PAYLOAD_DEFAULTS = Object.freeze({
  memoryThresholdBytes: 256 * 1024,
  memoryBudgetBytes: 8 * MIB,
  diskBudgetBytes: 512 * MIB,
  minFreeDiskBytes: 2048 * MIB,
  maxFiles: 256,
});
export const RELAY_PAYLOAD_IO = Object.freeze({
  chunkBytes: 64 * 1024,
  metadataBytes: 64 * 1024,
  maxMultipartParts: 1024,
  cleanupIntervalMs: 60000,
});
export interface RelayPayloadBudgets {
  memoryThresholdBytes: number;
  memoryBudgetBytes: number;
  diskBudgetBytes: number;
  minFreeDiskBytes: number;
  maxFiles: number;
}

export function buildRelayPayloadDeployment(source: EnvSnapshot) {
  const mode = source.RELAY_PAYLOAD_STORAGE_MODE ?? "memory";
  if (mode !== "memory" && mode !== "hybrid") throw new Error("RELAY_PAYLOAD_STORAGE_MODE must be memory or hybrid");
  const directory = String(source.RELAY_PAYLOAD_STORAGE_DIRECTORY ?? "").trim();
  if (mode === "hybrid" && !directory) throw new Error("Hybrid relay storage requires RELAY_PAYLOAD_STORAGE_DIRECTORY");
  return { mode, directory } as { mode: "memory" | "hybrid"; directory: string };
}
