import { afterRelayCatalogWrite } from "./relay-catalog-graph-cache";
import { prisma } from "@/config/database";
import { RELAY_CHANNEL_STATUS, VISIBLE_RELAY_CHANNEL_STATUSES } from "@/constant/relay-channel";
import type { RelayChannel, Prisma } from "@prisma/client";
import type {
  ActiveRelayRoutingSources,
  RelayChannelManagementQuery,
  RelayChannelMemberInput,
  RelayChannelStore,
  RelayChannelTransactionClient,
} from "./relay-channel.store";

export const relayChannelManagementSelect = {
  id: true,
  name: true,
  submittedByUserId: true,
  submittedBy: { select: { username: true } },
  status: true,
  providerServiceEnabled: true,
  channelType: true,
  routingStrategy: true,
  visibilityMode: true,
  multiplier: true,
  updateTime: true,
  pooledParentId: true,
  pooledParent: { select: { name: true } },
  poolMembers: { select: { memberChannelId: true } },
  pooledChildren: { select: { id: true } },
  submissionStatus: true,
  providers: { where: { status: 1 }, select: { commissionPercent: true } },
} satisfies Prisma.RelayChannelSelect;

const activeRelayChannelWhere = { status: RELAY_CHANNEL_STATUS.ENABLED, providerServiceEnabled: true } as const;

const relayChannelInclude = {
  poolMembers: {
    include: { memberChannel: true },
    orderBy: { priority: "asc" },
  },
  pooledParent: true,
  pooledChildren: {
    orderBy: { pooledPriority: "asc" },
  },
  submittedBy: { select: { username: true } },
  providers: {
    where: { status: 1 },
    include: { user: { select: { username: true } } },
    orderBy: { createTime: "asc" },
  },
} satisfies Prisma.RelayChannelInclude;

export class RelayChannelRepository implements RelayChannelStore {
  private static instance: RelayChannelRepository;

  public static getInstance(): RelayChannelRepository {
    if (!RelayChannelRepository.instance) RelayChannelRepository.instance = new RelayChannelRepository();

    return RelayChannelRepository.instance;
  }

  async withTransaction<T>(callback: (tx: RelayChannelTransactionClient) => Promise<T>): Promise<T> {
    const committed = prisma.$transaction((tx) => callback(tx as RelayChannelTransactionClient));
    return afterRelayCatalogWrite(committed);
  }

  async findActiveByName(name: string): Promise<RelayChannel | null> {
    return prisma.relayChannel.findFirst({
      where: {
        name,
        status: RELAY_CHANNEL_STATUS.ENABLED,
        providerServiceEnabled: true,
      },
      include: relayChannelInclude,
    });
  }

  async findVisibleByName(name: string): Promise<RelayChannel | null> {
    return prisma.relayChannel.findFirst({
      where: {
        name,
        status: { in: VISIBLE_RELAY_CHANNEL_STATUSES },
      },
      include: relayChannelInclude,
    });
  }

  async listActive(tx?: RelayChannelTransactionClient): Promise<RelayChannel[]> {
    const client = tx ?? prisma;
    return client.relayChannel.findMany({
      where: activeRelayChannelWhere,
      orderBy: { createTime: "desc" },
      include: relayChannelInclude,
    });
  }

  async listActiveRoutingSources(): Promise<ActiveRelayRoutingSources> {
    const [channels, members] = await Promise.all([
      prisma.relayChannel.findMany({ where: activeRelayChannelWhere, orderBy: { createTime: "desc" } }),
      prisma.relayChannelMember.findMany({
        where: { relayChannel: activeRelayChannelWhere },
        select: { relayChannelId: true, memberChannelId: true, priority: true, weight: true, enabled: true },
      }),
    ]);
    return { channels, members };
  }

  async listVisible(tx?: RelayChannelTransactionClient): Promise<RelayChannel[]> {
    const client = tx ?? prisma;
    return client.relayChannel.findMany({
      where: { status: { in: VISIBLE_RELAY_CHANNEL_STATUSES } },
      orderBy: { createTime: "desc" },
      include: relayChannelInclude,
    });
  }

  async findActiveById(id: string): Promise<RelayChannel | null> {
    return prisma.relayChannel.findFirst({
      where: {
        id,
        status: RELAY_CHANNEL_STATUS.ENABLED,
        providerServiceEnabled: true,
      },
      include: relayChannelInclude,
    });
  }

  async findVisibleSelectionMetadataById(id: string) {
    return prisma.relayChannel.findFirst({
      where: { id, status: { in: VISIBLE_RELAY_CHANNEL_STATUSES } },
      select: {
        id: true,
        name: true,
        status: true,
        updateTime: true,
        visibilityMode: true,
        visibilityConfig: true,
        channelType: true,
      },
    });
  }
  async findVisibleById(id: string): Promise<RelayChannel | null> {
    return prisma.relayChannel.findFirst({
      where: {
        id,
        status: { in: VISIBLE_RELAY_CHANNEL_STATUSES },
      },
      include: relayChannelInclude,
    });
  }

  async listActiveByIds(ids: string[], tx?: RelayChannelTransactionClient): Promise<RelayChannel[]> {
    if (ids.length === 0) return [];

    const client = tx ?? prisma;
    return client.relayChannel.findMany({
      where: {
        id: { in: ids },
        status: RELAY_CHANNEL_STATUS.ENABLED,
        providerServiceEnabled: true,
      },
      include: relayChannelInclude,
    });
  }

  async listVisibleByIds(ids: string[], tx?: RelayChannelTransactionClient): Promise<RelayChannel[]> {
    if (ids.length === 0) return [];

    const client = tx ?? prisma;
    return client.relayChannel.findMany({
      where: {
        id: { in: ids },
        status: { in: VISIBLE_RELAY_CHANNEL_STATUSES },
      },
      include: relayChannelInclude,
    });
  }

  async listActiveDirectPooledParentsByMemberChannelId(memberChannelId: string): Promise<RelayChannel[]> {
    return prisma.relayChannel.findMany({
      where: {
        status: RELAY_CHANNEL_STATUS.ENABLED,
        providerServiceEnabled: true,
        channelType: "pooled",
        OR: [
          {
            pooledChildren: {
              some: {
                id: memberChannelId,
                pooledMemberEnabled: true,
                status: RELAY_CHANNEL_STATUS.ENABLED,
                providerServiceEnabled: true,
              },
            },
          },
          {
            poolMembers: {
              some: {
                memberChannelId,
                enabled: true,
                memberChannel: {
                  pooledParentId: null,
                  status: RELAY_CHANNEL_STATUS.ENABLED,
                  providerServiceEnabled: true,
                },
              },
            },
          },
        ],
      },
      orderBy: { id: "asc" },
      include: relayChannelInclude,
    });
  }

  async listManagementPage({ where, page, pageSize }: RelayChannelManagementQuery) {
    const [records, total] = await prisma.$transaction([
      prisma.relayChannel.findMany({
        where,
        orderBy: { createTime: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: relayChannelManagementSelect,
      }),
      prisma.relayChannel.count({ where }),
    ]);

    return { records, total };
  }

  async listManagementRecords(where: Prisma.RelayChannelWhereInput) {
    return prisma.relayChannel.findMany({
      where,
      orderBy: { createTime: "desc" },
      select: relayChannelManagementSelect,
    });
  }

  async listSubmittedByUser(
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<{ records: RelayChannel[]; total: number }> {
    const where = { submittedByUserId: userId, status: { in: VISIBLE_RELAY_CHANNEL_STATUSES } };
    const [records, total] = await prisma.$transaction([
      prisma.relayChannel.findMany({
        where,
        orderBy: { createTime: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: relayChannelInclude,
      }),
      prisma.relayChannel.count({ where }),
    ]);
    return { records, total };
  }

  async create(
    data: Prisma.RelayChannelUncheckedCreateInput,
    tx?: RelayChannelTransactionClient,
  ): Promise<RelayChannel> {
    const client = tx ?? prisma;
    const committed = client.relayChannel.create({
      data,
      include: relayChannelInclude,
    });
    return afterRelayCatalogWrite(committed, !tx);
  }

  async updateById(
    id: string,
    data: Prisma.RelayChannelUncheckedUpdateInput,
    tx?: RelayChannelTransactionClient,
  ): Promise<RelayChannel> {
    const client = tx ?? prisma;
    const committed = client.relayChannel.update({
      where: { id },
      data,
      include: relayChannelInclude,
    });
    return afterRelayCatalogWrite(committed, !tx);
  }

  async updateStatusByIds(ids: string[], status: number): Promise<number> {
    if (ids.length === 0) return 0;

    const result = await afterRelayCatalogWrite(
      prisma.relayChannel.updateMany({
        where: {
          id: { in: ids },
          status: { in: VISIBLE_RELAY_CHANNEL_STATUSES },
        },
        data: { status },
      }),
    );

    return result.count;
  }

  async countDirectBusinessReferences(id: string, tx: Prisma.TransactionClient = prisma): Promise<number> {
    const [primaryTokenCount, channelConfigTokenCount, ojApiKeyCount, monthlyPassTemplates] = await Promise.all([
      tx.relayToken.count({ where: { channelId: id } }),
      tx.relayTokenChannelConfig.count({ where: { channelId: id } }),
      tx.oJAPIKey.count({ where: { channelId: id, status: 1 } }),
      tx.monthlyPassTemplate.findMany({
        where: { status: { not: -1 }, allowedChannels: { not: null } },
        select: { allowedChannels: true },
      }),
    ]);

    const monthlyPassReferenceCount = monthlyPassTemplates.filter((template) => {
      try {
        const allowedChannels = JSON.parse(template.allowedChannels || "[]");
        return Array.isArray(allowedChannels) && allowedChannels.includes(id);
      } catch {
        return false;
      }
    }).length;

    return primaryTokenCount + channelConfigTokenCount + ojApiKeyCount + monthlyPassReferenceCount;
  }

  async softDeleteAndUnassignTokens(id: string): Promise<void> {
    const committed = prisma.$transaction(async (tx) => {
      await tx.relayToken.updateMany({
        where: { channelId: id },
        data: { channelId: null },
      });

      await tx.relayToken.updateMany({
        where: { automaticProxyPoolChannelId: id },
        data: { automaticProxyPoolChannelId: null, routingMode: "ordered" },
      });

      await tx.relayTokenChannelConfig.deleteMany({ where: { channelId: id } });

      await tx.relayChannelMember.deleteMany({
        where: { relayChannelId: id },
      });

      await tx.relayChannelMember.deleteMany({
        where: { memberChannelId: id },
      });

      await tx.relayChannelChangeRequest.updateMany({
        where: { relayChannelId: id, status: 1 },
        data: { status: -1 },
      });

      await tx.relayChannel.update({
        where: { id },
        data: { status: RELAY_CHANNEL_STATUS.DELETED },
      });
    });
    await afterRelayCatalogWrite(committed);
  }

  async softDeleteAndUnassignTokensByIds(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;

    const committed = prisma.$transaction(async (tx) => {
      await tx.relayToken.updateMany({
        where: { channelId: { in: ids } },
        data: { channelId: null },
      });

      await tx.relayToken.updateMany({
        where: { automaticProxyPoolChannelId: { in: ids } },
        data: { automaticProxyPoolChannelId: null, routingMode: "ordered" },
      });

      await tx.relayTokenChannelConfig.deleteMany({ where: { channelId: { in: ids } } });

      await tx.relayChannelMember.deleteMany({
        where: {
          OR: [{ relayChannelId: { in: ids } }, { memberChannelId: { in: ids } }],
        },
      });

      const result = await tx.relayChannel.updateMany({
        where: {
          id: { in: ids },
          status: { in: VISIBLE_RELAY_CHANNEL_STATUSES },
        },
        data: { status: RELAY_CHANNEL_STATUS.DELETED },
      });

      return result.count;
    });
    return afterRelayCatalogWrite(committed);
  }

  async replaceMembersByChannelId(
    relayChannelId: string,
    members: RelayChannelMemberInput[],
    tx?: RelayChannelTransactionClient,
  ): Promise<void> {
    if (!tx)
      return this.withTransaction((transaction) =>
        this.replaceMembersByChannelId(relayChannelId, members, transaction),
      );
    const client = tx ?? prisma;

    await client.relayChannelMember.deleteMany({
      where: { relayChannelId },
    });

    if (members.length === 0) return;

    await client.relayChannelMember.createMany({
      data: members.map((member) => ({
        relayChannelId,
        memberChannelId: member.memberChannelId,
        priority: member.priority,
        weight: member.weight ?? 1,
        enabled: member.enabled ?? true,
      })),
    });
  }

  async deleteMembersByChannelId(relayChannelId: string, tx?: RelayChannelTransactionClient): Promise<void> {
    const client = tx ?? prisma;
    const committed = client.relayChannelMember.deleteMany({
      where: { relayChannelId },
    });
    await afterRelayCatalogWrite(committed, !tx);
  }

  async replaceProvidersByChannelId(
    relayChannelId: string,
    providers: Array<{
      userId: string;
      commissionPercent: number;
      settlementMode: string;
      settlementIntervalDays?: number;
      settlementTime?: string;
      nextSettlementAt?: Date | null;
    }>,
    tx?: RelayChannelTransactionClient,
  ): Promise<void> {
    const client = tx ?? prisma;
    const userIds = providers.map((provider) => provider.userId);
    await client.relayChannelProvider.updateMany({
      where: { relayChannelId, status: 1, ...(userIds.length ? { userId: { notIn: userIds } } : {}) },
      data: { status: 0 },
    });
    for (const provider of providers)
      await client.relayChannelProvider.upsert({
        where: { relayChannelId_userId: { relayChannelId, userId: provider.userId } },
        create: {
          relayChannelId,
          userId: provider.userId,
          commissionPercent: provider.commissionPercent,
          settlementMode: provider.settlementMode,
          settlementIntervalDays: provider.settlementIntervalDays ?? null,
          settlementTime: provider.settlementTime ?? null,
          nextSettlementAt: provider.nextSettlementAt ?? null,
        },
        update: {
          status: 1,
          commissionPercent: provider.commissionPercent,
          settlementMode: provider.settlementMode,
          settlementIntervalDays: provider.settlementIntervalDays ?? null,
          settlementTime: provider.settlementTime ?? null,
          nextSettlementAt: provider.nextSettlementAt ?? null,
        },
      });
  }
}
