import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BalanceAccount, Prisma } from "@prisma/client";
import { Decimal } from "@prisma/client/runtime/library";
import { DEFAULT_BALANCE_OVERDRAFT_RULE, type BalanceOverdraftCategory } from "@quyan/shared";

vi.mock("@/config/database", () => ({ prisma: {} }));

import { BalanceOverdraftRepository } from "@/store/billing/balance-overdraft.repository";

const repository = new BalanceOverdraftRepository();
const rule = { ...DEFAULT_BALANCE_OVERDRAFT_RULE, mode: "fixed" as const, fixedAmount: 10 };
const account = (overrides: Partial<BalanceAccount> = {}): BalanceAccount => ({
  id: "account-1",
  userId: "user-1",
  status: 1,
  createTime: new Date(),
  updateTime: new Date(),
  balance: new Decimal(0),
  totalRecharged: new Decimal(100),
  totalUsed: new Decimal(100),
  totalCommissionEarned: new Decimal(0),
  overdraftEnabled: false,
  overdraftRule: null,
  overdraftCategories: null,
  overdraftVersion: 0,
  ...overrides,
});

beforeEach(() => {
  vi.spyOn(repository, "defaults").mockResolvedValue({ rule, categories: ["relay", "monthly_pass"], version: 1 });
});

describe("overdraft opt-in policy", () => {
  it.each([null, {}, { overdraftEnabled: false }])(
    "keeps assigned credit unusable without explicit opt-in: %j",
    async (input) => {
      const policy = await repository.resolve(input);
      expect(policy.enabled).toBe(false);
      expect(policy.limit.toNumber()).toBe(10);
      expect(policy.effectiveLimit.toNumber()).toBe(0);
      expect(policy.categories).toEqual(["relay", "monthly_pass"]);
    },
  );

  it("uses the assigned limit after explicit opt-in and preserves the rule when disabled again", async () => {
    const enabled = await repository.resolve(account({ overdraftEnabled: true, balance: new Decimal(-4) }));
    const disabled = await repository.resolve(account({ balance: new Decimal(-4) }));
    expect(enabled.enabled).toBe(true);
    expect(enabled.effectiveLimit.toNumber()).toBe(10);
    expect(disabled.effectiveLimit.toNumber()).toBe(0);
    expect(disabled.limit).toEqual(enabled.limit);
    expect(disabled.rule).toEqual(enabled.rule);
    expect(disabled.categories).toEqual(enabled.categories);
  });

  it.each([
    { enabled: false, balance: 0, category: "relay", status: 1, admitted: false },
    { enabled: false, balance: -1, category: "relay", status: 1, admitted: false },
    { enabled: false, balance: 1, category: "relay", status: 1, admitted: true },
    { enabled: true, balance: 0, category: "relay", status: 1, admitted: true },
    { enabled: true, balance: -9, category: "relay", status: 1, admitted: true },
    { enabled: true, balance: -10, category: "relay", status: 1, admitted: false },
    { enabled: true, balance: 0, category: "chat", status: 1, admitted: false },
    { enabled: true, balance: 0, category: "relay", status: 0, admitted: false },
  ])("checks opt-in, shared credit, categories and account status: %j", async (input) => {
    vi.spyOn(repository, "account").mockResolvedValue(
      account({ overdraftEnabled: input.enabled, balance: new Decimal(input.balance), status: input.status }),
    );
    await expect(repository.available("user-1", input.category as BalanceOverdraftCategory)).resolves.toBe(
      input.admitted,
    );
  });

  it("does not initialize a missing account through default credit", async () => {
    vi.spyOn(repository, "account").mockResolvedValue(null);
    const initialize = vi.spyOn(repository, "initialize");
    await expect(repository.available("new-user", "relay")).resolves.toBe(false);
    expect(initialize).not.toHaveBeenCalled();
  });

  it.each([
    { enabled: false, category: "relay", minimum: 0 },
    { enabled: true, category: "relay", minimum: -10 },
    { enabled: true, category: "chat", minimum: 0 },
  ])("allows a negative debit boundary only after opt-in for an assigned category: %j", async (input) => {
    const tx = {} as Prisma.TransactionClient;
    const minimum = await repository.minimum(
      account({ overdraftEnabled: input.enabled }),
      input.category as BalanceOverdraftCategory,
      tx,
    );
    expect(minimum.equals(input.minimum)).toBe(true);
    expect(repository.defaults).toHaveBeenCalledWith(tx);
  });

  it("fails closed for an invalid formula even after opting in", async () => {
    const policy = await repository.resolve(
      account({
        overdraftEnabled: true,
        overdraftRule: { ...rule, mode: "formula", formula: "100 / (totalRecharged - 100)" },
      }),
    );
    expect(policy.enabled).toBe(true);
    expect(policy.calculationError).toBe(true);
    expect(policy.limit.toNumber()).toBe(0);
    expect(policy.effectiveLimit.toNumber()).toBe(0);
  });
});
