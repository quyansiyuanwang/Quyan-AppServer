import { iamAccountDenied } from "../users/iam-account-principal";
import { assertIamAccountUserMutation, type IamAccountUserMutationGuard } from "../users/iam-account-user-mutation";
import { Prisma } from "@prisma/client";
import { prisma } from "@/config/database";
import { Decimal } from "@prisma/client/runtime/library";
import type { BalanceAccount, BalanceTransaction } from "@prisma/client";
import type { BalanceStore, RechargeParams } from "./balance.store";
import { NotificationService } from "@/services/notification/notification.service";
import { NotificationPreferenceRepository } from "@/store/notification/notification-preference.repository";
import { NotificationEvent } from "@/constant/notification-event";
import { applyBalanceAccountMutation, lockBalanceAccount } from "./balance-account-mutation";

export type { RechargeParams } from "./balance.store";

export class BalanceRepository implements BalanceStore {
  private static instance: BalanceRepository;

  public static getInstance(): BalanceRepository {
    if (!BalanceRepository.instance) BalanceRepository.instance = new BalanceRepository();

    return BalanceRepository.instance;
  }

  async findAccountByUserId(userId: string): Promise<BalanceAccount | null> {
    return prisma.balanceAccount.findUnique({ where: { userId } });
  }

  async findAccountsByUserIds(userIds: string[]): Promise<BalanceAccount[]> {
    if (userIds.length === 0) return [];

    return prisma.balanceAccount.findMany({
      where: { userId: { in: userIds } },
    });
  }

  async updateOverdraftPreference(userId: string, enabled: boolean, guard: IamAccountUserMutationGuard): Promise<void> {
    if (guard.principal.subjectUserId !== userId || guard.principal.principalUserId !== userId)
      throw iamAccountDenied();
    await prisma.$transaction(async (tx) => {
      await assertIamAccountUserMutation(tx, guard, userId);
      const account = await lockBalanceAccount(tx, userId, true);
      if (!account || account.status !== 1) throw iamAccountDenied();
      await tx.balanceAccount.update({ where: { userId }, data: { overdraftEnabled: enabled } });
      await assertIamAccountUserMutation(tx, guard, userId);
    });
  }

  async recharge(params: RechargeParams): Promise<BalanceAccount> {
    const { userId, amount, description, countAsStatistics } = params;

    const result = await prisma.$transaction(
      async (tx) => {
        if (params.iamGuard) await assertIamAccountUserMutation(tx, params.iamGuard, userId);
        const mutation = await applyBalanceAccountMutation(tx, {
          userId,
          balanceDelta: new Decimal(amount),
          totalRechargedDelta: countAsStatistics && amount > 0 ? new Decimal(amount) : undefined,
          totalUsedDelta: countAsStatistics && amount < 0 ? new Decimal(Math.abs(amount)) : undefined,
          createIfMissing: true,
          ...(params.iamGuard ? { requireActive: true } : {}),
        });
        if (!mutation) {
          if (params.iamGuard) throw iamAccountDenied();
          throw new Error("Balance account mutation unexpectedly failed");
        }

        await tx.balanceTransaction.create({
          data: {
            userId,
            type: "recharge",
            amount,
            balanceBefore: mutation.balanceBefore,
            balanceAfter: mutation.balanceAfter,
            description: description || "管理员充值",
          },
        });

        if (params.iamGuard) await assertIamAccountUserMutation(tx, params.iamGuard, userId);
        return mutation.account;
      },
      params.iamGuard ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : undefined,
    );

    // Fire-and-forget notifications
    if (amount < 0) this.dispatchBalanceLowNotification(userId).catch(() => {});
    else if (amount > 0)
      this.dispatchRechargeSuccessNotification(userId, amount, Number(result.balance)).catch(() => {});

    return result;
  }

  private async dispatchBalanceLowNotification(userId: string): Promise<void> {
    try {
      const prefRepo = NotificationPreferenceRepository.getInstance();
      const pref = await prefRepo.findByUserId(userId);
      if (!pref) return;

      const subscribedEvents = (pref.subscribedEvents as string[]) ?? [];
      if (!subscribedEvents.includes(NotificationEvent.BALANCE_LOW)) return;

      const thresholds = (pref.thresholds as Record<string, number>) ?? {};
      const balanceThreshold = thresholds[NotificationEvent.BALANCE_LOW] ?? 10;

      const account = await this.findAccountByUserId(userId);
      if (!account) return;

      const balanceAfter = Number(account.balance);
      if (balanceAfter < balanceThreshold)
        NotificationService.getInstance().dispatch(userId, NotificationEvent.BALANCE_LOW, {
          currentBalance: balanceAfter.toFixed(4),
          threshold: balanceThreshold,
        });
    } catch {
      // non-fatal
    }
  }

  private async dispatchRechargeSuccessNotification(
    userId: string,
    amount: number,
    balanceAfter: number,
  ): Promise<void> {
    try {
      const prefRepo = NotificationPreferenceRepository.getInstance();
      const pref = await prefRepo.findByUserId(userId);
      if (!pref) return;

      const subscribedEvents = (pref.subscribedEvents as string[]) ?? [];
      if (!subscribedEvents.includes(NotificationEvent.RECHARGE_SUCCESS)) return;

      NotificationService.getInstance().dispatch(userId, NotificationEvent.RECHARGE_SUCCESS, {
        amount: amount.toFixed(4),
        balanceAfter: balanceAfter.toFixed(4),
      });
    } catch {
      // non-fatal
    }
  }

  async findTransactions(
    where: Prisma.BalanceTransactionWhereInput,
    page: number,
    pageSize: number,
  ): Promise<{ total: number; records: BalanceTransaction[] }> {
    const [total, records] = await Promise.all([
      prisma.balanceTransaction.count({ where }),
      prisma.balanceTransaction.findMany({
        where,
        orderBy: { createTime: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return { total, records };
  }
}
