import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({ readdir: vi.fn(), readFile: vi.fn() }));
vi.mock("node:fs/promises", () => files);
const script = pathToFileURL(path.resolve("tests/scripts/validate-test-taxonomy.mjs")).href;
let iteration = 0;

beforeEach(() => {
  vi.resetModules();
  files.readdir.mockImplementation(async (directory: string) =>
    path.basename(directory) === "unit" ? [{ name: "fixture.unit.test.ts", isDirectory: () => false }] : [],
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("fixture taxonomy exit");
  });
});
afterEach(() => vi.restoreAllMocks());

describe("unit test database import classification", () => {
  it.each([
    'import { prisma } from "@/config/database";',
    "import { prisma } from '@/config/database';",
    'import { prisma } from "../../../src/config/database";',
    "import { prisma } from '../../../src/config/database';",
  ])("continues rejecting database runtime imports: %s", async (source) => {
    files.readFile.mockResolvedValue(source);
    await expect(import(`${script}?fixture=${iteration++}`)).rejects.toThrow("fixture taxonomy exit");
    expect(process.exit).toHaveBeenCalledWith(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("imports the Prisma runtime"));
  });

  it.each([
    'import { databaseDiagnosticLogs } from "@/config/database-diagnostics";',
    'import { databaseDiagnosticLogs } from "../../../src/config/database-diagnostics";',
    'import type { DatabaseConfig } from "@/config/env/database";',
  ])("does not reject similarly named independent utilities: %s", async (source) => {
    files.readFile.mockResolvedValue(source);
    await import(`${script}?fixture=${iteration++}`);
    expect(process.exit).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith("Test taxonomy is valid.");
  });
});
