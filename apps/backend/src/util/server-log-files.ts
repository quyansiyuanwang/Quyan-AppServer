import { constants, promises as fs } from "fs";
import path from "node:path";
import { IAM_SERVER_LOG_FILE_NAME_PATTERN } from "@quyan/shared";

export const SERVER_LOG_RETENTION_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

type RuntimeLogDirectory = { cwd?: string; logging?: { directory?: string } };

export function serverLogDirectory(runtime: RuntimeLogDirectory): string {
  return runtime.logging?.directory ?? path.join(runtime.cwd || process.cwd(), "logs");
}

export function parseServerLogName(name: string) {
  const match = IAM_SERVER_LOG_FILE_NAME_PATTERN.exec(name);
  if (!match) return null;
  const endOfDay = new Date(`${match[2]}T23:59:59.999Z`);
  if (Number.isNaN(endOfDay.getTime()) || !endOfDay.toISOString().startsWith(`${match[2]}T`)) return null;
  return {
    type: match[1] as "combined" | "error",
    date: match[2],
    endOfDay,
    compressed: name.endsWith(".gz"),
  };
}

export function sharedServerLogRotation(
  directory: string,
  type: "combined" | "error",
  nodeId: string,
  writerId: string,
) {
  return {
    filename: path.join(directory, `${type}-%DATE%--${nodeId}--${writerId}`),
    extension: ".log",
    utc: true,
    datePattern: "YYYY-MM-DD",
    zippedArchive: false,
  };
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "ENOENT" || code === "ELOOP";
}

export async function statServerLogFile(filePath: string) {
  const stat = await fs.lstat(filePath).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  return stat?.isFile() ? stat : null;
}

export async function openServerLogFile(filePath: string) {
  const expected = await statServerLogFile(filePath);
  if (!expected) return null;
  const file = await fs
    .open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    .catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });
  if (!file) return null;
  try {
    const actual = await file.stat();
    if (actual.isFile() && expected.dev === actual.dev && expected.ino === actual.ino) return file;
  } catch (error) {
    await file.close();
    throw error;
  }
  await file.close();
  return null;
}

export async function listServerLogNames(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  return entries.filter((entry) => entry.isFile() && parseServerLogName(entry.name)).map((entry) => entry.name);
}

export async function expiredServerLogFiles(directory: string, cutoffAt: Date, checkModified: boolean) {
  const candidates: { name: string; path: string; date: Date }[] = [];
  for (const name of await listServerLogNames(directory)) {
    const parsed = parseServerLogName(name);
    if (!parsed || parsed.endOfDay >= cutoffAt) continue;
    const filePath = path.join(directory, name);
    const stat = checkModified ? await statServerLogFile(filePath) : undefined;
    if (checkModified && (!stat || stat.mtime >= cutoffAt)) continue;
    candidates.push({ name, path: filePath, date: parsed.endOfDay });
  }
  return candidates.sort((left, right) => left.date.getTime() - right.date.getTime());
}

/** The shared writer rotates before its first write on another UTC day, and never rewrites expired files. */
export async function pruneSharedServerLogs(directory: string, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - SERVER_LOG_RETENTION_DAYS * DAY_MS);
  let removed = 0;
  for (const candidate of await expiredServerLogFiles(directory, cutoff, true)) {
    const stat = await statServerLogFile(candidate.path);
    if (!stat || stat.mtime >= cutoff) continue;
    try {
      await fs.unlink(candidate.path);
      removed += 1;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return removed;
}
