import { relayDiagnosticsCandidateIds } from "./platform-relay-request-read.repository";
import type { Prisma, RelayUsage } from "@prisma/client";
import { prisma } from "@/config/database";
import type {
  RelayTokenUsageAggregate,
  RelayUsageCreateInput,
  RelayUsageDetailPage,
  RelayUsageStore,
  RelayUsageWithAmounts,
  RelayUsageWithTokenName,
  RelayChannelCacheHitRate,
} from "./relay-usage.store";
import { RECORD_STATUS } from "@/constant/status";
import { extractLegacyMonthlyPassCoveredAmount } from "@/util/monthly-pass-coverage.util";

export type { RelayUsageWithTokenName } from "./relay-usage.store";

export class RelayUsageRepository implements RelayUsageStore {
  private static instance: RelayUsageRepository;
  private static readonly BILLING_QUERY_CHUNK_SIZE = 1000;

  private constructor() {}

  public static getInstance(): RelayUsageRepository {
    if (!RelayUsageRepository.instance) RelayUsageRepository.instance = new RelayUsageRepository();

    return RelayUsageRepository.instance;
  }

  async create(data: RelayUsageCreateInput): Promise<RelayUsage> {
    return prisma.relayUsage.create({ data });
  }

  async findByRelayTokenId(relayTokenId: string, startDate?: Date, endDate?: Date): Promise<RelayUsage[]> {
    const where: any = {
      OR: [{ relayTokenId }, { tokenAttributions: { some: { relayTokenId } } }],
      status: RECORD_STATUS.ACTIVE,
    };
    if (startDate || endDate) {
      where.createTime = {};
      if (startDate) where.createTime.gte = startDate;
      if (endDate) where.createTime.lte = endDate;
    }
    return prisma.relayUsage.findMany({
      where,
      orderBy: { createTime: "desc" },
    });
  }

  async findByIdsWithTokenName(ids: string[]): Promise<RelayUsageWithTokenName[]> {
    if (ids.length === 0) return [];

    const uniqueIds = [...new Set(ids)];
    const usages: Array<
      Omit<RelayUsageWithTokenName, "monthlyPassUsages" | "hasHiddenExecutionChannel" | "hasHiddenDisplayChannel">
    > = [];
    const monthlyPassUsagesByRelayUsageId = new Map<string, Array<{ channelName: string | null }>>();

    for (let index = 0; index < uniqueIds.length; index += RelayUsageRepository.BILLING_QUERY_CHUNK_SIZE) {
      const idChunk = uniqueIds.slice(index, index + RelayUsageRepository.BILLING_QUERY_CHUNK_SIZE);
      const [usageChunk, monthlyPassUsageChunk] = await Promise.all([
        prisma.relayUsage.findMany({
          where: { id: { in: idChunk } },
          include: {
            relayToken: {
              select: {
                name: true,
                userId: true,
                routingMode: true,
                automaticProxyPoolChannelId: true,
              },
            },
            logicalRequest: { select: { requestId: true } },
          },
        }),
        prisma.monthlyPassUsage.findMany({
          where: { relayUsageId: { in: idChunk } },
          select: { relayUsageId: true, channelName: true },
        }),
      ]);

      usages.push(...usageChunk);
      for (const monthlyPassUsage of monthlyPassUsageChunk) {
        if (!monthlyPassUsage.relayUsageId) continue;
        const relatedUsages = monthlyPassUsagesByRelayUsageId.get(monthlyPassUsage.relayUsageId) || [];
        relatedUsages.push({ channelName: monthlyPassUsage.channelName });
        monthlyPassUsagesByRelayUsageId.set(monthlyPassUsage.relayUsageId, relatedUsages);
      }
    }

    const referencedChannelIds = [
      ...new Set(
        usages.flatMap((usage) =>
          [usage.executionChannelId, usage.displayChannelId].filter((id): id is string => Boolean(id)),
        ),
      ),
    ];
    const hiddenChannelIds = new Set(
      (
        await prisma.relayChannel.findMany({
          where: { id: { in: referencedChannelIds }, visibilityMode: "hidden" },
          select: { id: true },
        })
      ).map((channel) => channel.id),
    );

    return usages.map((usage) => ({
      ...usage,
      hasHiddenExecutionChannel:
        hiddenChannelIds.has(usage.executionChannelId || "") || hiddenChannelIds.has(usage.displayChannelId || ""),
      hasHiddenDisplayChannel: hiddenChannelIds.has(usage.displayChannelId || ""),
      monthlyPassUsages: monthlyPassUsagesByRelayUsageId.get(usage.id) || [],
    }));
  }

  async aggregateByRelayTokenIds(
    relayTokenIds: string[],
    startDate?: Date,
    endDate?: Date,
  ): Promise<RelayTokenUsageAggregate[]> {
    if (relayTokenIds.length === 0) return [];

    const where = this.buildRelayUsageWhere(relayTokenIds, startDate, endDate);
    const logicalRequestWhere = {
      relayTokenId: { in: relayTokenIds },
      countedAt: { not: null },
      ...(startDate || endDate
        ? {
            createTime: {
              ...(startDate ? { gte: startDate } : {}),
              ...(endDate ? { lte: endDate } : {}),
            },
          }
        : {}),
    };

    const [aggregateRows, usageReferences, logicalRequestRows] = await Promise.all([
      prisma.relayUsage.groupBy({
        by: ["relayTokenId"],
        where,
        _count: {
          _all: true,
        },
        _sum: {
          requestTokens: true,
          responseTokens: true,
          totalTokens: true,
          cacheCreationTokens: true,
          cacheReadTokens: true,
        },
        _max: {
          createTime: true,
        },
      }),
      prisma.relayUsage.findMany({
        where,
        select: {
          id: true,
          relayTokenId: true,
        },
      }),
      prisma.relayLogicalRequest.groupBy({
        by: ["relayTokenId"],
        where: logicalRequestWhere,
        _count: { _all: true },
      }),
    ]);

    const attributions = await prisma.relayUsageTokenAttribution.findMany({
      where: { relayTokenId: { in: relayTokenIds }, relayUsage: { ...where, relayTokenId: undefined } },
      include: { relayUsage: true },
    });

    const billingMap = await this.buildBillingAmountMap([
      ...usageReferences.map((usage) => usage.id),
      ...attributions.map((item) => item.relayUsageId),
    ]);
    const logicalRequestCountByRelayTokenId = new Map(
      logicalRequestRows.map((row) => [row.relayTokenId, Number(row._count._all || 0)]),
    );
    const billingTotalsByRelayTokenId = new Map<string, { chargedAmount: number; coveredAmount: number }>();

    for (const usage of usageReferences) {
      const billing = billingMap.get(usage.id) || { chargedAmount: 0, coveredAmount: 0 };
      const current = billingTotalsByRelayTokenId.get(usage.relayTokenId) || { chargedAmount: 0, coveredAmount: 0 };

      current.chargedAmount += billing.chargedAmount;
      current.coveredAmount += billing.coveredAmount;
      billingTotalsByRelayTokenId.set(usage.relayTokenId, current);
    }

    const results: RelayTokenUsageAggregate[] = aggregateRows.map((row) => ({
      relayTokenId: row.relayTokenId,
      requestCount: logicalRequestCountByRelayTokenId.get(row.relayTokenId) || 0,
      requestTokens: Number(row._sum.requestTokens || 0),
      responseTokens: Number(row._sum.responseTokens || 0),
      totalTokens: Number(row._sum.totalTokens || 0),
      cacheCreationTokens: Number(row._sum.cacheCreationTokens || 0),
      cacheReadTokens: Number(row._sum.cacheReadTokens || 0),
      chargedAmount: billingTotalsByRelayTokenId.get(row.relayTokenId)?.chargedAmount || 0,
      coveredAmount: billingTotalsByRelayTokenId.get(row.relayTokenId)?.coveredAmount || 0,
      lastUsedAt: row._max.createTime ?? undefined,
    }));
    const byToken = new Map(results.map((item) => [item.relayTokenId, item]));
    for (const attribution of attributions) {
      const usage = attribution.relayUsage;
      const current = byToken.get(attribution.relayTokenId) ?? {
        relayTokenId: attribution.relayTokenId,
        requestCount: logicalRequestCountByRelayTokenId.get(attribution.relayTokenId) ?? 0,
        requestTokens: 0,
        responseTokens: 0,
        totalTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        chargedAmount: 0,
        coveredAmount: 0,
      };
      current.requestTokens += usage.requestTokens;
      current.responseTokens += usage.responseTokens;
      current.totalTokens += usage.totalTokens;
      current.cacheCreationTokens += usage.cacheCreationTokens;
      current.cacheReadTokens += usage.cacheReadTokens;
      const billing = billingMap.get(usage.id);
      current.chargedAmount += billing?.chargedAmount ?? 0;
      current.coveredAmount += billing?.coveredAmount ?? 0;
      if (!current.lastUsedAt || usage.createTime > current.lastUsedAt) current.lastUsedAt = usage.createTime;
      byToken.set(attribution.relayTokenId, current);
    }
    return [...byToken.values()];
  }

  async aggregateChannelCacheHitRates(
    relayTokenId: string,
    channelIds: string[],
    since?: Date,
  ): Promise<RelayChannelCacheHitRate[]> {
    const ids = [...new Set(channelIds.map((id) => id.trim()).filter(Boolean))];
    if (!relayTokenId || ids.length === 0) return [];
    const rows = await prisma.relayUsage.groupBy({
      by: ["executionChannelId"],
      where: {
        relayTokenId,
        executionChannelId: { in: ids },
        status: RECORD_STATUS.ACTIVE,
        ...(since ? { createTime: { gte: since } } : {}),
      },
      _count: { _all: true },
      _sum: { requestTokens: true, cacheCreationTokens: true, cacheReadTokens: true },
    });
    return rows.flatMap((row) => {
      const channelId = row.executionChannelId;
      if (!channelId) return [];
      const requestTokens = Math.max(0, Number(row._sum.requestTokens || 0));
      const cacheCreationTokens = Math.max(0, Number(row._sum.cacheCreationTokens || 0));
      const cacheReadTokens = Math.max(0, Number(row._sum.cacheReadTokens || 0));
      const denominator = requestTokens + cacheCreationTokens + cacheReadTokens;
      return [
        {
          channelId,
          sampleCount: Number(row._count._all || 0),
          requestTokens,
          cacheCreationTokens,
          cacheReadTokens,
          hitRate: denominator > 0 ? Math.min(1, cacheReadTokens / denominator) : 0,
        },
      ];
    });
  }

  async findUsageDetailPageByRelayTokenId(
    relayTokenId: string,
    startDate?: Date,
    endDate?: Date,
    limit: number = 20,
    offset: number = 0,
  ): Promise<RelayUsageDetailPage> {
    const where = {
      ...this.buildRelayUsageWhere([relayTokenId], startDate, endDate),
      relayTokenId: undefined,
      OR: [{ relayTokenId }, { tokenAttributions: { some: { relayTokenId } } }],
    };
    const [total, usages] = await Promise.all([
      prisma.relayUsage.count({ where }),
      prisma.relayUsage.findMany({
        where,
        orderBy: { createTime: "desc" },
        skip: offset,
        take: limit,
      }),
    ]);

    if (usages.length === 0) return { total, usages: [] };

    const billingMap = await this.buildBillingAmountMap(usages.map((usage) => usage.id));

    const usageRows: RelayUsageWithAmounts[] = usages.map((usage) => {
      const billing = billingMap.get(usage.id) || { chargedAmount: 0, coveredAmount: 0 };
      return {
        ...usage,
        chargedAmount: billing.chargedAmount,
        coveredAmount: billing.coveredAmount,
        totalSpend: billing.chargedAmount + billing.coveredAmount,
      };
    });

    return {
      total,
      usages: usageRows,
    };
  }

  async findRequestDiagnostics(query: {
    page: number;
    pageSize: number;
    requestId?: string;
    keyword?: string;
    outcome?: string;
    startDate?: Date;
    endDate?: Date;
  }) {
    if (!query.startDate || !query.endDate) throw new Error("Diagnostics query requires a closed time window");
    const ids = await relayDiagnosticsCandidateIds(query.startDate, query.endDate);
    if (!ids.length) return { total: 0, records: [] };
    const where: Prisma.RelayLogicalRequestWhereInput = {
      id: { in: ids },
      ...(query.requestId ? { requestId: { contains: query.requestId } } : {}),
    };
    if (query.startDate || query.endDate)
      where.createTime = {
        ...(query.startDate ? { gte: query.startDate } : {}),
        ...(query.endDate ? { lte: query.endDate } : {}),
      };
    if (query.keyword)
      where.relayToken = {
        OR: [{ name: { contains: query.keyword } }, { user: { username: { contains: query.keyword } } }],
      };
    const attemptWhere: Prisma.RelayUsageWhereInput = {};
    if (query.outcome === "success") attemptWhere.statusCode = { gte: 200, lt: 400 };
    if (query.outcome === "client-error") attemptWhere.statusCode = { gte: 400, lt: 500 };
    if (query.outcome === "server-error") attemptWhere.statusCode = { gte: 500 };
    if (Object.keys(attemptWhere).length)
      where.AND = [
        {
          OR: [
            { relayUsages: { some: { status: 1, ...attemptWhere } } },
            { tokenAttributions: { some: { status: 1, relayUsage: { status: 1, ...attemptWhere } } } },
          ],
        },
      ];
    const [total, records] = await prisma.$transaction([
      prisma.relayLogicalRequest.count({ where }),
      prisma.relayLogicalRequest.findMany({
        where,
        orderBy: [{ createTime: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          relayToken: { select: { id: true, name: true, userId: true, user: { select: { username: true } } } },
          tokenAttributions: { where: { status: 1 }, include: { relayUsage: true } },
          relayUsages: { where: { status: 1 }, orderBy: { createTime: "asc" } },
        },
      }),
    ]);
    return {
      total,
      records: records.map((record) => ({
        ...record,
        relayUsages: [
          ...new Map(
            [...record.relayUsages, ...record.tokenAttributions.map((item) => item.relayUsage)]
              .filter((usage) => usage.status === 1)
              .map((usage) => [usage.id, usage]),
          ).values(),
        ].sort((a, b) => a.createTime.getTime() - b.createTime.getTime() || a.id.localeCompare(b.id)),
      })),
    };
  }

  async findRequestRouteTrace(requestId: string, relayTokenId?: string, withChannels = true) {
    const include = {
      relayUsages: { where: { status: 1 }, orderBy: { createTime: "asc" as const } },
      tokenAttributions: { where: { status: 1 }, include: { relayUsage: true } },
    };
    const record = relayTokenId
      ? await prisma.relayLogicalRequest.findUnique({
          where: { relayTokenId_requestId: { relayTokenId, requestId } },
          include,
        })
      : ((await prisma.relayLogicalRequest.findFirst({
          where: { requestId, tokenAttributions: { some: { depth: 0 } } },
          include,
        })) ??
        (await prisma.relayLogicalRequest.findFirst({
          where: { requestId },
          orderBy: { createTime: "desc" },
          include,
        })));
    if (!record || record.requestId !== requestId || (relayTokenId && record.relayTokenId !== relayTokenId))
      return null;

    const usages = [
      ...new Map(
        [...record.relayUsages, ...record.tokenAttributions.map((item) => item.relayUsage)]
          .filter((usage) => usage.status === 1)
          .map((usage) => [usage.id, usage]),
      ).values(),
    ].sort((a, b) => a.createTime.getTime() - b.createTime.getTime());
    const channelIds = withChannels
      ? [...new Set(usages.map((usage) => usage.executionChannelId).filter(Boolean))]
      : [];
    const channelNames = new Map(
      (channelIds.length
        ? await prisma.relayChannel.findMany({
            where: { id: { in: channelIds as string[] } },
            select: { id: true, name: true },
          })
        : []
      ).map((channel) => [channel.id, channel.name]),
    );
    return {
      requestId: record.requestId,
      relayUsages: usages.map((usage) => ({
        ...usage,
        executionChannelId: withChannels ? usage.executionChannelId : undefined,
        executionChannelName: usage.executionChannelId ? channelNames.get(usage.executionChannelId) : undefined,
      })),
    };
  }

  private buildRelayUsageWhere(relayTokenIds: string[], startDate?: Date, endDate?: Date) {
    const where: {
      relayTokenId: { in: string[] };
      status: number;
      createTime?: { gte?: Date; lte?: Date };
    } = {
      relayTokenId: { in: relayTokenIds },
      status: RECORD_STATUS.ACTIVE,
    };

    if (startDate || endDate) {
      where.createTime = {};
      if (startDate) where.createTime.gte = startDate;
      if (endDate) where.createTime.lte = endDate;
    }

    return where;
  }

  private async buildBillingAmountMap(
    usageIds: string[],
  ): Promise<Map<string, { chargedAmount: number; coveredAmount: number }>> {
    if (usageIds.length === 0) return new Map();

    const coveredAmountByUsageId = new Map<string, number>();
    const chargedAmountByUsageId = new Map<string, number>();

    for (const usageIdChunk of this.chunkValues(usageIds, RelayUsageRepository.BILLING_QUERY_CHUNK_SIZE)) {
      const [apiUsageGroups, monthlyPassGroups] = await Promise.all([
        prisma.balanceTransaction.groupBy({
          by: ["relatedId"],
          where: {
            status: RECORD_STATUS.ACTIVE,
            relatedId: { in: usageIdChunk },
            type: "api_usage",
          },
          _sum: {
            amount: true,
          },
        }),
        prisma.monthlyPassUsage.groupBy({
          by: ["relayUsageId"],
          where: {
            status: RECORD_STATUS.ACTIVE,
            relayUsageId: { in: usageIdChunk },
          },
          _sum: {
            coveredAmount: true,
          },
        }),
      ]);

      for (const item of monthlyPassGroups) {
        if (!item.relayUsageId) continue;
        coveredAmountByUsageId.set(
          item.relayUsageId,
          (coveredAmountByUsageId.get(item.relayUsageId) || 0) + Number(item._sum.coveredAmount || 0),
        );
      }

      for (const transaction of apiUsageGroups) {
        const usageId = transaction.relatedId;
        if (!usageId) continue;

        chargedAmountByUsageId.set(
          usageId,
          (chargedAmountByUsageId.get(usageId) || 0) + Math.max(0, -Number(transaction._sum.amount || 0)),
        );
      }
    }

    const fallbackUsageIds = usageIds.filter((usageId) => !coveredAmountByUsageId.has(usageId));
    const fallbackCoveredAmountByUsageId = await this.buildLegacyCoveredAmountFallbackMap(fallbackUsageIds);

    const billingMap = new Map<string, { chargedAmount: number; coveredAmount: number }>();
    for (const usageId of usageIds) {
      const coveredAmount = coveredAmountByUsageId.has(usageId)
        ? coveredAmountByUsageId.get(usageId) || 0
        : fallbackCoveredAmountByUsageId.get(usageId) || 0;

      billingMap.set(usageId, {
        chargedAmount: chargedAmountByUsageId.get(usageId) || 0,
        coveredAmount,
      });
    }

    return billingMap;
  }

  private async buildLegacyCoveredAmountFallbackMap(usageIds: string[]): Promise<Map<string, number>> {
    if (usageIds.length === 0) return new Map();

    const fallbackCoveredAmountByUsageId = new Map<string, number>();

    for (const usageIdChunk of this.chunkValues(usageIds, RelayUsageRepository.BILLING_QUERY_CHUNK_SIZE)) {
      const transactions = await prisma.balanceTransaction.findMany({
        where: {
          status: RECORD_STATUS.ACTIVE,
          relatedId: { in: usageIdChunk },
          type: "monthly_pass_coverage",
        },
        select: {
          relatedId: true,
          description: true,
        },
      });

      for (const transaction of transactions) {
        const usageId = transaction.relatedId;
        if (!usageId) continue;

        fallbackCoveredAmountByUsageId.set(
          usageId,
          (fallbackCoveredAmountByUsageId.get(usageId) || 0) +
            extractLegacyMonthlyPassCoveredAmount(transaction.description),
        );
      }
    }

    return fallbackCoveredAmountByUsageId;
  }

  private chunkValues<T>(values: T[], chunkSize: number): T[][] {
    if (values.length === 0) return [];

    const chunks: T[][] = [];
    for (let index = 0; index < values.length; index += chunkSize) chunks.push(values.slice(index, index + chunkSize));

    return chunks;
  }
}
