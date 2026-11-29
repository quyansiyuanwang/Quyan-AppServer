import { describe, expect, it } from "vitest";
import {
  rechargeBodySchema,
  updateOverdraftPreferenceBodySchema,
} from "../../../../src/api/schema/billing/balance.schema";

describe("recharge balance precision", () => {
  const base = { userId: "user-1" };

  it("accepts amounts with up to four decimal places", () => {
    expect(rechargeBodySchema.safeParse({ ...base, amount: "1.2345" }).success).toBe(true);
  });

  it("rejects amounts with more than four decimal places", () => {
    expect(rechargeBodySchema.safeParse({ ...base, amount: "1.23456" }).success).toBe(false);
  });
});

describe("overdraft preference validation", () => {
  it.each([true, false])("accepts an explicit boolean preference: %s", (enabled) => {
    expect(updateOverdraftPreferenceBodySchema.parse({ enabled })).toEqual({ enabled });
  });

  it.each([
    undefined,
    null,
    {},
    { enabled: "true" },
    { enabled: "false" },
    { enabled: 0 },
    { enabled: 1 },
    { enabled: null },
    { enabled: true, overdraftLimit: 100 },
  ])("rejects missing, coerced or extra preference fields: %j", (body) => {
    expect(updateOverdraftPreferenceBodySchema.safeParse(body).success).toBe(false);
  });
});
