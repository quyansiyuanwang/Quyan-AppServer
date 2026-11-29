import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "@prisma/client/runtime/library";
import { BalanceService } from "../../../src/services/billing/balance.service";
import { BadRequestError, NotFoundError } from "../../../src/util/errors";
import type { TypedRequest } from "../../../src/types/express";

describe("BalanceService", () => {
  const balanceRepository = {
    findAccountByUserId: vi.fn(),
    findAccountsByUserIds: vi.fn(),
    recharge: vi.fn(),
    findTransactions: vi.fn(),
    updateOverdraftPreference: vi.fn(),
  };

  const userRepository = {
    findById: vi.fn(),
  };

  const BalanceServiceCtor = BalanceService as unknown as new (...args: any[]) => BalanceService;

  const overdraft = { resolve: vi.fn() };
  const userMutationIam = { prepare: vi.fn() };
  const service = new BalanceServiceCtor(
    balanceRepository,
    userRepository,
    undefined,
    undefined,
    userMutationIam,
    undefined,
    overdraft,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    overdraft.resolve.mockResolvedValue({
      limit: new Decimal(20),
      enabled: false,
      effectiveLimit: new Decimal(0),
      categories: ["relay", "chat"],
      calculationError: false,
    });
  });

  it("returns default zero balance account when account is missing", async () => {
    balanceRepository.findAccountByUserId.mockResolvedValue(null);

    const result = await service.getBalance("u-1");

    expect(result.userId).toBe("u-1");
    expect(Number(result.balance)).toBe(0);
    expect(Number(result.totalRecharged)).toBe(0);
    expect(Number(result.totalUsed)).toBe(0);
  });

  it("maps batch balances by userIds and keeps missing users as null", async () => {
    balanceRepository.findAccountsByUserIds.mockResolvedValue([
      { userId: "u-1", balance: new Decimal(10) },
      { userId: "u-3", balance: new Decimal(30) },
    ]);

    const result = await service.getBatchBalances(["u-1", "u-2", "u-3"]);

    expect(result).toHaveLength(3);
    expect(result[0]?.userId).toBe("u-1");
    expect(result[1]).toBeNull();
    expect(result[2]?.userId).toBe("u-3");
  });

  it.each([
    [10, 0, 20],
    [-5.1234, 5.1234, 14.8766],
    [-20, 20, 0],
    [-25, 25, 0],
  ])("reports current overdraft usage for balance %s", async (balance, used, remaining) => {
    const account = {
      id: "account-1",
      userId: "u-1",
      status: 1,
      balance: new Decimal(balance),
      totalRecharged: new Decimal(100),
      totalUsed: new Decimal(90),
      createTime: new Date(),
      updateTime: new Date(),
      overdraftRule: { mode: "percent", percent: 20 },
      overdraftEnabled: true,
    };
    balanceRepository.findAccountByUserId.mockResolvedValue(account);
    overdraft.resolve.mockResolvedValue({
      enabled: true,
      limit: new Decimal(20),
      effectiveLimit: new Decimal(20),
      categories: ["relay", "chat"],
      calculationError: false,
    });
    const result = await service.getMyBalance("u-1");
    expect(overdraft.resolve).toHaveBeenCalledWith(account);
    expect(result.overdraft).toEqual({
      enabled: true,
      overdraftLimit: 20,
      usedOverdraft: used,
      remainingOverdraft: remaining,
      categories: ["relay", "chat"],
      calculationError: false,
      accountActive: true,
    });
    expect(result.balance).toBe(balance);
    expect(result).not.toHaveProperty("overdraftRule");
    expect(result).not.toHaveProperty("totalRecharged");
  });

  it("shows assigned credit as disabled for an uninitialized account without creating an account", async () => {
    balanceRepository.findAccountByUserId.mockResolvedValue(null);
    const result = await service.getMyBalance("u-new");
    expect(result.userId).toBe("u-new");
    expect(result.overdraft).toMatchObject({
      enabled: false,
      overdraftLimit: 20,
      usedOverdraft: 0,
      accountActive: true,
      remainingOverdraft: 0,
    });
    expect(balanceRepository.recharge).not.toHaveBeenCalled();
    expect(balanceRepository.updateOverdraftPreference).not.toHaveBeenCalled();
  });

  it.each([0, -5.1234, -25])(
    "keeps assigned credit and existing debt visible when disabled at balance %s",
    async (balance) => {
      balanceRepository.findAccountByUserId.mockResolvedValue({
        id: "account-1",
        userId: "u-1",
        status: 1,
        overdraftEnabled: false,
        balance: new Decimal(balance),
      });
      const result = await service.getMyBalance("u-1");
      expect(result.balance).toBe(balance);
      expect(result.overdraft).toMatchObject({
        enabled: false,
        overdraftLimit: 20,
        usedOverdraft: Math.max(0, -balance),
        remainingOverdraft: 0,
        categories: ["relay", "chat"],
        accountActive: true,
      });
    },
  );

  it.each([
    { limit: 0, categories: ["relay"], calculationError: false, status: 1 },
    { limit: 20, categories: [], calculationError: false, status: 1 },
    { limit: 0, categories: ["relay"], calculationError: true, status: 1 },
    { limit: 20, categories: ["relay"], calculationError: false, status: 0 },
  ])("does not offer usable credit for unavailable policies: %j", async (policy) => {
    balanceRepository.findAccountByUserId.mockResolvedValue({
      id: "account-1",
      userId: "u-1",
      status: policy.status,
      balance: new Decimal(-1),
      createTime: new Date(),
      updateTime: new Date(),
    });
    overdraft.resolve.mockResolvedValue({
      ...policy,
      enabled: true,
      limit: new Decimal(policy.limit),
      effectiveLimit: new Decimal(policy.limit),
    });
    const result = await service.getMyBalance("u-1");
    expect(result.overdraft).toMatchObject({
      remainingOverdraft: 0,
      usedOverdraft: 1,
      calculationError: policy.calculationError,
      accountActive: policy.status === 1,
    });
  });

  it("does not invent zero credit if loading the current policy fails", async () => {
    balanceRepository.findAccountByUserId.mockResolvedValue(null);
    overdraft.resolve.mockRejectedValueOnce(new Error("Policy is unavailable"));
    await expect(service.getMyBalance("u-1")).rejects.toThrow("Policy is unavailable");
  });

  const selfRequest = () =>
    ({
      user: { userId: "u-1" },
      authContext: { principalUserId: "u-1", accountOwnerId: "u-1" },
      headers: {},
    }) as unknown as TypedRequest;

  it.each([true, false])(
    "updates the self preference to %s through the IAM guard and returns current debt",
    async (enabled) => {
      const request = selfRequest();
      const guard = { recheck: vi.fn() };
      userMutationIam.prepare.mockResolvedValue(guard);
      balanceRepository.findAccountByUserId.mockResolvedValue({
        id: "account-1",
        userId: "u-1",
        status: 1,
        balance: new Decimal(-5),
        overdraftEnabled: enabled,
      });
      overdraft.resolve.mockResolvedValue({
        enabled,
        limit: new Decimal(20),
        effectiveLimit: new Decimal(enabled ? 20 : 0),
        categories: ["relay", "chat"],
        calculationError: false,
      });

      const result = await service.updateMyOverdraftPreference("u-1", { enabled }, request);

      expect(userMutationIam.prepare).toHaveBeenCalledExactlyOnceWith(
        "quyan:balance:UpdateOverdraftPreference",
        "u-1",
        request,
      );
      expect(balanceRepository.updateOverdraftPreference).toHaveBeenCalledExactlyOnceWith("u-1", enabled, guard);
      expect(balanceRepository.findAccountByUserId.mock.invocationCallOrder[0]).toBeGreaterThan(
        balanceRepository.updateOverdraftPreference.mock.invocationCallOrder[0]!,
      );
      expect(result.balance).toBe(-5);
      expect(result.overdraft).toMatchObject({
        enabled,
        overdraftLimit: 20,
        usedOverdraft: 5,
        remainingOverdraft: enabled ? 15 : 0,
      });
    },
  );

  it.each([{}, { enabled: "false" }, { enabled: 1 }, { enabled: null }, { enabled: true, userId: "other" }])(
    "rejects an invalid preference before authorization or writing: %j",
    async (body) => {
      await expect(service.updateMyOverdraftPreference("u-1", body, selfRequest())).rejects.toThrow(BadRequestError);
      expect(userMutationIam.prepare).not.toHaveBeenCalled();
      expect(balanceRepository.updateOverdraftPreference).not.toHaveBeenCalled();
    },
  );

  it.each(["missing", "foreign", "assumed-role"])(
    "rejects %s identity before updating the preference",
    async (identity) => {
      const request = selfRequest();
      if (identity === "foreign") request.user!.userId = "other";
      if (identity === "assumed-role") request.authContext!.principalUserId = "other";
      await expect(
        service.updateMyOverdraftPreference("u-1", { enabled: true }, identity === "missing" ? undefined : request),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(userMutationIam.prepare).not.toHaveBeenCalled();
      expect(balanceRepository.updateOverdraftPreference).not.toHaveBeenCalled();
    },
  );

  it("does not write or reload the balance when preference authorization fails", async () => {
    userMutationIam.prepare.mockRejectedValueOnce(new Error("Preference denied"));
    await expect(service.updateMyOverdraftPreference("u-1", { enabled: true }, selfRequest())).rejects.toThrow(
      "Preference denied",
    );
    expect(balanceRepository.updateOverdraftPreference).not.toHaveBeenCalled();
    expect(balanceRepository.findAccountByUserId).not.toHaveBeenCalled();
  });

  it("throws when recharge amount is zero", async () => {
    await expect(service.recharge("u-1", 0)).rejects.toThrow(BadRequestError);
  });

  it("throws when recharge target user does not exist", async () => {
    userRepository.findById.mockResolvedValue(null);

    await expect(service.recharge("u-1", 10)).rejects.toThrow(NotFoundError);
  });

  it("delegates recharge to repository with countAsStatistics flag", async () => {
    userRepository.findById.mockResolvedValue({ id: "u-1" });
    balanceRepository.recharge.mockResolvedValue({ userId: "u-1", balance: new Decimal(20) });

    await service.recharge("u-1", 20, "manual", true);

    expect(balanceRepository.recharge).toHaveBeenCalledWith({
      userId: "u-1",
      amount: 20,
      description: "manual",
      countAsStatistics: true,
    });
  });

  it("uses 30-day lower bound for transactions when startTime is too old", async () => {
    balanceRepository.findTransactions.mockResolvedValue({ total: 0, records: [] });

    await service.getTransactions("u-1", undefined, 1, 20, undefined, new Date("2000-01-01T00:00:00.000Z"));

    const where = balanceRepository.findTransactions.mock.calls[0][0];
    const gte = where.createTime.gte as Date;
    const lowerBound = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const upperBound = Date.now() - 29 * 24 * 60 * 60 * 1000;
    expect(gte.getTime()).toBeGreaterThanOrEqual(lowerBound);
    expect(gte.getTime()).toBeLessThanOrEqual(upperBound);
  });

  it("uses provided startTime when within retention window", async () => {
    const startTime = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    balanceRepository.findTransactions.mockResolvedValue({ total: 0, records: [] });

    await service.getTransactions("u-1", undefined, 1, 20, undefined, startTime);

    const where = balanceRepository.findTransactions.mock.calls[0][0];
    expect(where.createTime.gte).toEqual(startTime);
  });

  it("returns empty result when endTime is before effective start", async () => {
    const startTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const endTime = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);

    const result = await service.getTransactions("u-1", undefined, 1, 20, undefined, startTime, endTime);

    expect(result).toEqual({
      total: 0,
      records: [],
      page: 1,
      pageSize: 20,
    });
    expect(balanceRepository.findTransactions).not.toHaveBeenCalled();
  });

  it("caps pageSize at 100 before querying repository", async () => {
    balanceRepository.findTransactions.mockResolvedValue({ total: 0, records: [] });

    await service.getTransactions("u-1", undefined, 1, 10000);

    expect(balanceRepository.findTransactions).toHaveBeenCalledWith(expect.any(Object), 1, 100);
  });

  it("returns balance statistics without an account-wide cache rate", async () => {
    balanceRepository.findAccountByUserId.mockResolvedValue({
      userId: "u-1",
      totalRecharged: new Decimal(123.45),
      totalUsed: new Decimal(67.89),
    });
    const stats = await service.getBalanceStatistics("u-1");

    expect(stats).toEqual({ total: 123.45, used: 67.89 });
  });

  it("returns zero account statistics when no account exists", async () => {
    balanceRepository.findAccountByUserId.mockResolvedValue(null);

    await expect(service.getBalanceStatistics("u-empty")).resolves.toEqual({
      total: 0,
      used: 0,
    });
  });
});
