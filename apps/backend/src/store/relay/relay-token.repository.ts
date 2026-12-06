import { RelayTokenUpdateRepository } from "./relay-token-update.repository";
import { RelayTokenCreateRepository } from "./relay-token-create.repository";
import { RELAY_COMPOSITION_POLICY, compositionError } from "@/util/relay/relay-composition.util";
import { RelayToken, Prisma } from "@prisma/client";
import { prisma } from "@/config/database";
import type {
  RelayChannelConfigUsageUpdateInput,
  RelayChannelSwitchLogInput,
  RelayFailoverConfigInput,
  RelayTokenChannelConfigInput,
  RelayTokenCreateInput,
  RelayExecutionToken,
  RelayProxyTokenIdentity,
  RelayTokenPageResult,
  RelayTokenQuotaWindowInput,
  RelayTokenStore,
  RelayTokenTransactionClient,
  RelayTokenUsageSummaryTarget,
  RelayTokenUpdateInput,
} from "./relay-token.store";
import type { RelayTokenWithRelations } from "./relay-token.store";
import { MANAGED_STATUS } from "@/constant/status";
import type { ContentSafetyPolicyOverride } from "@quyan/shared";
import {
  findUniquePlaintextCredential,
  plaintextCredentialValues,
  relayCredentialWhere,
} from "../plaintext-credential";
import { relayCredentialOccupied } from "./relay-credential-admission";
import { ConflictError } from "@/util/errors";

export type { RelayTokenWithRelations } from "./relay-token.store";
export type RelayTokenWithChannel = RelayTokenWithRelations;

const visibleRelayTokenStatuses = [MANAGED_STATUS.DISABLED, MANAGED_STATUS.ENABLED] as const;

const relayTokenInclude = {
  memberTokenConfigs: {
    include: { memberToken: { select: { id: true, name: true, routingMode: true, status: true, expiresAt: true } } },
    orderBy: { priority: "asc" },
  },
  user: true,
  channel: {
    include: {
      poolMembers: {
        include: { memberChannel: true },
        orderBy: { priority: "asc" },
      },
    },
  },
  automaticProxyPoolChannel: {
    include: { poolMembers: { include: { memberChannel: true }, orderBy: { priority: "asc" } } },
  },
  failoverConfig: true,
  channelConfigs: {
    include: {
      channel: {
        include: {
          poolMembers: {
            include: { memberChannel: true },
            orderBy: { priority: "asc" },
          },
        },
      },
    },
    orderBy: { priority: "asc" },
  },
  quotaWindows: {
    orderBy: [{ quotaWindowHours: "asc" }, { createTime: "asc" }],
  },
} satisfies Prisma.RelayTokenInclude;

const relayTokenUsageSummarySelect = {
  id: true,
  userId: true,
  user: {
    select: {
      id: true,
      username: true,
      name: true,
    },
  },
  name: true,
  quotaLimit: true,
  usedQuota: true,
  requestCount: true,
  totalTokens: true,
  lastUsedAt: true,
} satisfies Prisma.RelayTokenSelect;

export class RelayTokenRepository implements RelayTokenStore {
  private static instance: RelayTokenRepository;

  public static getInstance(): RelayTokenRepository {
    if (!RelayTokenRepository.instance) RelayTokenRepository.instance = new RelayTokenRepository();

    return RelayTokenRepository.instance;
  }

  async withTransaction<T>(callback: (tx: RelayTokenTransactionClient) => Promise<T>): Promise<T> {
    return prisma.$transaction((tx) => callback(tx as RelayTokenTransactionClient));
  }

  async withSerializableTransaction<T>(callback: (tx: RelayTokenTransactionClient) => Promise<T>): Promise<T> {
    return prisma.$transaction((tx) => callback(tx as RelayTokenTransactionClient), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  }

  async create(data: RelayTokenCreateInput, tx?: RelayTokenTransactionClient): Promise<RelayTokenWithRelations> {
    if (!tx) return this.withSerializableTransaction((client) => this.create(data, client));
    if (await relayCredentialOccupied(tx, data.token))
      throw new ConflictError("Relay token unavailable", undefined, { messageKey: "errors.conflict" });
    const id = await RelayTokenCreateRepository.getInstance().apply(tx, data);
    // Preserve the legacy rich response inside the caller's rollback boundary.
    // Native IAM callers use the writer directly and separately authorize their response projection.
    return tx.relayToken.findUniqueOrThrow({ where: { id }, include: relayTokenInclude });
  }

  async loadCompositionSnapshot(rootId: string): Promise<Map<string, RelayTokenWithRelations>> {
    return prisma.$transaction(async (tx) => {
      const snapshot = new Map<string, RelayTokenWithRelations>();
      let pending = [rootId];
      for (let depth = 0; pending.length; depth++) {
        if (depth > RELAY_COMPOSITION_POLICY.maxDepth) throw compositionError("depth");
        const tokens = await tx.relayToken.findMany({ where: { id: { in: pending } }, include: relayTokenInclude });
        pending = [];
        for (const token of tokens) {
          snapshot.set(token.id, token);
          if (
            token.routingMode === "composite" &&
            token.status === 1 &&
            (!token.expiresAt || token.expiresAt >= new Date())
          )
            for (const member of token.memberTokenConfigs)
              if (member.enabled && !snapshot.has(member.tokenId)) pending.push(member.tokenId);
        }
        pending = [...new Set(pending)];
        if (
          snapshot.size + pending.length >
          1 + RELAY_COMPOSITION_POLICY.maxDepth * RELAY_COMPOSITION_POLICY.maxLeafPaths
        )
          throw compositionError("size");
      }
      return snapshot;
    });
  }

  async findByToken(token: string): Promise<RelayTokenWithRelations | null> {
    const values = plaintextCredentialValues(token, "relayToken");
    if (!values.length) return null;
    const rows = await prisma.relayToken.findMany({
      where: relayCredentialWhere(values),
      include: relayTokenInclude,
    });
    return findUniquePlaintextCredential(rows, values, (row) => [row.token, row.legacyToken]);
  }

  async findProxyIdentityByToken(token: string): Promise<RelayProxyTokenIdentity | null> {
    const values = plaintextCredentialValues(token, "relayToken");
    if (!values.length) return null;
    const rows = await prisma.relayToken.findMany({
      where: relayCredentialWhere(values),
      include: { user: { select: { username: true } } },
    });
    return findUniquePlaintextCredential(rows, values, (row) => [row.token, row.legacyToken]);
  }

  async loadProxyRouting(token: RelayProxyTokenIdentity, includeQuotaWindows: boolean): Promise<RelayExecutionToken> {
    const relayTokenId = token.id;
    const [bindings, failoverConfig, quotaWindows] = await Promise.all([
      token.routingMode === "automatic-pool"
        ? []
        : prisma.relayTokenChannelConfig.findMany({
            where: { relayTokenId },
            select: { channelId: true },
            orderBy: { priority: "asc" },
          }),
      prisma.relayTokenFailoverConfig.findUnique({ where: { relayTokenId } }),
      includeQuotaWindows
        ? prisma.relayTokenQuotaWindow.findMany({
            where: { relayTokenId },
            orderBy: [{ quotaWindowHours: "asc" }, { createTime: "asc" }],
          })
        : [],
    ]);
    const singleChannelId =
      token.routingMode === "automatic-pool" ? token.automaticProxyPoolChannelId : token.channelId;
    return {
      ...token,
      failoverConfig,
      quotaWindows,
      // Existing explicit bindings suppress the single-channel fallback, even if none are eligible.
      proxyChannelIds: bindings.length
        ? bindings.map((row) => row.channelId)
        : singleChannelId
          ? [singleChannelId]
          : [],
    };
  }

  async findById(id: string): Promise<RelayToken | null> {
    return prisma.relayToken.findUnique({ where: { id } });
  }

  async isCredentialOccupied(value: string, tx?: RelayTokenTransactionClient): Promise<boolean> {
    return relayCredentialOccupied(tx ?? prisma, value);
  }

  async findByIdWithRelations(id: string): Promise<RelayTokenWithRelations | null> {
    return prisma.relayToken.findUnique({
      where: { id },
      include: relayTokenInclude,
    });
  }

  async findByIdWithChannel(id: string): Promise<RelayTokenWithRelations | null> {
    return this.findByIdWithRelations(id);
  }

  async findByUserId(userId: string): Promise<RelayToken[]> {
    return prisma.relayToken.findMany({
      where: { userId, status: { in: [MANAGED_STATUS.DISABLED, MANAGED_STATUS.ENABLED] } },
      orderBy: { createTime: "desc" },
    });
  }

  async findByUserIdWithRelations(userId: string): Promise<RelayTokenWithRelations[]> {
    return prisma.relayToken.findMany({
      where: { userId, status: { in: [...visibleRelayTokenStatuses] } },
      include: relayTokenInclude,
      orderBy: { createTime: "desc" },
    });
  }

  async findByUserIdWithRelationsByIds(
    userId: string,
    tokenIds: string[],
    statuses: number[] = [...visibleRelayTokenStatuses],
  ): Promise<RelayTokenWithRelations[]> {
    if (tokenIds.length === 0) return [];

    return prisma.relayToken.findMany({
      where: {
        userId,
        id: { in: tokenIds },
        status: { in: statuses },
      },
      include: relayTokenInclude,
    });
  }

  async findPageByUserIdWithRelations(
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<RelayTokenPageResult<RelayTokenWithRelations>> {
    return this.findPageWithRelations(page, pageSize, userId);
  }

  async findPageWithRelations(
    page: number,
    pageSize: number,
    userId?: string,
  ): Promise<RelayTokenPageResult<RelayTokenWithRelations>> {
    const normalizedPage = Math.max(1, Math.trunc(page));
    const normalizedPageSize = Math.min(100, Math.max(1, Math.trunc(pageSize)));
    const where = {
      ...(userId ? { userId } : {}),
      status: { in: [...visibleRelayTokenStatuses] },
    } satisfies Prisma.RelayTokenWhereInput;

    const total = await prisma.relayToken.count({ where });
    const totalPages = total > 0 ? Math.ceil(total / normalizedPageSize) : 1;
    const currentPage = total > 0 ? Math.min(normalizedPage, totalPages) : 1;

    const items = await prisma.relayToken.findMany({
      where,
      include: relayTokenInclude,
      orderBy: { createTime: "desc" },
      skip: (currentPage - 1) * normalizedPageSize,
      take: normalizedPageSize,
    });

    return {
      items,
      total,
      page: currentPage,
      pageSize: normalizedPageSize,
    };
  }

  async findByUserIdWithChannel(userId: string): Promise<RelayTokenWithRelations[]> {
    return this.findByUserIdWithRelations(userId);
  }

  async findUsageSummaryTargetsByUserId(userId: string): Promise<RelayTokenUsageSummaryTarget[]> {
    return this.findUsageSummaryTargets(undefined, userId);
  }

  async findUsageSummaryTargets(tokenIds?: string[], userId?: string): Promise<RelayTokenUsageSummaryTarget[]> {
    return prisma.relayToken.findMany({
      where: {
        ...(userId ? { userId } : {}),
        ...(tokenIds?.length ? { id: { in: tokenIds } } : {}),
        status: { in: [...visibleRelayTokenStatuses] },
      },
      select: relayTokenUsageSummarySelect,
      orderBy: { createTime: "desc" },
    });
  }

  async findUsageSummaryTargetsByIds(userId: string, tokenIds: string[]): Promise<RelayTokenUsageSummaryTarget[]> {
    return this.findUsageSummaryTargets(tokenIds, userId);
  }

  async findWithRelationsByIds(
    tokenIds: string[],
    statuses: number[] = [...visibleRelayTokenStatuses],
    userId?: string,
  ): Promise<RelayTokenWithRelations[]> {
    if (tokenIds.length === 0) return [];

    return prisma.relayToken.findMany({
      where: {
        ...(userId ? { userId } : {}),
        id: { in: tokenIds },
        status: { in: statuses },
      },
      include: relayTokenInclude,
    });
  }

  async countCustomKeyTokensByUserId(userId: string): Promise<number> {
    return prisma.relayToken.count({
      where: {
        userId,
        isCustomKey: true,
        status: { in: [...visibleRelayTokenStatuses] },
      },
    });
  }

  async countCustomKeyTokensCreatedSince(userId: string, since: Date): Promise<number> {
    return prisma.relayToken.count({
      where: {
        userId,
        isCustomKey: true,
        createTime: { gte: since },
      },
    });
  }

  async update(id: string, data: RelayTokenUpdateInput): Promise<RelayToken> {
    const apply = async (tx: RelayTokenTransactionClient) => {
      if (data.token && (await relayCredentialOccupied(tx, data.token)))
        throw new ConflictError("Relay token unavailable", undefined, { messageKey: "errors.conflict" });
      await RelayTokenUpdateRepository.getInstance().apply(tx, id, data);
      return tx.relayToken.findUniqueOrThrow({ where: { id } });
    };
    return data.token ? this.withSerializableTransaction(apply) : this.withTransaction(apply);
  }

  async updateStatus(id: string, status: number): Promise<RelayToken> {
    return prisma.relayToken.update({ where: { id }, data: { status } });
  }

  async updateStatusByIds(userId: string, ids: string[], status: number): Promise<number> {
    return this.updateStatusByIdsForScope(ids, status, userId);
  }

  async updateStatusByIdsForScope(ids: string[], status: number, userId?: string): Promise<number> {
    const result = await prisma.relayToken.updateMany({
      where: {
        ...(userId ? { userId } : {}),
        id: { in: ids },
        status: { in: [...visibleRelayTokenStatuses] },
      },
      data: { status },
    });

    return result.count;
  }

  async updateContentSafetyConfigByIdsForScope(
    ids: string[],
    config: ContentSafetyPolicyOverride | null,
    userId?: string,
  ): Promise<number> {
    const result = await prisma.relayToken.updateMany({
      where: {
        ...(userId ? { userId } : {}),
        id: { in: ids },
        status: { in: [...visibleRelayTokenStatuses] },
      },
      data: {
        contentSafetyConfig: config === null ? Prisma.DbNull : (config as unknown as Prisma.InputJsonValue),
      },
    });
    return result.count;
  }

  async replaceChannelConfigs(
    relayTokenId: string,
    channelId: string | null,
    configs: RelayTokenChannelConfigInput[],
    tx?: RelayTokenTransactionClient,
  ): Promise<void> {
    if (tx) {
      await RelayTokenUpdateRepository.getInstance().channels(tx, relayTokenId, channelId, configs);
      return;
    }

    await prisma.$transaction(async (tx) => {
      await RelayTokenUpdateRepository.getInstance().channels(tx, relayTokenId, channelId, configs);
    });
  }

  async replaceQuotaWindows(relayTokenId: string, quotaWindows: RelayTokenQuotaWindowInput[]): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await RelayTokenUpdateRepository.getInstance().quotaWindows(tx, relayTokenId, quotaWindows);
    });
  }

  async updateFailoverConfig(relayTokenId: string, failoverConfig: RelayFailoverConfigInput) {
    return RelayTokenUpdateRepository.getInstance().failover(prisma, relayTokenId, failoverConfig);
  }

  async updateChannelConfigUsage(data: RelayChannelConfigUsageUpdateInput) {
    const usedAt = data.usedAt || new Date();

    return prisma.relayTokenChannelConfig.upsert({
      where: {
        relayTokenId_channelId: {
          relayTokenId: data.relayTokenId,
          channelId: data.channelId,
        },
      },
      create: {
        relayTokenId: data.relayTokenId,
        channelId: data.channelId,
        priority: 0,
        lastUsedAt: usedAt,
        successCount: data.success ? 1 : 0,
        failureCount: data.success ? 0 : 1,
        lastSuccessAt: data.success ? usedAt : undefined,
        lastFailureAt: data.success ? undefined : usedAt,
      },
      update: {
        lastUsedAt: usedAt,
        ...(data.success
          ? { successCount: { increment: 1 }, lastSuccessAt: usedAt }
          : { failureCount: { increment: 1 }, lastFailureAt: usedAt }),
      },
    });
  }

  async createSwitchLog(data: RelayChannelSwitchLogInput) {
    return prisma.relayChannelSwitchLog.create({
      data: {
        relayTokenId: data.relayTokenId,
        fromChannelId: data.fromChannelId,
        fromDisplayChannelId: data.fromDisplayChannelId || null,
        fromDisplayChannelName: data.fromDisplayChannelName || null,
        toChannelId: data.toChannelId,
        toDisplayChannelId: data.toDisplayChannelId || null,
        toDisplayChannelName: data.toDisplayChannelName || null,
        triggerStatusCode: data.triggerStatusCode,
        triggerError: data.triggerError,
        attemptNumber: data.attemptNumber,
        requestPath: data.requestPath,
        method: data.method,
        modelName: data.modelName,
      },
    });
  }

  async listSwitchLogs(relayTokenId: string, limit: number = 50) {
    return prisma.relayChannelSwitchLog.findMany({
      where: { relayTokenId },
      orderBy: { createTime: "desc" },
      take: limit,
    });
  }

  async delete(id: string): Promise<RelayToken> {
    return prisma.relayToken.update({ where: { id }, data: { status: MANAGED_STATUS.DELETED } });
  }

  async deleteByIds(userId: string, ids: string[]): Promise<number> {
    return this.deleteByIdsForScope(ids, userId);
  }

  async deleteByIdsForScope(ids: string[], userId?: string): Promise<number> {
    const result = await prisma.relayToken.updateMany({
      where: { ...(userId ? { userId } : {}), id: { in: ids }, status: { in: [...visibleRelayTokenStatuses] } },
      data: { status: MANAGED_STATUS.DELETED },
    });
    return result.count;
  }
}
