import { mkdtemp, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import { once } from "node:events";
import DailyRotateFile from "winston-daily-rotate-file";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  expiredServerLogFiles,
  listServerLogNames,
  openServerLogFile,
  parseServerLogName,
  pruneSharedServerLogs,
  sharedServerLogRotation,
} from "@/util/server-log-files";

const directories: string[] = [];
async function tempDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "appserver-logs-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("shared server log filenames", () => {
  it("parses legacy, node-scoped, rotated and compressed files with the shared IAM grammar", () => {
    expect(parseServerLogName("combined-2026-10-02.log")).toMatchObject({
      type: "combined",
      date: "2026-10-02",
      compressed: false,
    });
    expect(parseServerLogName("error-2026-10-02--relay-2--0123456789abcdef0123456789abcdef-1.log.gz")).toMatchObject({
      type: "error",
      date: "2026-10-02",
      compressed: true,
    });
    expect(parseServerLogName("combined-2026-02-30.log")).toBeNull();
    expect(parseServerLogName("combined-2026-10-02--../escape--0123456789abcdef0123456789abcdef.log")).toBeNull();
  });

  it("writes distinct, discoverable shards during two-node traffic and a same-node reload", async () => {
    const directory = await tempDirectory();
    const writers = [
      ["primary", "a".repeat(32), "original"],
      ["relay-2", "b".repeat(32), "old worker"],
      ["relay-2", "c".repeat(32), "replacement"],
    ] as const;
    await Promise.all(
      writers.map(async ([nodeId, workerId, message]) => {
        const transport = new DailyRotateFile({
          ...sharedServerLogRotation(directory, "combined", nodeId, workerId),
          maxSize: "1k",
        });
        const finished = once(transport, "finish");
        for (let i = 0; i < 3; ++i) {
          const info = { level: "info", message, [Symbol.for("message")]: message.repeat(200) };
          transport.log!(info, () => {});
        }
        transport.close!();
        await finished;
      }),
    );
    const names = await listServerLogNames(directory);
    for (const [nodeId, workerId, message] of writers) {
      const shards = names.filter((name) => name.includes(`--${nodeId}--${workerId}`));
      expect(shards.length).toBeGreaterThan(1);
      for (const name of shards)
        expect((await readFile(path.join(directory, name), "utf8")).trim()).toBe(message.repeat(200));
    }
  });

  it("does not follow symlinks when opening log files", async () => {
    const directory = await tempDirectory();
    const target = path.join(directory, "target.log");
    const link = path.join(directory, "combined-2026-10-02.log");
    await writeFile(target, "secret");
    const fs = await import("node:fs/promises");
    await fs.symlink(target, link);
    expect(await openServerLogFile(link)).toBeNull();
  });

  it("prunes only expired inactive files and ignores non-log entries", async () => {
    const directory = await tempDirectory();
    const expired = path.join(directory, "combined-2026-10-02--primary--0123456789abcdef0123456789abcdef-1.log");
    const active = path.join(directory, "combined-2026-10-02--relay-2--0123456789abcdef0123456789abcdef.log");
    await writeFile(expired, "expired");
    await writeFile(active, "active despite old filename");
    await writeFile(path.join(directory, ".writer-audit.json"), "audit");
    const now = new Date("2026-11-01T00:00:00.000Z");
    await utimes(expired, now, new Date("2026-10-02T00:00:00.000Z"));
    await utimes(active, now, now);
    const candidates = await expiredServerLogFiles(directory, new Date("2026-10-20T00:00:00.000Z"), true);
    expect(candidates.map(({ name }) => name)).toEqual([path.basename(expired)]);
    expect(await pruneSharedServerLogs(directory, now.getTime())).toBe(1);
    expect((await readdir(directory)).sort()).toEqual([path.basename(active), ".writer-audit.json"].sort());
    expect(await listServerLogNames(directory)).toEqual([path.basename(active)]);
  });
});
