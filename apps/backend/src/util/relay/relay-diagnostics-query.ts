import { RELAY_DIAGNOSTICS_WINDOW } from "@quyan/shared";
import { BadRequestError, TooManyRequestsError } from "@/util/errors";

export const RELAY_DIAGNOSTICS_BUDGET = { metadataRows: 5000, bodyRows: 500, bodyStatementMs: 2000 } as const;

/** Resolve a single closed window before querying or entering either IAM branch. */
export function diagnosticsWindow(
  start: Date | undefined,
  end: Date | undefined,
  defaultHours: number,
  now = new Date(),
): { startDate: Date; endDate: Date } {
  const endDate = end ?? now;
  const startDate = start ?? new Date(endDate.getTime() - defaultHours * RELAY_DIAGNOSTICS_WINDOW.hourMs);
  const length = endDate.getTime() - startDate.getTime();
  if (
    !Number.isFinite(length) ||
    length < 0 ||
    length > RELAY_DIAGNOSTICS_WINDOW.maxHours * RELAY_DIAGNOSTICS_WINDOW.hourMs
  )
    throw new BadRequestError("Invalid diagnostics time window", undefined, {
      messageKey: "relay.diagnosticsTimeWindow",
    });
  return { startDate, endDate };
}

export async function boundedDiagnosticsIds(
  read: (take: number) => Promise<{ id: string }[]>,
  max: number,
): Promise<string[]> {
  const rows = await read(max + 1);
  if (rows.length > max) throw diagnosticsTooBroad();
  return rows.map(({ id }) => id);
}

export function diagnosticsTooBroad() {
  return new BadRequestError("Diagnostics search budget exceeded", undefined, {
    messageKey: "relay.diagnosticsTooBroad",
  });
}

let searchingBodies = false;
export async function withDiagnosticsBodySearch<T>(search: () => Promise<T>): Promise<T> {
  if (searchingBodies)
    throw new TooManyRequestsError(
      "A diagnostics body search is running",
      RELAY_DIAGNOSTICS_BUDGET.bodyStatementMs / 1000,
      undefined,
      { messageKey: "relay.diagnosticsSearchBusy" },
    );
  searchingBodies = true;
  try {
    return await search();
  } catch (error) {
    const databaseError = error as { code?: string; meta?: { code?: string | number } };
    if (databaseError.code === "P2010" && String(databaseError.meta?.code) === "3024") throw diagnosticsTooBroad();
    throw error;
  } finally {
    searchingBodies = false;
  }
}
