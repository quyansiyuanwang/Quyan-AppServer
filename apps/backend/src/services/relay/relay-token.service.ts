import {
  projectRelayTokenConfiguration,
  type RelayTokenConfigurationProjectionSource,
} from "./relay-token-configuration-projection";
import { relayTokenCopyNames } from "@/util/relay/relay-token-name.util";
import { RelayTokenCreateIamService } from "./relay-token-create-iam.service";
import { prepareRelayTokenCreate } from "./relay-token-create-preparation";
import {
  prepareRelayTokenModelMapping,
  prepareRelayTokenUpdate,
  validateRelayTokenSavedModelMappingScope,
} from "./relay-token-update-preparation";
import { RelayTokenCapabilityReadService } from "./relay-token-capability-read.service";
import { RelayTokenCompositionReadService } from "./relay-token-composition-read.service";
import { RelayModelCatalogReadIamService } from "./relay-model-catalog-read-iam.service";
import { relayModelCatalogArn } from "@/iam/resources/relay-model-catalog-resources";
import { PlatformRelayRequestReadIamService } from "./platform-relay-request-read-iam.service";
import type { RelayRequestReadQuery } from "@/store/relay/platform-relay-request-read.repository";
import { relayTokenSwitchLogsQuerySchema } from "@/api/schema/relay/relay.schema";
import { RelayTokenInspectionRepository } from "@/store/relay/relay-token-inspection.repository";
import { RelayTokenLifecycleIamService } from "./relay-token-lifecycle-iam.service";
import { generateRelayTokenValue } from "@/util/relay/relay-token-credential.util";
import { RelayTokenInspectionIamService } from "./relay-token-inspection-iam.service";
import { RelayTokenBatchUpdateIamService } from "./relay-token-batch-update-iam.service";
import { RelayTokenDeleteIamService } from "./relay-token-delete-iam.service";
import { env } from "@/config/env";
import type { RelayTokenReadRecord } from "@/store/relay/relay-token-read.repository";
import { RelayTokenReadIamService } from "./relay-token-read-iam.service";
import type { TypedRequest } from "@/types/express";
import type { RelayCompositionPreviewDto, RelayCompositionPreviewRequest } from "@/api/dto/relay/relay.dto";
import { validateRelayComposition } from "@/util/relay/relay-composition.util";
import { RelayCompositionRepository } from "@/store/relay/relay-composition.repository";
import { RELAY_COMPOSITION_POLICY, compositionError } from "@/util/relay/relay-composition.util";
import { DistributedLockService } from "@/services/infrastructure/distributed-lock.service";
import type { RelayCompositionCandidatesDto } from "@/api/dto/relay/relay.dto";
import { setAIRequestLogContext, getAIRequestLogContext } from "@/util/ai-request-log-context";
import { RelayTokenRepository } from "@/store/relay/relay-token.repository";
import { RelayUsageRepository } from "@/store/relay/relay-usage.repository";
import { ModelPricingRepository } from "@/store/relay/model-pricing.repository";
import type { RelayTokenStore } from "@/store/relay/relay-token.store";
import type { RelayTokenCreateInput } from "@/store/relay/relay-token.store";
import { createId } from "@paralleldrive/cuid2";
import type { RelayTokenUsageAggregate, RelayUsageStore } from "@/store/relay/relay-usage.store";
import type { ModelPricingStore } from "@/store/relay/model-pricing.store";
import {
  BatchDeleteRelayTokensRequest,
  BatchRelayTokensResultDto,
  BatchSetRelayTokenStatusRequest,
  BatchRelayTokenContentSafetyRequest,
  CreateRelayTokenDto,
  DuplicateRelayTokenRequest,
  ExportRelayTokensRequest,
  ImportRelayTokensRequest,
  ImportRelayTokensResponse,
  RelayChannelSwitchLogDto,
  RelayTokenCurrentQuotaDto,
  RelayTokenCurrentQuotaQueryDto,
  RelayTokenExportItemDto,
  RelayTokenExportResponse,
  RelayTokenImportItemDto,
  RelayTokenQuotaUnit,
  UpdateRelayTokenDto,
  UpdateRelayTokenChannelDto,
  RelayTokenDto,
  RelayTokenPageDto,
  RelayTokenQuotaWindowDto,
  RelayTokenQuotaWindowInputDto,
  RelayTokenUsageDetailDto,
  RelayTokenUsageSummaryBatchDto,
  RelayTokenUsageSummaryDto,
  RelayUsageStatsDto,
  RelayAvailableModelsMapDto,
  RelayTokenSwitchLogsDto,
  RelayTokenAvailableModelsDto,
  RelayRequestDiagnosticsPageDto,
  RelayRequestRouteTraceDto,
} from "@/api/dto/relay/relay.dto";
import { NotFoundError, BadRequestError, ForbiddenError } from "@/util/errors";
import { resolveModelId } from "@/util/model-resolution.util";
import { normalizeRetryStatusRules } from "@/util/relay";
import BusinessLogService from "@/services/system/businesslog.service";
import { OperationCategory, OperationType } from "@/constant/operation-type";
import { buildBusinessLogRequestContext } from "@/util/business-log-context";
import type { Request } from "express";
import { isValidCredential, toCanonicalCredential } from "@quyan/shared";
import { plaintextCredentialValues } from "@/store/plaintext-credential";
import type { RelayChannel } from "@prisma/client";
import { maskSensitiveData } from "@/util/mask-sensitive-data";
import { MANAGED_STATUS } from "@/constant/status";
import { RelayChannelRepository } from "@/store/relay/relay-channel.repository";
import type { RelayChannelStore } from "@/store/relay/relay-channel.store";
import type {
  RelayTokenTransactionClient,
  RelayTokenUsageSummaryTarget,
  RelayTokenWithRelations,
  RelayExecutionToken,
  RelayProxyTokenIdentity,
} from "@/store/relay/relay-token.store";
import { RelayProxyService } from "@/services/relay/relay-proxy.service";
import { BalanceRepository } from "@/store/billing/balance.repository";
import type { BalanceStore } from "@/store/billing/balance.store";
import { MONTHLY_PASS_QUOTA_WINDOW_MS } from "@/constant/monthly-pass";
import {
  getMonthlyPassQuotaValidationError,
  getMonthlyPassQuotaWindowHoursValidationError,
  isMonthlyPassIntegerQuotaUnit,
} from "@/util/monthly-pass-validation.util";
import { extractClientIp } from "@/util/ip-extractor";
import {
  isIpWhitelisted,
  isValidIpWhitelistEntry,
  normalizeIpWhitelistEntries,
  splitIpWhitelistEntries,
} from "@/util/ip-whitelist.util";
import { ConfigService } from "@/services/system/config.service";
import { PermissionService } from "@/services/users/permission.service";
import { Permission } from "@/constant/permission";
import { RateLimiterService } from "@/services/infrastructure/rate-limiter.service";
import { backendI18n } from "@/locales";
import { RelayChannelService } from "@/services/relay/relay-channel.service";
import { ContentSafetyService } from "@/services/system/content-safety.service";
import type {
  ContentSafetyPolicyOverride,
  RelayRequestFormatTransform,
  RelayTokenModelMappingRule,
} from "@quyan/shared";
import {
  DEFAULT_RELAY_TOKEN_NORMALIZER_CONFIG,
  normalizeRelayTokenNormalizerConfig,
} from "@/util/anthropic-token-normalizer.util";

const round4 = (value: number): number => Math.round(value * 10000) / 10000;
const trimTrailingZeros = (value: number): string => String(value).replace(/\.0+$|(\.\d*?[1-9])0+$/, "$1");
const RELAY_TOKEN_QUOTA_COMPARE_EPSILON = 1e-8;
const DEFAULT_DAILY_RESET_TIMEZONE_OFFSET_MINUTES = 0;

const normalizeRequestFormatTransforms = (value: unknown): RelayRequestFormatTransform[] | null => {
  if (value == null) return value === null ? null : [];
  if (!Array.isArray(value))
    throw new BadRequestError("requestFormatTransforms must be an array", undefined, {
      messageKey: "relayToken.formatTransformsMustBeArray",
    });
  const seen = new Set<string>();
  if (value.length > 3)
    throw new BadRequestError("requestFormatTransforms supports at most 3 rules", undefined, {
      messageKey: "relayToken.formatTransformsMaxRules",
    });
  return value.map((item) => {
    const rule = item as Partial<RelayRequestFormatTransform>;
    if (
      !["openai-chat-completions", "openai-responses", "anthropic"].includes(String(rule.sourceFormat)) ||
      !["openai-chat-completions", "openai-responses", "anthropic"].includes(String(rule.targetFormat))
    )
      throw new BadRequestError("Unsupported request format transform", undefined, {
        messageKey: "relayToken.formatTransformUnsupported",
      });
    if (rule.sourceFormat === rule.targetFormat)
      throw new BadRequestError("Transform source and target must differ", undefined, {
        messageKey: "relayToken.formatTransformSameSourceTarget",
      });
    if (seen.has(String(rule.sourceFormat)))
      throw new BadRequestError("Transform source formats must be unique", undefined, {
        messageKey: "relayToken.formatTransformSourceUnique",
      });
    seen.add(String(rule.sourceFormat));
    return { sourceFormat: rule.sourceFormat!, targetFormat: rule.targetFormat! };
  });
};

type UsageRangeMode = "lifetime" | "window" | "custom" | "daily-reset";

type UsageSummaryRange = {
  mode: UsageRangeMode;
  label: string;
  startDate?: Date;
  endDate?: Date;
};

const normalizeQuotaUnit = (value?: string | null): RelayTokenQuotaUnit => {
  if (value === "request" || value === "token") return value;
  return "amount";
};

const normalizeQuotaValue = (value: number, unit: RelayTokenQuotaUnit): number => {
  if (isMonthlyPassIntegerQuotaUnit(unit)) return Math.floor(value);
  return round4(value);
};

/**
 * 归一化配额窗口小时数。
 *
 * 校验原因复用 `getMonthlyPassQuotaWindowHoursValidationError`（与月卡共用同一套 key），
 * 不再在本文件维护第二份英文原句（P09d 收敛：原先此处与本文件 `validateQuotaValue` 都是
 * `monthly-pass-validation.util.ts` 的重复实现，且返回英文导致 zh-CN 用户看到英文）。
 */
const normalizeQuotaWindowHours = (value: number): number => {
  if (!Number.isFinite(value))
    throw new BadRequestError("quotaWindowHours must be a finite number", undefined, {
      messageKey: "relayToken.quotaWindowHoursFinite",
    });

  const normalized = round4(Math.max(0, value));
  const issue = getMonthlyPassQuotaWindowHoursValidationError(normalized, { allowExceedMax: false });
  if (issue)
    throw new BadRequestError("quotaWindowHours is out of range", undefined, {
      messageKey: issue.key,
      messageParams: issue.params,
    });

  return normalized;
};

const validateQuotaValue = (fieldName: string, value: number, unit: RelayTokenQuotaUnit): void => {
  const issue = getMonthlyPassQuotaValidationError(fieldName, value, unit);
  if (issue)
    throw new BadRequestError("relay token quota validation failed", undefined, {
      messageKey: issue.key,
      messageParams: issue.params,
    });
};

export class RelayTokenService {
  private static instance?: RelayTokenService;

  public static getInstance(): RelayTokenService {
    return (this.instance ??= new RelayTokenService());
  }

  private static readonly DEFAULT_TOKEN_PAGE = 1;
  private static readonly DEFAULT_TOKEN_PAGE_SIZE = 20;

  constructor(
    private readonly relayTokenRepo: RelayTokenStore = RelayTokenRepository.getInstance(),
    private readonly relayUsageRepo: RelayUsageStore = RelayUsageRepository.getInstance(),
    private readonly modelPricingRepo: ModelPricingStore = ModelPricingRepository.getInstance(),
    private readonly businessLogService: BusinessLogService = BusinessLogService.getInstance(),
    private readonly relayChannelRepo: RelayChannelStore = RelayChannelRepository.getInstance(),
    private readonly relayProxyService: RelayProxyService = RelayProxyService.getInstance(),
    private readonly balanceRepo: BalanceStore = BalanceRepository.getInstance(),
    private readonly configService: ConfigService = ConfigService.getInstance(),
    private readonly permissionService: PermissionService = PermissionService.getInstance(),
    private readonly rateLimiterService: RateLimiterService = RateLimiterService.getInstance(),
    private readonly relayChannelService: RelayChannelService = RelayChannelService.getInstance(),
    private readonly contentSafetyService: ContentSafetyService = ContentSafetyService.getInstance(),
  ) {}

  private withGraphWrite<T>(userId: string, composite: boolean, write: () => Promise<T>): Promise<T> {
    if (!composite) return write();
    return DistributedLockService.getInstance().runWithLock(
      DistributedLockService.buildKey("relay-composition", userId),
      write,
      { failClosed: true },
    );
  }

  async compositionCandidates(
    actorUserId: string,
    page = 1,
    pageSize = 20,
    search = "",
    editingTokenId?: string,
    selectedIds = "",
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayCompositionCandidatesDto> {
    return RelayTokenCompositionReadService.getInstance().candidates(
      actorUserId,
      { page, pageSize, search, editingTokenId, selectedIds, targetUserId },
      request,
      () =>
        this.compositionCandidatesLegacy(
          actorUserId,
          page,
          pageSize,
          search,
          editingTokenId,
          selectedIds,
          targetUserId,
        ),
    );
  }
  private async compositionCandidatesLegacy(
    actorUserId: string,
    page = 1,
    pageSize = 20,
    search = "",
    editingTokenId?: string,
    selectedIds = "",
    targetUserId?: string,
  ): Promise<RelayCompositionCandidatesDto> {
    const userId = await this.resolveManagedUserId(actorUserId, targetUserId);
    if (editingTokenId) await this.getAccessibleToken(editingTokenId, actorUserId, userId);
    const repo = RelayCompositionRepository.getInstance();
    const graph = await repo.getGraph(userId);
    const ancestors = new Set<string>();
    const queue = editingTokenId ? [editingTokenId] : [];
    for (let index = 0; index < queue.length; index++)
      for (const node of graph)
        if (!ancestors.has(node.id) && node.memberTokenConfigs.some((edge) => edge.tokenId === queue[index])) {
          ancestors.add(node.id);
          queue.push(node.id);
        }
    const result = await repo.candidates(userId, page, pageSize, search, selectedIds.split(",").filter(Boolean));
    return {
      ...result,
      limits: {
        maxMembers: RELAY_COMPOSITION_POLICY.maxMembers,
        maxDepth: RELAY_COMPOSITION_POLICY.maxDepth,
        maxLeafPaths: RELAY_COMPOSITION_POLICY.maxLeafPaths,
        retryStatusCodes: [...RELAY_COMPOSITION_POLICY.retryStatusCodes],
      },
      items: result.items.map((item) => ({
        id: item.id,
        name: item.name ?? undefined,
        routingMode: item.routingMode as "ordered" | "automatic-pool" | "composite",
        status: item.status,
        expiresAt: item.expiresAt ?? undefined,
        memberCount: item._count.memberTokenConfigs,
        memberTokenConfigs: item.memberTokenConfigs,
        selectable: item.id !== editingTokenId && !ancestors.has(item.id),
        unavailableReason: item.id === editingTokenId ? "self" : ancestors.has(item.id) ? "cycle" : undefined,
      })),
    };
  }

  async previewComposition(
    actorUserId: string,
    data: RelayCompositionPreviewRequest,
    request?: TypedRequest,
  ): Promise<RelayCompositionPreviewDto> {
    prepareRelayTokenModelMapping(data);
    return RelayTokenCapabilityReadService.getInstance().preview(actorUserId, data, request, () =>
      this.previewCompositionLegacy(actorUserId, data),
    );
  }
  private async previewCompositionLegacy(
    actorUserId: string,
    data: RelayCompositionPreviewRequest,
  ): Promise<RelayCompositionPreviewDto> {
    const userId = await this.resolveManagedUserId(actorUserId, data.targetUserId);
    if (data.editingTokenId) await this.getAccessibleToken(data.editingTokenId, actorUserId, userId);
    if (data.routingMode !== "composite") throw compositionError("mode");
    const id = data.editingTokenId ?? "__composition_preview__";
    const graph = await RelayCompositionRepository.getInstance().getGraph(userId);
    validateRelayComposition([
      ...graph.filter((node) => node.id !== id),
      {
        id,
        userId,
        routingMode: "composite",
        status: 1,
        memberTokenConfigs: data.memberTokenConfigs ?? [],
      },
    ]);
    const snapshot = new Map<string, RelayTokenWithRelations>();
    for (const edge of data.memberTokenConfigs ?? []) {
      const subtree = await this.relayTokenRepo.loadCompositionSnapshot(edge.tokenId);
      for (const [key, value] of subtree) snapshot.set(key, value);
    }
    const sample = snapshot.values().next().value;
    if (!sample) throw compositionError("invalidMember");
    snapshot.set(id, {
      ...sample,
      ...data,
      id,
      userId,
      token: "",
      allowedModels: data.allowedModels ?? null,
      modelMapping: data.modelMapping ?? null,
      modelMappingRules: data.modelMappingRules ?? null,
      requestFormatTransforms: data.requestFormatTransforms ?? null,
      status: 1,
      routingMode: "composite",
      expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      memberTokenConfigs: data.memberTokenConfigs ?? [],
    } as unknown as RelayTokenWithRelations);
    const routes: RelayCompositionPreviewDto["routes"] = [];
    const models: RelayTokenAvailableModelsDto = { openai: [], responses: [], anthropic: [], gemini: [] };
    for (const [protocol, format] of [
      ["openai", "openai-chat-completions"],
      ["responses", "openai-responses"],
      ["anthropic", "anthropic"],
      ["gemini", "gemini"],
    ] as const) {
      const catalog = await this.relayProxyService.getCompositeCatalog(id, format, snapshot);
      models[protocol] = [...new Set(catalog.map((item) => item.model))].sort();
      routes.push(...catalog.map((item) => ({ ...item, protocol })));
    }
    return { models, routes };
  }

  private compositeFailover(memberCount: number) {
    return {
      enabled: true,
      maxRetries: Math.max(0, memberCount - 1),
      retryStatusCodes: [...RELAY_COMPOSITION_POLICY.retryStatusCodes],
      failoverThreshold: 0,
      failbackCooldownMinutes: 0,
    };
  }

  private async resolveManagedUserId(
    actorUserId: string,
    targetUserId?: string,
    permission: Permission = Permission.RELAY_TOKEN_MANAGE_OTHERS_READ,
  ): Promise<string> {
    const normalizedTargetUserId = String(targetUserId || "").trim();
    if (!normalizedTargetUserId || normalizedTargetUserId === actorUserId) return actorUserId;

    const canManageOthers = await this.permissionService.hasPermission(actorUserId, permission);
    if (!canManageOthers)
      throw new ForbiddenError(
        "You do not have permission to manage other users' relay tokens",
        undefined,
        backendI18n.errorOptions("relay.manageOthersPermissionDenied"),
      );

    return normalizedTargetUserId;
  }

  private async canBypassCustomKeyLimits(actorUserId: string, ownerUserId: string): Promise<boolean> {
    if (actorUserId !== ownerUserId) return true;
    return this.permissionService.hasPermission(actorUserId, Permission.RELAY_TOKEN_CUSTOM_KEY_FREE);
  }

  private async checkCustomKeyPermission(actorUserId: string): Promise<void> {
    const hasPermission =
      (await this.permissionService.hasPermission(actorUserId, Permission.RELAY_TOKEN_CUSTOM_KEY)) ||
      (await this.permissionService.hasPermission(actorUserId, Permission.RELAY_TOKEN_CUSTOM_KEY_FREE));
    if (!hasPermission)
      throw new ForbiddenError("You do not have permission to use custom relay keys", undefined, {
        messageKey: "relay.customKeyPermissionDenied",
      });
  }

  private async getAccessibleToken(
    tokenId: string,
    actorUserId: string,
    targetUserId?: string,
    permission: Permission = Permission.RELAY_TOKEN_MANAGE_OTHERS_READ,
  ) {
    const token = await this.relayTokenRepo.findByIdWithRelations(tokenId);
    if (!token) throw new NotFoundError("Relay token not found", undefined, { messageKey: "relayToken.notFound" });

    const managedUserId = await this.resolveManagedUserId(actorUserId, targetUserId ?? token.userId, permission);
    if (token.userId !== managedUserId)
      throw new NotFoundError("Relay token not found", undefined, { messageKey: "relayToken.notFound" });

    return token;
  }

  private normalizeOptionalExpiresAt(value?: string | Date | null): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;

    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

    const normalized = String(value).trim();
    if (!normalized) return null;

    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime()))
      throw new BadRequestError("expiresAt must be a valid datetime", undefined, {
        messageKey: "relayToken.invalidExpiresAt",
      });
    return parsed;
  }

  private async assertCustomKeyLimit(userId: string): Promise<void> {
    const config = await this.configService.getRelayCustomKeyConfig();
    if (!config.enabled)
      throw new ForbiddenError("Custom relay keys are currently disabled", undefined, {
        messageKey: "relay.customKeyDisabled",
      });

    const count = await this.relayTokenRepo.countCustomKeyTokensByUserId(userId);
    if (count >= config.maxTokensPerUser)
      throw new BadRequestError(
        `Custom token limit reached (${config.maxTokensPerUser}). Please delete unused custom tokens first.`,
        undefined,
        { messageKey: "relay.customKeyLimitReached", messageParams: { limit: config.maxTokensPerUser } },
      );
  }

  private async assertCustomKeySetRateLimit(userId: string): Promise<void> {
    const config = await this.configService.getRelayCustomKeyConfig();
    const key = `relay:custom_key:set_rate_limit:${userId}`;
    const windowMs = config.createLimitWindowMinutes * 60 * 1000;

    await this.rateLimiterService.assertBackoffRateLimit(key, {
      windowMs,
      errorMessage: `Custom token creation is too frequent (max ${config.createLimitMaxCount} within ${config.createLimitWindowMinutes} minutes). Please try again later.`,
      messageKey: "relay.customKeyCreateRateLimitReached",
      messageParams: {
        limit: config.createLimitMaxCount,
        windowMinutes: config.createLimitWindowMinutes,
      },
    });

    await this.rateLimiterService.markBackoffRateLimitFailure(key, {
      windowMs,
      maxAttempts: config.createLimitMaxCount,
      baseBackoffMs: windowMs,
    });
  }

  async generateToken(actorUserId: string, data: CreateRelayTokenDto, request?: TypedRequest): Promise<RelayTokenDto> {
    const mode = env.security.iamAuthorizationMode;
    const createData = structuredClone(data);
    const result = await RelayTokenCreateIamService.getInstance().create(
      actorUserId,
      request,
      {
        data: createData,
        normalizers: {
          expiresAt: (value) => this.normalizeOptionalExpiresAt(value),
          quotaWindows: (value) => this.normalizeQuotaWindows(value),
          ipWhitelist: (value) => this.normalizeOptionalIpWhitelist(value),
          requestFormatTransforms: normalizeRequestFormatTransforms,
          normalizerConfig: normalizeRelayTokenNormalizerConfig,
          compositeFailover: (count) => this.compositeFailover(count),
        },
        generatedCredential: () => this.generateRelayTokenValue(),
        customKeyConfig: () => this.configService.getRelayCustomKeyConfig(),
        recordCustomKeyAttempt: (userId) => this.assertCustomKeySetRateLimit(userId),
        withGraphLock: (userId, write) => this.withGraphWrite(userId, true, write),
      },
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      () => this.generateTokenLegacy(actorUserId, createData, request),
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_CREATE,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceId: result.id,
        targetResourceType: "RELAY_TOKEN",
        description: "创建了中转令牌",
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return result;
  }

  private async generateTokenLegacy(
    actorUserId: string,
    data: CreateRelayTokenDto,
    request?: Request,
  ): Promise<RelayTokenDto> {
    const userId = await this.resolveManagedUserId(
      actorUserId,
      data.targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    const prepared = await prepareRelayTokenCreate(userId, data, {
      orderedChannels: (channelId, configs) => this.normalizeChannelConfiguration(actorUserId, channelId, configs),
      automaticPool: async (poolId, blocked) =>
        this.normalizeBlockedAutomaticProxyPoolChannelIds(
          await this.assertAutomaticProxyPool(poolId, actorUserId),
          blocked,
        ),
      customCredential: async (preferred) => {
        await this.checkCustomKeyPermission(actorUserId);
        if (!(await this.canBypassCustomKeyLimits(actorUserId, userId))) {
          await this.assertCustomKeyLimit(userId);
          await this.assertCustomKeySetRateLimit(userId);
        }
        return toCanonicalCredential(await this.resolveImportedTokenValue(preferred), "relayToken");
      },
      generatedCredential: () => this.generateRelayTokenValue(),
      expiresAt: (value) => this.normalizeOptionalExpiresAt(value),
      quotaWindows: (value) => this.normalizeQuotaWindows(value),
      ipWhitelist: (value) => this.normalizeOptionalIpWhitelist(value),
      requestFormatTransforms: normalizeRequestFormatTransforms,
      normalizerConfig: normalizeRelayTokenNormalizerConfig,
      compositeFailover: (count) => this.compositeFailover(count),
    });
    const relayToken = await this.withGraphWrite(userId, prepared.requiresGraphLock, async () => {
      await this.validateNewTokenMappingScope(prepared.create, actorUserId);
      return this.relayTokenRepo.create(prepared.create);
    });

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_CREATE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: userId,
      targetResourceId: relayToken.id,
      targetResourceType: "RELAY_TOKEN",
      description: `创建了中转令牌 '${relayToken.name || relayToken.id}'`,
      changes: maskSensitiveData(data),
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return this.toDto(relayToken);
  }

  async exportTokens(
    body: ExportRelayTokensRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayTokenExportResponse> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenReadIamService.getInstance().read(
      "ExportTokens",
      actorUserId,
      body,
      request,
      async (records) =>
        records.map((row) => {
          if (typeof row.token !== "string" || !row.token)
            throw new ForbiddenError("Token export requires credential disclosure", undefined, {
              messageKey: "permission.insufficientPermission",
            });
          return this.toExportItemDto({ ...row, token: row.token });
        }),
      async () => {
        const result = await this.exportTokensLegacy(body, actorUserId, request);
        return { items: result.tokens, total: result.tokens.length, page: 1, pageSize: result.tokens.length };
      },
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_EXPORT,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: body.targetUserId ?? actorUserId,
        targetResourceType: "RELAY_TOKEN",
        description: `导出了 ${result.items.length} 个中转令牌`,
        metadata: { ids: body.ids, includeDisabled: body.includeDisabled === true, total: result.items.length },
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return { tokens: result.items };
  }
  private async exportTokensLegacy(
    body: ExportRelayTokensRequest,
    actorUserId: string,
    request?: Request,
  ): Promise<RelayTokenExportResponse> {
    const userId = await this.resolveManagedUserId(actorUserId, body.targetUserId);
    const tokens = body.ids?.length
      ? await this.getOrderedTokensByIds(actorUserId, body.ids, body.includeDisabled === true, userId)
      : (await this.relayTokenRepo.findByUserIdWithRelations(userId)).filter(
          (token) => body.includeDisabled === true || token.status === MANAGED_STATUS.ENABLED,
        );

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_EXPORT,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: userId,
      targetResourceType: "RELAY_TOKEN",
      description: `导出了 ${tokens.length} 个中转令牌`,
      metadata: {
        ids: body.ids,
        includeDisabled: body.includeDisabled === true,
        total: tokens.length,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return {
      tokens: tokens.map((token) => this.toExportItemDto(token)),
    };
  }

  async importTokens(
    body: ImportRelayTokensRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<ImportRelayTokensResponse> {
    const mode = env.security.iamAuthorizationMode,
      data = structuredClone(body);
    const tokens = await RelayTokenCreateIamService.getInstance().importTokens(
      actorUserId,
      request,
      {
        data,
        normalizers: {
          expiresAt: (value) => this.normalizeOptionalExpiresAt(value),
          quotaWindows: (value) => this.normalizeQuotaWindows(value),
          ipWhitelist: (value) => this.normalizeOptionalIpWhitelist(value),
          requestFormatTransforms: normalizeRequestFormatTransforms,
          normalizerConfig: normalizeRelayTokenNormalizerConfig,
          compositeFailover: (count) => this.compositeFailover(count),
        },
        generatedCredential: () => this.generateRelayTokenValue(),
        customKeyConfig: () => this.configService.getRelayCustomKeyConfig(),
        recordCustomKeyAttempt: (userId) => this.assertCustomKeySetRateLimit(userId),
        withGraphLock: (userId, write) => this.withGraphWrite(userId, true, write),
      },
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      async () => (await this.importTokensLegacy(data, actorUserId, request)).data,
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_IMPORT,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: data.targetUserId ?? actorUserId,
        targetResourceType: "RELAY_TOKEN",
        description: `导入了 ${tokens.length} 个中转令牌`,
        metadata: { total: data.tokens.length, created: tokens.length },
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return { code: 0, message: "success", total: data.tokens.length, created: tokens.length, data: tokens };
  }

  private async importTokensLegacy(
    body: ImportRelayTokensRequest,
    actorUserId: string,
    request?: Request,
  ): Promise<ImportRelayTokensResponse> {
    const userId = await this.resolveManagedUserId(
      actorUserId,
      body.targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    const createdTokens = await this.withGraphWrite(
      userId,
      body.tokens.some((item) => item.routingMode === "composite"),
      () =>
        this.relayTokenRepo.withSerializableTransaction(async (tx) => {
          const reservedNames = await this.getVisibleNameSet(userId);
          const reservedTokens = new Set<string>();
          const items: RelayTokenDto[] = [];

          for (const item of body.tokens) {
            const preferredName = item.name?.trim();
            const finalName = preferredName
              ? reservedNames.has(preferredName)
                ? this.buildCopyName(preferredName, reservedNames)
                : preferredName
              : undefined;

            if (finalName) reservedNames.add(finalName);

            const created = await this.createTokenFromImportData(
              actorUserId,
              userId,
              {
                ...item,
                name: finalName,
              },
              reservedTokens,
              tx,
            );
            items.push(this.toDto(created));
          }

          return items;
        }),
    );

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_IMPORT,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: userId,
      targetResourceType: "RELAY_TOKEN",
      description: `导入了 ${createdTokens.length} 个中转令牌`,
      metadata: {
        total: body.tokens.length,
        created: createdTokens.length,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return {
      code: 0,
      message: "success",
      created: createdTokens.length,
      total: body.tokens.length,
      data: createdTokens,
    };
  }

  async refreshToken(
    tokenId: string,
    actorUserId: string,
    request?: TypedRequest,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenLifecycleIamService.getInstance().execute(
      "refresh",
      actorUserId,
      tokenId,
      targetUserId,
      request,
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      () => this.refreshTokenLegacy(tokenId, actorUserId, request, targetUserId),
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_REFRESH,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceId: result.id,
        targetResourceType: "RELAY_TOKEN",
        description: "刷新了中转令牌凭据",
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return result;
  }
  private async refreshTokenLegacy(
    tokenId: string,
    actorUserId: string,
    request?: Request,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const token = await this.getAccessibleToken(
      tokenId,
      actorUserId,
      targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );

    const refreshedTokenValue = this.generateRelayTokenValue();
    await this.relayTokenRepo.update(tokenId, {
      token: refreshedTokenValue,
      legacyToken: null,
    });
    const refreshedToken = await this.getTokenLegacy(tokenId, actorUserId, token.userId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_REFRESH,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: token.userId,
      targetResourceId: token.id,
      targetResourceType: "RELAY_TOKEN",
      description: `刷新了中转令牌 '${token.name || token.id}'`,
      changes: maskSensitiveData({
        oldToken: token.token,
        newToken: refreshedTokenValue,
      }),
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return refreshedToken;
  }

  async validateToken(token: string, request?: Request, trustedClientIp?: string) {
    this.assertRelayCredentialFormat(token);
    const relayToken = await this.relayTokenRepo.findByToken(token);
    this.assertRelayTokenAccess(relayToken, request, trustedClientIp);
    return relayToken;
  }

  async validateProxyToken(
    token: string,
    request: Request,
    purpose: "models" | "forward",
    trustedClientIp?: string,
  ): Promise<RelayExecutionToken> {
    this.assertRelayCredentialFormat(token);
    const relayToken = await this.relayTokenRepo.findProxyIdentityByToken(token);
    this.assertRelayTokenAccess(relayToken, request, trustedClientIp);
    // Composite discovery and execution read their own authoritative tree snapshot.
    return relayToken.routingMode === "composite"
      ? { ...relayToken, failoverConfig: null, quotaWindows: [] }
      : this.relayTokenRepo.loadProxyRouting(relayToken, purpose === "forward");
  }

  private assertRelayCredentialFormat(token: string): void {
    if (!isValidCredential(token, "relayToken"))
      throw new NotFoundError("Invalid relay token", undefined, { messageKey: "relayToken.invalid" });
  }

  private assertRelayTokenAccess<T extends RelayProxyTokenIdentity>(
    relayToken: T | null,
    request?: Request,
    trustedClientIp?: string,
  ): asserts relayToken is T {
    if (relayToken && getAIRequestLogContext(request?.res))
      setAIRequestLogContext(request?.res, {
        userId: relayToken.userId,
        username: relayToken.user?.username ?? null,
        relayTokenId: relayToken.id,
        relayTokenName: relayToken.name ?? null,
        authenticationState: "identified",
      });
    if (!relayToken || relayToken.status !== MANAGED_STATUS.ENABLED)
      throw new NotFoundError("Invalid relay token", undefined, { messageKey: "relayToken.invalid" });

    if (relayToken.expiresAt && relayToken.expiresAt < new Date())
      throw new BadRequestError("Relay token expired", undefined, { messageKey: "relayToken.expired" });

    if (relayToken.ipWhitelist) {
      if (!request && !trustedClientIp)
        throw new ForbiddenError("Relay token IP whitelist requires request context", undefined, {
          messageKey: "relayToken.ipWhitelistRequiresContext",
        });

      const clientIp = trustedClientIp || extractClientIp(request!);
      if (!isIpWhitelisted(clientIp, relayToken.ipWhitelist))
        throw new ForbiddenError("Current IP is not allowed for this relay token", undefined, {
          messageKey: "relayToken.ipNotAllowed",
        });
    }

    if (getAIRequestLogContext(request?.res))
      setAIRequestLogContext(request?.res, { authenticationState: "authenticated" });
  }

  async listTokens(
    actorUserId: string,
    page?: number,
    pageSize?: number,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayTokenPageDto> {
    return RelayTokenReadIamService.getInstance().read(
      "ListTokens",
      actorUserId,
      { page, pageSize, targetUserId },
      request,
      async (records) => {
        const usage = await this.buildQuotaWindowUsageMap(records);
        return records.map((row) => this.toDto(row, usage));
      },
      () => this.listTokensLegacy(actorUserId, page, pageSize, targetUserId),
    );
  }
  private async listTokensLegacy(
    actorUserId: string,
    page?: number,
    pageSize?: number,
    targetUserId?: string,
  ): Promise<RelayTokenPageDto> {
    const userId = await this.resolveManagedUserId(actorUserId, targetUserId);
    const result = await this.relayTokenRepo.findPageWithRelations(
      page ?? RelayTokenService.DEFAULT_TOKEN_PAGE,
      pageSize ?? RelayTokenService.DEFAULT_TOKEN_PAGE_SIZE,
      userId,
    );
    const quotaWindowUsageMap = await this.buildQuotaWindowUsageMap(result.items);

    return {
      items: result.items.map((item) => this.toDto(item, quotaWindowUsageMap)),
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    };
  }

  async getToken(
    tokenId: string,
    actorUserId: string,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayTokenDto> {
    const result = await RelayTokenReadIamService.getInstance().read(
      "GetToken",
      actorUserId,
      { id: tokenId, targetUserId },
      request,
      async (records) => {
        const usage = await this.buildQuotaWindowUsageMap(records);
        return records.map((row) => this.toDto(row, usage));
      },
      async () => ({
        items: [await this.getTokenLegacy(tokenId, actorUserId, targetUserId)],
        total: 1,
        page: 1,
        pageSize: 1,
      }),
    );
    return result.items[0]!;
  }
  // Unmigrated mutation responses retain their existing authorization boundary.
  // Public GET/list must use the IAM reader; migrate these callers with their atomic writes.
  private async getTokenLegacy(tokenId: string, actorUserId: string, targetUserId?: string): Promise<RelayTokenDto> {
    const token = await this.getAccessibleToken(tokenId, actorUserId, targetUserId);

    const quotaWindowUsageMap = await this.buildQuotaWindowUsageMap([token]);
    return this.toDto(token, quotaWindowUsageMap);
  }

  async revokeToken(
    tokenId: string,
    actorUserId: string,
    request?: TypedRequest,
    targetUserId?: string,
  ): Promise<void> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenDeleteIamService.getInstance().remove(
      actorUserId,
      { ids: [tokenId], targetUserId },
      request,
      true,
      async () => {
        await this.revokeTokenLegacy(tokenId, actorUserId, request, targetUserId);
        return { total: 1, affected: 1 };
      },
    );
    if (mode === "enforce") await this.logNativeTokenDeletion(actorUserId, [tokenId], result, request, true);
  }
  private async revokeTokenLegacy(
    tokenId: string,
    actorUserId: string,
    request?: Request,
    targetUserId?: string,
  ): Promise<void> {
    const token = await this.getAccessibleToken(
      tokenId,
      actorUserId,
      targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );

    await this.relayTokenRepo.delete(tokenId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_DELETE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: token.userId,
      targetResourceId: token.id,
      targetResourceType: "RELAY_TOKEN",
      description: `删除了中转令牌 '${token.name || token.id}'`,
      success: true,
      ...buildBusinessLogRequestContext(request),
    });
  }

  async updateTokenChannel(
    tokenId: string,
    actorUserId: string,
    data: UpdateRelayTokenChannelDto,
    request?: TypedRequest,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenLifecycleIamService.getInstance().execute(
      "channel",
      actorUserId,
      tokenId,
      targetUserId,
      request,
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      () => this.updateTokenChannelLegacy(tokenId, actorUserId, data, request, targetUserId),
      data.channelId,
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_CHANNEL_UPDATE,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceId: result.id,
        targetResourceType: "RELAY_TOKEN",
        description: "更新了中转令牌的渠道绑定",
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return result;
  }

  private async updateTokenChannelLegacy(
    tokenId: string,
    actorUserId: string,
    data: UpdateRelayTokenChannelDto,
    request?: Request,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const token = await this.getAccessibleToken(
      tokenId,
      actorUserId,
      targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );

    await this.assertChannelsExist(actorUserId, [data.channelId]);

    const channelIds = token.channelConfigs.map((config) => config.channelId);
    if (!channelIds.includes(data.channelId)) {
      const nextConfigs = [
        { channelId: data.channelId, priority: 0 },
        ...token.channelConfigs.map((config, index) => ({ channelId: config.channelId, priority: index + 1 })),
      ].filter((config, index, list) => list.findIndex((item) => item.channelId === config.channelId) === index);
      await this.assertChannelsExist(
        actorUserId,
        nextConfigs.map((config) => config.channelId),
      );
      await this.relayTokenRepo.replaceChannelConfigs(tokenId, data.channelId, nextConfigs);
    } else {
      const reorderedConfigs = [
        { channelId: data.channelId, priority: 0 },
        ...token.channelConfigs
          .filter((config) => config.channelId !== data.channelId)
          .map((config, index) => ({ channelId: config.channelId, priority: index + 1 })),
      ];
      await this.relayTokenRepo.replaceChannelConfigs(tokenId, data.channelId, reorderedConfigs);
    }

    const updatedToken = await this.getTokenLegacy(tokenId, actorUserId, token.userId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_CHANNEL_UPDATE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: token.userId,
      targetResourceId: token.id,
      targetResourceType: "RELAY_TOKEN",
      description: `更新了中转令牌 '${token.name || token.id}' 的渠道绑定`,
      changes: {
        fromChannelId: token.channelId ?? null,
        toChannelId: data.channelId,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return updatedToken;
  }

  async updateToken(
    tokenId: string,
    actorUserId: string,
    data: UpdateRelayTokenDto,
    request?: TypedRequest,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const mode = env.security.iamAuthorizationMode;
    const updateData = structuredClone(data);
    const result = await RelayTokenLifecycleIamService.getInstance().execute(
      "update",
      actorUserId,
      tokenId,
      targetUserId,
      request,
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      () => this.updateTokenLegacy(tokenId, actorUserId, updateData, request, targetUserId),
      {
        data: updateData,
        normalizers: {
          expiresAt: (value) => this.normalizeOptionalExpiresAt(value),
          quotaWindows: (value) => this.normalizeQuotaWindows(value),
          ipWhitelist: (value) => this.normalizeOptionalIpWhitelist(value),
          requestFormatTransforms: normalizeRequestFormatTransforms,
          normalizerConfig: normalizeRelayTokenNormalizerConfig,
          compositeFailover: (count) => this.compositeFailover(count),
        },
        customKeyConfig: () => this.configService.getRelayCustomKeyConfig(),
        recordCustomKeyAttempt: (userId) => this.assertCustomKeySetRateLimit(userId),
        withGraphLock: (userId, write) => this.withGraphWrite(userId, true, write),
      },
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_UPDATE,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceId: result.id,
        targetResourceType: "RELAY_TOKEN",
        description: "更新了中转令牌配置",
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return result;
  }
  private async updateTokenLegacy(
    tokenId: string,
    actorUserId: string,
    data: UpdateRelayTokenDto,
    request?: Request,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const token = await this.getAccessibleToken(
      tokenId,
      actorUserId,
      targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );

    const prepared = await prepareRelayTokenUpdate(token, data, {
      orderedChannels: (channelId, configs) => this.normalizeChannelConfiguration(actorUserId, channelId, configs),
      automaticPool: async (channelId, blockedIds) =>
        this.normalizeBlockedAutomaticProxyPoolChannelIds(
          await this.assertAutomaticProxyPool(channelId, actorUserId),
          blockedIds,
        ),
      customCredential: async (preferred) => {
        await this.checkCustomKeyPermission(actorUserId);
        if (!(await this.canBypassCustomKeyLimits(actorUserId, token.userId))) {
          if (!token.isCustomKey) await this.assertCustomKeyLimit(token.userId);
          await this.assertCustomKeySetRateLimit(token.userId);
        }
        return toCanonicalCredential(await this.resolveImportedTokenValue(preferred), "relayToken");
      },
      expiresAt: (value) => this.normalizeOptionalExpiresAt(value),
      quotaWindows: (value) => this.normalizeQuotaWindows(value),
      ipWhitelist: (value) => this.normalizeOptionalIpWhitelist(value),
      requestFormatTransforms: normalizeRequestFormatTransforms,
      normalizerConfig: normalizeRelayTokenNormalizerConfig,
      compositeFailover: (count) => this.compositeFailover(count),
    });
    if (
      prepared.update.legacyToken &&
      toCanonicalCredential(prepared.update.legacyToken, "relayToken") !== prepared.update.token
    )
      prepared.update.legacyToken = null;
    await this.withGraphWrite(token.userId, prepared.requiresGraphLock, () =>
      validateRelayTokenSavedModelMappingScope(token, prepared.update, undefined, (ids) =>
        this.legacyMappingScopeChannels(ids, actorUserId, token.userId),
      ).then(() => this.relayTokenRepo.update(tokenId, prepared.update)),
    );
    const updatedToken = await this.getTokenLegacy(tokenId, actorUserId, token.userId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_UPDATE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: token.userId,
      targetResourceId: token.id,
      targetResourceType: "RELAY_TOKEN",
      description: `更新了中转令牌 '${token.name || token.id}'`,
      changes: maskSensitiveData(data),
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return updatedToken;
  }

  private async assertAutomaticProxyPool(
    channelId: string,
    actorUserId: string,
  ): Promise<
    RelayChannel & {
      poolMembers?: Array<{
        memberChannelId: string;
        enabled?: boolean;
        memberChannel?: Pick<RelayChannel, "status" | "providerServiceEnabled"> | null;
      }>;
    }
  > {
    const channel = await this.relayChannelService.assertChannelAccessibleById(channelId, actorUserId);
    if (
      channel.status !== MANAGED_STATUS.ENABLED ||
      channel.providerServiceEnabled === false ||
      channel.channelType !== "automatic-proxy-pool"
    )
      throw new BadRequestError("Automatic proxy pool not found or unavailable", undefined, {
        messageKey: "relayToken.automaticPoolUnavailable",
      });
    return channel as RelayChannel & {
      poolMembers?: Array<{
        memberChannelId: string;
        enabled?: boolean;
        memberChannel?: Pick<RelayChannel, "status" | "providerServiceEnabled"> | null;
      }>;
    };
  }

  private normalizeBlockedAutomaticProxyPoolChannelIds(
    automaticPool: RelayChannel & {
      poolMembers?: Array<{
        memberChannelId: string;
        enabled?: boolean;
        memberChannel?: Pick<RelayChannel, "status" | "providerServiceEnabled"> | null;
      }>;
    },
    blockedChannelIds?: string[],
  ): string[] {
    const normalizedIds = [
      ...new Set(
        (blockedChannelIds ?? []).map((channelId) => channelId.trim()).filter((channelId) => Boolean(channelId)),
      ),
    ];
    const memberIds = new Set(
      (automaticPool.poolMembers ?? [])
        .filter(
          (member) =>
            member.enabled !== false &&
            member.memberChannel?.status === MANAGED_STATUS.ENABLED &&
            member.memberChannel.providerServiceEnabled !== false,
        )
        .map((member) => member.memberChannelId),
    );

    if (normalizedIds.some((channelId) => !memberIds.has(channelId)))
      throw new BadRequestError(
        "Blocked channels must be enabled members of the selected automatic proxy pool",
        undefined,
        { messageKey: "relayToken.blockedChannelsMustBePoolMembers" },
      );
    if (memberIds.size > 0 && normalizedIds.length >= memberIds.size)
      throw new BadRequestError("At least one automatic proxy pool channel must remain available", undefined, {
        messageKey: "relayToken.automaticPoolLastChannel",
      });

    return normalizedIds;
  }

  private normalizeStoredBlockedAutomaticProxyPoolChannelIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];

    return [
      ...new Set(
        value
          .filter((channelId): channelId is string => typeof channelId === "string")
          .map((channelId) => channelId.trim())
          .filter(Boolean),
      ),
    ];
  }

  async duplicateToken(
    tokenId: string,
    data: DuplicateRelayTokenRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayTokenDto> {
    const body = structuredClone(data);
    const [result] = await this.copyTokens(
      [tokenId],
      actorUserId,
      request,
      true,
      body.targetUserId,
      body.name,
      async () => [await this.duplicateTokenLegacy(tokenId, body, actorUserId, request)],
    );
    return result!;
  }
  private async duplicateTokenLegacy(
    tokenId: string,
    data: DuplicateRelayTokenRequest,
    actorUserId: string,
    request?: Request,
  ): Promise<RelayTokenDto> {
    const sourceToken = await this.getAccessibleToken(
      tokenId,
      actorUserId,
      data.targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    const managedUserId = await this.resolveManagedUserId(
      actorUserId,
      data.targetUserId ?? sourceToken.userId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );

    const reservedNames = await this.getVisibleNameSet(managedUserId);
    const duplicatedName = data.name?.trim() || this.buildDuplicatedTokenName(sourceToken.name, reservedNames);
    const duplicatedToken = await this.withGraphWrite(managedUserId, sourceToken.routingMode === "composite", () =>
      this.relayTokenRepo.withSerializableTransaction((tx) =>
        this.createTokenFromImportData(
          actorUserId,
          managedUserId,
          {
            ...this.toImportItemDto(sourceToken),
            name: duplicatedName,
            enabled: true,
            token: undefined,
          },
          new Set<string>(),
          tx,
        ),
      ),
    );

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_DUPLICATE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: managedUserId,
      targetResourceId: duplicatedToken.id,
      targetResourceType: "RELAY_TOKEN",
      description: `复制了中转令牌 '${sourceToken.name || sourceToken.id}'`,
      metadata: {
        sourceTokenId: sourceToken.id,
        sourceTokenName: sourceToken.name,
      },
      changes: maskSensitiveData({ name: duplicatedName }),
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return this.toDto(duplicatedToken);
  }

  async batchDuplicateTokens(
    ids: string[],
    actorUserId: string,
    request?: TypedRequest,
    targetUserId?: string,
  ): Promise<RelayTokenDto[]> {
    const sourceIds = [...ids];
    return this.copyTokens(sourceIds, actorUserId, request, false, targetUserId, undefined, () =>
      this.batchDuplicateTokensLegacy(sourceIds, actorUserId, request, targetUserId),
    );
  }
  private async copyTokens(
    ids: string[],
    actorUserId: string,
    request: TypedRequest | undefined,
    single: boolean,
    targetUserId: string | undefined,
    name: string | null | undefined,
    legacy: () => Promise<RelayTokenDto[]>,
  ): Promise<RelayTokenDto[]> {
    const mode = env.security.iamAuthorizationMode;
    const tokens = await RelayTokenCreateIamService.getInstance().duplicateTokens(
      actorUserId,
      request,
      {
        data: { ids, targetUserId, name },
        single,
        configuration: (source) => this.toImportItemDto(source),
        normalizers: {
          expiresAt: (value) => this.normalizeOptionalExpiresAt(value),
          quotaWindows: (value) => this.normalizeQuotaWindows(value),
          ipWhitelist: (value) => this.normalizeOptionalIpWhitelist(value),
          requestFormatTransforms: normalizeRequestFormatTransforms,
          normalizerConfig: normalizeRelayTokenNormalizerConfig,
          compositeFailover: (count) => this.compositeFailover(count),
        },
        generatedCredential: () => this.generateRelayTokenValue(),
        customKeyConfig: () => this.configService.getRelayCustomKeyConfig(),
        recordCustomKeyAttempt: (userId) => this.assertCustomKeySetRateLimit(userId),
        withGraphLock: (userId, write) => this.withGraphWrite(userId, true, write),
      },
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      legacy,
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: single ? OperationType.RELAY_TOKEN_DUPLICATE : OperationType.RELAY_TOKEN_BATCH_DUPLICATE,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: tokens[0]!.userId,
        ...(single ? { targetResourceId: tokens[0]!.id } : {}),
        targetResourceType: "RELAY_TOKEN",
        description: `复制了 ${tokens.length} 个中转令牌`,
        metadata: { total: tokens.length },
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return tokens;
  }
  private async batchDuplicateTokensLegacy(
    ids: string[],
    actorUserId: string,
    request?: Request,
    targetUserId?: string,
  ): Promise<RelayTokenDto[]> {
    const managedUserId = await this.resolveManagedUserId(
      actorUserId,
      targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    const sourceTokens = await this.getOrderedTokensByIds(
      actorUserId,
      ids,
      true,
      managedUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    const duplicatedTokens = await this.withGraphWrite(
      managedUserId,
      sourceTokens.some((item) => item.routingMode === "composite"),
      () =>
        this.relayTokenRepo.withSerializableTransaction(async (tx) => {
          const reservedNames = await this.getVisibleNameSet(managedUserId);
          const reservedTokens = new Set<string>();
          const items: RelayTokenDto[] = [];

          for (const sourceToken of sourceTokens) {
            const duplicatedName = this.buildDuplicatedTokenName(sourceToken.name, reservedNames);
            const duplicatedToken = await this.createTokenFromImportData(
              actorUserId,
              managedUserId,
              {
                ...this.toImportItemDto(sourceToken),
                name: duplicatedName,
                enabled: true,
                token: undefined,
              },
              reservedTokens,
              tx,
            );
            items.push(this.toDto(duplicatedToken));
          }

          return items;
        }),
    );

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_BATCH_DUPLICATE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: managedUserId,
      targetResourceType: "RELAY_TOKEN",
      description: `批量复制了 ${duplicatedTokens.length} 个中转令牌`,
      metadata: {
        ids,
        total: duplicatedTokens.length,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return duplicatedTokens;
  }

  async toggleTokenStatus(
    tokenId: string,
    actorUserId: string,
    request?: TypedRequest,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenLifecycleIamService.getInstance().execute(
      "toggle",
      actorUserId,
      tokenId,
      targetUserId,
      request,
      async (record) => this.toDto(record, await this.buildQuotaWindowUsageMap([record])),
      () => this.toggleTokenStatusLegacy(tokenId, actorUserId, request, targetUserId),
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_STATUS_CHANGE,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceId: result.id,
        targetResourceType: "RELAY_TOKEN",
        description: "切换了中转令牌状态",
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return result;
  }
  private async toggleTokenStatusLegacy(
    tokenId: string,
    actorUserId: string,
    request?: Request,
    targetUserId?: string,
  ): Promise<RelayTokenDto> {
    const token = await this.getAccessibleToken(
      tokenId,
      actorUserId,
      targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );

    const newStatus = token.status === MANAGED_STATUS.ENABLED ? MANAGED_STATUS.DISABLED : MANAGED_STATUS.ENABLED;
    await this.relayTokenRepo.updateStatus(tokenId, newStatus);
    const updatedToken = await this.getTokenLegacy(tokenId, actorUserId, token.userId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_STATUS_CHANGE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: token.userId,
      targetResourceId: token.id,
      targetResourceType: "RELAY_TOKEN",
      description: `将中转令牌 '${token.name || token.id}' ${newStatus === MANAGED_STATUS.ENABLED ? "启用" : "禁用"}`,
      changes: {
        fromStatus: token.status,
        toStatus: newStatus,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return updatedToken;
  }

  async batchSetTokenStatus(
    body: BatchSetRelayTokenStatusRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<BatchRelayTokensResultDto> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenBatchUpdateIamService.getInstance().setStatus(actorUserId, body, request, () =>
      this.batchSetTokenStatusLegacy(body, actorUserId, request),
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_BATCH_STATUS_CHANGE,
        operationCategory: OperationCategory.RELAY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceType: "RELAY_TOKEN",
        description: "批量更新了 " + result.affected + " 个中转令牌",
        metadata: { ids: body.ids, enabled: body.enabled, total: result.affected },
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return { total: result.total, affected: result.affected };
  }
  private async batchSetTokenStatusLegacy(
    body: BatchSetRelayTokenStatusRequest,
    actorUserId: string,
    request?: Request,
  ): Promise<BatchRelayTokensResultDto> {
    const userId = await this.resolveManagedUserId(
      actorUserId,
      body.targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    await this.getOrderedTokensByIds(actorUserId, body.ids, true, userId, Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE);
    const status = body.enabled ? MANAGED_STATUS.ENABLED : MANAGED_STATUS.DISABLED;
    const affected = await this.relayTokenRepo.updateStatusByIdsForScope(body.ids, status, userId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_BATCH_STATUS_CHANGE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: userId,
      targetResourceType: "RELAY_TOKEN",
      description: `批量${body.enabled ? "启用" : "禁用"}了 ${affected} 个中转令牌`,
      metadata: {
        ids: body.ids,
        enabled: body.enabled,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return {
      total: body.ids.length,
      affected,
    };
  }

  async batchContentSafety(
    body: BatchRelayTokenContentSafetyRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<BatchRelayTokensResultDto> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenBatchUpdateIamService.getInstance().setContentSafety(
      actorUserId,
      body,
      request,
      () => this.batchContentSafetyLegacy(body, actorUserId, request),
    );
    if (mode === "enforce")
      await this.businessLogService.logOperation({
        operationType: OperationType.RELAY_TOKEN_UPDATE,
        operationCategory: OperationCategory.SECURITY,
        actorUserId,
        targetUserId: result.userId,
        targetResourceType: "RELAY_TOKEN",
        description: "批量更新了 " + result.affected + " 个中转令牌",
        metadata: { ids: body.ids, mode: body.mode, total: result.affected },
        success: true,
        ...buildBusinessLogRequestContext(request),
      });
    return { total: result.total, affected: result.affected };
  }
  private async batchContentSafetyLegacy(
    body: BatchRelayTokenContentSafetyRequest,
    actorUserId: string,
    request?: Request,
  ): Promise<BatchRelayTokensResultDto> {
    const userId = await this.resolveManagedUserId(
      actorUserId,
      body.targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    await this.getOrderedTokensByIds(actorUserId, body.ids, true, userId, Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE);
    const config: ContentSafetyPolicyOverride | null =
      body.mode === "clear"
        ? null
        : ((await this.contentSafetyService.getEffectivePolicy(userId, null)) as ContentSafetyPolicyOverride);
    const affected = await this.relayTokenRepo.updateContentSafetyConfigByIdsForScope(body.ids, config, userId);
    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_UPDATE,
      operationCategory: OperationCategory.SECURITY,
      actorUserId,
      targetUserId: userId,
      targetResourceType: "RELAY_TOKEN",
      description:
        body.mode === "clear"
          ? `清除了 ${affected} 个中转令牌的内容安全覆盖`
          : `将用户内容安全策略应用到 ${affected} 个中转令牌`,
      metadata: { ids: body.ids, mode: body.mode },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });
    return { total: body.ids.length, affected };
  }

  async batchDeleteTokens(
    body: BatchDeleteRelayTokensRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<BatchRelayTokensResultDto> {
    const mode = env.security.iamAuthorizationMode;
    const result = await RelayTokenDeleteIamService.getInstance().remove(actorUserId, body, request, false, () =>
      this.batchDeleteTokensLegacy(body, actorUserId, request),
    );
    if (mode === "enforce") await this.logNativeTokenDeletion(actorUserId, body.ids, result, request, false);
    return { total: result.total, affected: result.affected };
  }
  private async logNativeTokenDeletion(
    actorUserId: string,
    ids: string[],
    result: { affected: number; userId?: string },
    request: TypedRequest | undefined,
    single: boolean,
  ) {
    await this.businessLogService.logOperation({
      operationType: single ? OperationType.RELAY_TOKEN_DELETE : OperationType.RELAY_TOKEN_BATCH_DELETE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: result.userId,
      targetResourceId: single ? ids[0] : undefined,
      targetResourceType: "RELAY_TOKEN",
      description: `删除了 ${result.affected} 个中转令牌`,
      metadata: { ids, total: result.affected },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });
  }
  private async batchDeleteTokensLegacy(
    body: BatchDeleteRelayTokensRequest,
    actorUserId: string,
    request?: Request,
  ): Promise<BatchRelayTokensResultDto> {
    const userId = await this.resolveManagedUserId(
      actorUserId,
      body.targetUserId,
      Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE,
    );
    await this.getOrderedTokensByIds(actorUserId, body.ids, true, userId, Permission.RELAY_TOKEN_MANAGE_OTHERS_UPDATE);
    const affected = await this.relayTokenRepo.deleteByIdsForScope(body.ids, userId);

    await this.businessLogService.logOperation({
      operationType: OperationType.RELAY_TOKEN_BATCH_DELETE,
      operationCategory: OperationCategory.RELAY,
      actorUserId,
      targetUserId: userId,
      targetResourceType: "RELAY_TOKEN",
      description: `批量删除了 ${affected} 个中转令牌`,
      metadata: {
        ids: body.ids,
      },
      success: true,
      ...buildBusinessLogRequestContext(request),
    });

    return {
      total: body.ids.length,
      affected,
    };
  }

  async getUsageStats(
    tokenId: string,
    actorUserId: string,
    startDate?: Date,
    endDate?: Date,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayUsageStatsDto> {
    return RelayTokenInspectionIamService.getInstance().usage(
      actorUserId,
      tokenId,
      targetUserId,
      request,
      (token) => this.buildTokenUsageStats(token, startDate, endDate, true),
      async () =>
        this.buildTokenUsageStats(
          await this.getAccessibleToken(tokenId, actorUserId, targetUserId),
          startDate,
          endDate,
        ),
    );
  }
  private async buildTokenUsageStats(
    token: { id: string; requestCount: number },
    startDate?: Date,
    endDate?: Date,
    scoped = false,
  ): Promise<RelayUsageStatsDto> {
    const tokenId = token.id;
    const [usages, aggregates] = await Promise.all([
      this.relayUsageRepo.findByRelayTokenId(tokenId, startDate, endDate),
      this.relayUsageRepo.aggregateByRelayTokenIds([tokenId], startDate, endDate),
    ]);
    const totalTokens = usages.reduce((sum, u) => sum + u.totalTokens, 0);
    const requestCount = startDate || endDate ? aggregates[0]?.requestCount || 0 : token.requestCount;
    return {
      totalTokens,
      requestCount,
      avgTokensPerRequest: requestCount > 0 ? totalTokens / requestCount : 0,
      usages: usages.map((u) => ({
        id: u.id,
        relayTokenId: scoped ? tokenId : u.relayTokenId,
        requestTokens: u.requestTokens,
        responseTokens: u.responseTokens,
        totalTokens: u.totalTokens,
        cacheCreationTokens: u.cacheCreationTokens,
        cacheReadTokens: u.cacheReadTokens,
        path: u.path,
        method: u.method,
        statusCode: u.statusCode,
        ipAddress: u.ipAddress,
        createTime: u.createTime,
      })),
    };
  }

  async getRequestDiagnostics(
    actorUserId: string,
    query: Omit<RelayRequestReadQuery, "page" | "pageSize"> & { page?: number; pageSize?: number },
    request?: TypedRequest,
    defaultHours?: number,
  ): Promise<RelayRequestDiagnosticsPageDto> {
    return PlatformRelayRequestReadIamService.getInstance().list(
      actorUserId,
      query,
      request,
      (normalized) => this.getRequestDiagnosticsLegacy(actorUserId, normalized),
      defaultHours,
    );
  }
  private async getRequestDiagnosticsLegacy(
    actorUserId: string,
    query: {
      page?: number;
      pageSize?: number;
      requestId?: string;
      keyword?: string;
      outcome?: string;
      startDate?: string;
      endDate?: string;
    },
  ): Promise<RelayRequestDiagnosticsPageDto> {
    await this.assertGlobalRelayOperatorPermission(actorUserId, Permission.RELAY_REQUEST_DIAGNOSTICS_READ);
    const page = query.page || 1;
    const pageSize = query.pageSize || 20;
    const result = await this.relayUsageRepo.findRequestDiagnostics({
      ...query,
      page,
      pageSize,
      startDate: query.startDate ? new Date(query.startDate) : undefined,
      endDate: query.endDate ? new Date(query.endDate) : undefined,
    });
    return {
      total: result.total,
      page,
      pageSize,
      records: result.records.map((record) => ({
        requestId: record.requestId,
        relayTokenId: record.relayToken.id,
        relayTokenName: record.relayToken.name || undefined,
        userId: record.relayToken.userId,
        username: record.relayToken.user?.username,
        createTime: record.createTime,
        attempts: record.relayUsages.map((usage: any) => ({
          id: usage.id,
          statusCode: usage.statusCode,
          method: usage.method,
          path: usage.path,
          totalTokens: usage.totalTokens,
          timeToFirstByte: usage.timeToFirstByte ?? undefined,
          totalOutputTime: usage.totalOutputTime ?? undefined,
          createTime: usage.createTime,
        })),
      })),
    };
  }

  async getRequestRouteTrace(
    actorUserId: string,
    requestId: string,
    request?: TypedRequest,
    relayTokenId?: string,
    withChannels = true,
  ): Promise<RelayRequestRouteTraceDto> {
    return PlatformRelayRequestReadIamService.getInstance().trace(
      actorUserId,
      requestId,
      request,
      () => this.getRequestRouteTraceLegacy(actorUserId, requestId, relayTokenId, withChannels),
      relayTokenId,
      withChannels,
    );
  }
  private async getRequestRouteTraceLegacy(
    actorUserId: string,
    requestId: string,
    relayTokenId?: string,
    withChannels = true,
  ): Promise<RelayRequestRouteTraceDto> {
    await this.assertGlobalRelayOperatorPermission(actorUserId, Permission.RELAY_REQUEST_DIAGNOSTICS_READ);
    if (withChannels) {
      await this.assertGlobalRelayOperatorPermission(actorUserId, Permission.RELAY_REQUEST_ROUTE_TRACE_READ);
      await this.assertGlobalRelayOperatorPermission(actorUserId, Permission.RELAY_CHANNEL_POOL_METADATA_READ);
    }
    const trace = await this.relayUsageRepo.findRequestRouteTrace(requestId, relayTokenId, withChannels);
    if (!trace)
      throw new NotFoundError("Relay request diagnostics not found", undefined, {
        messageKey: "relayToken.diagnosticsNotFound",
      });
    return {
      requestId: trace.requestId,
      attempts: trace.relayUsages.map((usage) => ({
        id: usage.id,
        executionChannelId: withChannels ? usage.executionChannelId || undefined : undefined,
        executionChannelName: withChannels ? usage.executionChannelName : undefined,
        statusCode: usage.statusCode,
        method: usage.method,
        path: usage.path,
        totalTokens: usage.totalTokens,
        timeToFirstByte: usage.timeToFirstByte ?? undefined,
        totalOutputTime: usage.totalOutputTime ?? undefined,
        createTime: usage.createTime,
      })),
    };
  }

  private async assertGlobalRelayOperatorPermission(actorUserId: string, permission: Permission): Promise<void> {
    if (await this.permissionService.hasPermission(actorUserId, permission)) return;
    throw new ForbiddenError("Relay operations permission is required", undefined, {
      messageKey: "relayToken.operationsPermissionRequired",
    });
  }

  async getUsageSummaries(
    actorUserId: string,
    tokenIds?: string[],
    startDate?: Date,
    endDate?: Date,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayTokenUsageSummaryBatchDto> {
    return RelayTokenInspectionIamService.getInstance().summaries(
      actorUserId,
      tokenIds,
      targetUserId,
      request,
      (targets) => this.buildTokenUsageSummaries(targets, startDate, endDate),
      () => this.getUsageSummariesLegacy(actorUserId, tokenIds, startDate, endDate, targetUserId),
    );
  }
  private async getUsageSummariesLegacy(
    actorUserId: string,
    tokenIds?: string[],
    startDate?: Date,
    endDate?: Date,
    targetUserId?: string,
  ): Promise<RelayTokenUsageSummaryBatchDto> {
    const userId = await this.resolveManagedUserId(actorUserId, targetUserId);
    const targetTokens = tokenIds?.length
      ? await this.getRequestedUsageSummaryTargets(actorUserId, tokenIds, userId)
      : await this.relayTokenRepo.findUsageSummaryTargets(undefined, userId);

    return this.buildTokenUsageSummaries(targetTokens, startDate, endDate);
  }
  private async buildTokenUsageSummaries(
    targetTokens: RelayTokenUsageSummaryTarget[],
    startDate?: Date,
    endDate?: Date,
  ): Promise<RelayTokenUsageSummaryBatchDto> {
    if (!startDate && !endDate)
      return {
        summaries: targetTokens.map((token) =>
          this.buildUsageSummaryDto(token, undefined, { usePersistedQuota: true }),
        ),
      };

    const aggregateRows = await this.relayUsageRepo.aggregateByRelayTokenIds(
      targetTokens.map((token) => token.id),
      startDate,
      endDate,
    );
    const aggregateMap = new Map(aggregateRows.map((row) => [row.relayTokenId, row]));

    return {
      summaries: targetTokens.map((token) => this.buildUsageSummaryDto(token, aggregateMap.get(token.id))),
    };
  }

  async getUsageSummary(
    tokenId: string,
    actorUserId: string,
    startDate?: Date,
    endDate?: Date,
    limit: number = 20,
    offset: number = 0,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayTokenUsageDetailDto> {
    return RelayTokenInspectionIamService.getInstance().usage(
      actorUserId,
      tokenId,
      targetUserId,
      request,
      (token) => this.buildTokenUsageDetail(token, startDate, endDate, limit, offset, true),
      async () =>
        this.buildTokenUsageDetail(
          await this.getAccessibleToken(tokenId, actorUserId, targetUserId),
          startDate,
          endDate,
          limit,
          offset,
        ),
    );
  }
  private async buildTokenUsageDetail(
    token: RelayTokenUsageSummaryTarget,
    startDate?: Date,
    endDate?: Date,
    limit = 20,
    offset = 0,
    scoped = false,
  ): Promise<RelayTokenUsageDetailDto> {
    const tokenId = token.id;
    const [aggregateRows, usageDetailPage] = await Promise.all([
      this.relayUsageRepo.aggregateByRelayTokenIds([tokenId], startDate, endDate),
      this.relayUsageRepo.findUsageDetailPageByRelayTokenId(tokenId, startDate, endDate, limit, offset),
    ]);

    const summary = this.buildUsageSummaryDto(token, aggregateRows[0]);

    return {
      ...summary,
      total: usageDetailPage.total,
      limit,
      offset,
      usages: usageDetailPage.usages.map((usage) => ({
        id: usage.id,
        relayTokenId: scoped ? tokenId : usage.relayTokenId,
        requestTokens: usage.requestTokens,
        responseTokens: usage.responseTokens,
        totalTokens: usage.totalTokens,
        cacheCreationTokens: usage.cacheCreationTokens,
        cacheReadTokens: usage.cacheReadTokens,
        path: usage.path,
        method: usage.method,
        statusCode: usage.statusCode,
        ipAddress: usage.ipAddress,
        createTime: usage.createTime,
        chargedAmount: usage.chargedAmount,
        coveredAmount: usage.coveredAmount,
        totalSpend: usage.totalSpend,
      })),
    };
  }

  async getCurrentTokenQuotaSummary(
    relayToken: RelayTokenWithRelations,
    query?: RelayTokenCurrentQuotaQueryDto,
  ): Promise<RelayTokenCurrentQuotaDto> {
    const range = this.resolveUsageSummaryRange(query);
    const [aggregateRows, allTimeAggregateRows] = await Promise.all([
      range.startDate || range.endDate
        ? this.relayUsageRepo.aggregateByRelayTokenIds([relayToken.id], range.startDate, range.endDate)
        : Promise.resolve([]),
      this.relayUsageRepo.aggregateByRelayTokenIds([relayToken.id]),
    ]);
    const aggregate = aggregateRows[0];
    const allTimeAggregate = allTimeAggregateRows[0];
    const summary = this.buildUsageSummaryDto(relayToken, aggregate, {
      rangeMode: range.mode,
      rangeLabel: range.label,
      rangeStartAt: range.startDate,
      rangeEndAt: range.endDate,
    });
    const allTimeSummary = this.buildUsageSummaryDto(relayToken, allTimeAggregate, {
      rangeMode: "lifetime",
      rangeLabel: "lifetime",
      usePersistedRequestCount: true,
    });
    const quotaWindowUsageMap = await this.buildQuotaWindowUsageMap([relayToken]);
    const balanceAccount = await this.balanceRepo.findAccountByUserId(relayToken.userId);

    return {
      scopedSummary: summary,
      allTimeSummary,
      balance: Math.floor(Number(balanceAccount?.balance || 0) * 10000) / 10000,
      status: relayToken.status,
      expiresAt: relayToken.expiresAt ?? undefined,
      quotaWindows: this.toQuotaWindowDtos(relayToken.quotaWindows, quotaWindowUsageMap, relayToken.id),
      allowedModels: relayToken.allowedModels || undefined,
      ipWhitelist: relayToken.ipWhitelist || undefined,
    };
  }

  /** 旧版 getCurrentTokenQuotaSummary — 无 allTimeSummary、无 totalSpend、无 range 字段 */
  async getCurrentTokenQuotaSummaryLegacy(relayToken: RelayTokenWithRelations): Promise<RelayTokenCurrentQuotaDto> {
    const [aggregateRows, quotaWindowUsageMap, balanceAccount] = await Promise.all([
      this.relayUsageRepo.aggregateByRelayTokenIds([relayToken.id]),
      this.buildQuotaWindowUsageMap([relayToken]),
      this.balanceRepo.findAccountByUserId(relayToken.userId),
    ]);
    const summary = this.buildUsageSummaryDto(relayToken, aggregateRows[0], {
      rangeMode: "lifetime",
      rangeLabel: "lifetime",
      usePersistedRequestCount: true,
    });

    return {
      scopedSummary: summary,
      allTimeSummary: summary,
      balance: Math.floor(Number(balanceAccount?.balance || 0) * 10000) / 10000,
      status: relayToken.status,
      expiresAt: relayToken.expiresAt ?? undefined,
      quotaWindows: this.toQuotaWindowDtos(relayToken.quotaWindows, quotaWindowUsageMap, relayToken.id),
      allowedModels: relayToken.allowedModels || undefined,
      ipWhitelist: relayToken.ipWhitelist || undefined,
    };
  }

  async getAvailableModels(actorUserId?: string, request?: TypedRequest): Promise<RelayAvailableModelsMapDto> {
    return RelayModelCatalogReadIamService.getInstance().read(
      actorUserId,
      request,
      async (rows, principal) => ({
        ...this.buildAvailableModels(rows),
        modelResourceArns: Object.fromEntries(
          rows
            .filter((row) => row.model.trim())
            .map((row) => [row.model.trim(), relayModelCatalogArn(principal.accountOwnerId, row.id)]),
        ),
      }),
      async () => this.buildAvailableModels(await this.modelPricingRepo.listActiveOrderedByModel()),
    );
  }
  private buildAvailableModels(
    modelConfigs: readonly { model: string; provider: string | null }[],
  ): RelayAvailableModelsMapDto {
    const modelNames: string[] = [];
    const seenModelNames = new Set<string>();
    const uniqueModelIdToName = new Map<string, string>();
    const ambiguousModelIds = new Set<string>();
    const modelIdToModelNamesMap = new Map<string, string[]>();
    const modelIds: string[] = [];
    const seenModelIds = new Set<string>();

    for (const modelConfig of modelConfigs) {
      const modelName = String(modelConfig.model || "").trim();
      if (!modelName) continue;

      if (!seenModelNames.has(modelName)) {
        seenModelNames.add(modelName);
        modelNames.push(modelName);
      }

      const modelId = String(resolveModelId(modelConfig) || "").trim();
      if (!modelId) continue;

      // Add to modelIds list
      if (!seenModelIds.has(modelId)) {
        seenModelIds.add(modelId);
        modelIds.push(modelId);
      }

      // Build modelId -> modelNames[] map (including one-to-many)
      const existingNames = modelIdToModelNamesMap.get(modelId) || [];
      if (!existingNames.includes(modelName)) {
        existingNames.push(modelName);
        modelIdToModelNamesMap.set(modelId, existingNames);
      }

      // Build unique modelId -> modelName map (only one-to-one)
      if (ambiguousModelIds.has(modelId)) continue;

      const existingModelName = uniqueModelIdToName.get(modelId);
      if (!existingModelName) {
        uniqueModelIdToName.set(modelId, modelName);
        continue;
      }

      if (existingModelName !== modelName) {
        uniqueModelIdToName.delete(modelId);
        ambiguousModelIds.add(modelId);
      }
    }

    return {
      modelNames,
      modelIdToModelNameMap: Object.fromEntries(uniqueModelIdToName),
      modelIdToModelNamesMap: Object.fromEntries(modelIdToModelNamesMap),
      modelIds,
    };
  }

  async getSwitchLogs(
    tokenId: string,
    actorUserId: string,
    limit: number = 50,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayTokenSwitchLogsDto> {
    if (!relayTokenSwitchLogsQuerySchema.safeParse({ limit, targetUserId }).success)
      throw new BadRequestError("Invalid switch log limit", undefined, { messageKey: "errors.badRequest" });
    return RelayTokenInspectionIamService.getInstance().switchLogs(
      actorUserId,
      tokenId,
      targetUserId,
      request,
      async (target) => ({
        logs: (await RelayTokenInspectionRepository.getInstance().switchLogs(target.userId, target.id, limit)).map(
          (log) => this.toSwitchLogDto(log),
        ),
      }),
      () => this.getSwitchLogsLegacy(tokenId, actorUserId, limit, targetUserId),
    );
  }
  private async getSwitchLogsLegacy(
    tokenId: string,
    actorUserId: string,
    limit: number = 50,
    targetUserId?: string,
  ): Promise<RelayTokenSwitchLogsDto> {
    await this.getAccessibleToken(tokenId, actorUserId, targetUserId);
    const logs = await this.relayTokenRepo.listSwitchLogs(tokenId, limit);
    return { logs: logs.map((log) => this.toSwitchLogDto(log)) };
  }

  async getTokenAvailableModels(
    tokenId: string,
    actorUserId: string,
    targetUserId?: string,
    request?: TypedRequest,
  ): Promise<RelayTokenAvailableModelsDto> {
    return RelayTokenCapabilityReadService.getInstance().models(
      actorUserId,
      tokenId,
      targetUserId,
      request,
      async () => {
        const token = await this.getAccessibleToken(tokenId, actorUserId, targetUserId);
        return this.relayProxyService.getAvailableModelMapForToken(token);
      },
    );
  }

  private toDto(
    token: RelayTokenWithRelations | any,
    quotaWindowUsageMap?: Map<string, RelayTokenUsageAggregate>,
  ): RelayTokenDto {
    const rawChannelConfigs = Array.isArray(token.channelConfigs) ? token.channelConfigs : [];
    const channelConfigs = rawChannelConfigs
      .filter(
        (config: any) =>
          token.routingMode === "automatic-pool" || config.channel?.channelType !== "automatic-proxy-pool",
      )
      .map((config: any) => {
        const successCount = Number(config.successCount || 0);
        const failureCount = Number(config.failureCount || 0);
        const total = successCount + failureCount;
        return {
          channelId: config.channelId,
          channelName: config.channel?.name || undefined,
          priority: config.priority,
          successCount,
          failureCount,
          successRate: total > 0 ? successCount / total : 0,
          lastUsedAt: config.lastUsedAt || undefined,
          lastSuccessAt: config.lastSuccessAt || undefined,
          lastFailureAt: config.lastFailureAt || undefined,
        };
      });
    const hasInvalidOrderedChannels =
      token.routingMode !== "automatic-pool" &&
      Array.isArray(token.channelConfigs) &&
      token.channelConfigs.some((config: any) => config.channel?.channelType === "automatic-proxy-pool");

    return {
      id: token.id,
      userId: token.userId,
      username: token.user?.username || undefined,
      ownerName: token.user?.name || token.user?.username || undefined,
      name: token.name,
      ...(typeof token.token === "string" && token.token
        ? { token: toCanonicalCredential(token.token, "relayToken") }
        : {}),
      balance: Number(token.balance ?? 0),
      totalTokens: token.totalTokens,
      requestCount: token.requestCount,
      usedQuota: Number(token.usedQuota || 0),
      channelId:
        token.routingMode !== "automatic-pool" && token.channel?.channelType === "automatic-proxy-pool"
          ? channelConfigs[0]?.channelId
          : token.channelId || undefined,
      channelName: token.channel?.name || undefined,
      routingMode:
        token.routingMode === "composite"
          ? "composite"
          : token.routingMode === "automatic-pool"
            ? "automatic-pool"
            : "ordered",
      memberTokenConfigs: (token.memberTokenConfigs ?? []).map((member: any) => ({
        tokenId: member.tokenId,
        priority: member.priority,
        enabled: member.enabled,
        name: member.memberToken?.name ?? undefined,
        routingMode: member.memberToken?.routingMode ?? "ordered",
        status: member.memberToken?.status ?? -1,
        expiresAt: member.memberToken?.expiresAt ?? undefined,
      })),
      automaticProxyPoolChannelId: token.automaticProxyPoolChannelId || undefined,
      blockedAutomaticProxyPoolChannelIds: this.normalizeStoredBlockedAutomaticProxyPoolChannelIds(
        token.blockedAutomaticProxyPoolChannelIds,
      ),
      expiresAt: token.expiresAt,
      lastUsedAt: token.lastUsedAt,
      createTime: token.createTime,
      status: token.status,
      quotaLimit: token.quotaLimit != null ? Number(token.quotaLimit) : undefined,
      quotaWindows: this.toQuotaWindowDtos(token.quotaWindows, quotaWindowUsageMap, token.id),
      allowedModels: token.allowedModels || undefined,
      ipWhitelist: token.ipWhitelist || undefined,
      modelMapping: token.modelMapping as Record<string, string> | undefined,
      modelMappingRules: token.modelMappingRules as unknown as RelayTokenModelMappingRule[] | null,
      requestFormatTransforms: normalizeRequestFormatTransforms(token.requestFormatTransforms) ?? undefined,
      streamConfig: token.streamConfig ?? undefined,
      normalizerConfig: normalizeRelayTokenNormalizerConfig(token.normalizerConfig),
      contentSafetyConfig: (token.contentSafetyConfig as any) ?? null,
      channelConfigs,
      hasInvalidOrderedChannels,
      failoverConfig: token.failoverConfig
        ? {
            enabled: Boolean(token.failoverConfig.enabled),
            maxRetries: Number(token.failoverConfig.maxRetries || 2),
            retryStatusCodes: normalizeRetryStatusRules(
              Array.isArray(token.failoverConfig.retryStatusCodes) ? token.failoverConfig.retryStatusCodes : [],
            ),
            failoverThreshold: Math.max(0, Number(token.failoverConfig.failoverThreshold ?? 0)),
            failbackCooldownMinutes: Math.max(0, Number(token.failoverConfig.failbackCooldownMinutes ?? 0)),
            maxAcceptedChannelMultiplier:
              token.failoverConfig.maxAcceptedChannelMultiplier == null
                ? null
                : Number(token.failoverConfig.maxAcceptedChannelMultiplier),
            minCacheHitRate:
              token.failoverConfig.minCacheHitRate == null ? null : Number(token.failoverConfig.minCacheHitRate),
          }
        : undefined,
    };
  }

  private toImportItemDto(token: RelayTokenConfigurationProjectionSource): RelayTokenImportItemDto {
    return projectRelayTokenConfiguration(token, {
      blockedChannelIds: (value) => this.normalizeStoredBlockedAutomaticProxyPoolChannelIds(value),
      quotaUnit: normalizeQuotaUnit,
      requestFormatTransforms: normalizeRequestFormatTransforms,
      normalizerConfig: normalizeRelayTokenNormalizerConfig,
    });
  }

  private toExportItemDto(
    token: RelayTokenWithRelations | (RelayTokenReadRecord & { token: string }),
  ): RelayTokenExportItemDto {
    return {
      ...this.toImportItemDto(token),
      id: token.id,
      token: toCanonicalCredential(token.token, "relayToken"),
      enabled: token.status === MANAGED_STATUS.ENABLED,
      createTime: token.createTime,
      updateTime: token.updateTime,
    };
  }

  private buildUsageSummaryDto(
    token: RelayTokenUsageSummaryTarget,
    aggregate?: {
      relayTokenId: string;
      requestCount: number;
      requestTokens: number;
      responseTokens: number;
      totalTokens: number;
      cacheCreationTokens: number;
      cacheReadTokens: number;
      chargedAmount: number;
      coveredAmount: number;
      lastUsedAt?: Date;
    },
    options?: {
      usePersistedQuota?: boolean;
      usePersistedRequestCount?: boolean;
      rangeMode?: UsageRangeMode;
      rangeLabel?: string;
      rangeStartAt?: Date;
      rangeEndAt?: Date;
    },
  ): RelayTokenUsageSummaryDto {
    const hasExplicitRange = Boolean(options?.rangeMode && options.rangeMode !== "lifetime");
    const usePersistedQuota = options?.usePersistedQuota ?? (aggregate == null && !hasExplicitRange);
    const quotaLimit = token.quotaLimit != null ? Number(token.quotaLimit) : undefined;
    const chargedAmount = usePersistedQuota ? 0 : (aggregate?.chargedAmount ?? 0);
    const coveredAmount = usePersistedQuota ? 0 : (aggregate?.coveredAmount ?? 0);
    const usedQuota = usePersistedQuota ? Number(token.usedQuota || 0) : chargedAmount + coveredAmount;
    const remainingQuota = quotaLimit != null ? Math.max(quotaLimit - usedQuota, 0) : undefined;
    const quotaUsagePercent = quotaLimit && quotaLimit > 0 ? (usedQuota / quotaLimit) * 100 : undefined;
    const totalSpend = chargedAmount + coveredAmount;

    return {
      relayTokenId: token.id,
      tokenName: token.name || undefined,
      quotaLimit,
      usedQuota,
      remainingQuota,
      quotaUsagePercent,
      isQuotaExceeded: quotaLimit != null ? usedQuota >= quotaLimit : false,
      rangeMode: options?.rangeMode,
      rangeLabel: options?.rangeLabel,
      rangeStartAt: options?.rangeStartAt,
      rangeEndAt: options?.rangeEndAt,
      requestCount: options?.usePersistedRequestCount
        ? (token.requestCount ?? 0)
        : (aggregate?.requestCount ?? (hasExplicitRange ? 0 : (token.requestCount ?? 0))),
      requestTokens: aggregate?.requestTokens ?? 0,
      responseTokens: aggregate?.responseTokens ?? 0,
      totalTokens: aggregate?.totalTokens ?? (hasExplicitRange ? 0 : (token.totalTokens ?? 0)),
      cacheCreationTokens: aggregate?.cacheCreationTokens ?? 0,
      cacheReadTokens: aggregate?.cacheReadTokens ?? 0,
      chargedAmount,
      coveredAmount,
      totalSpend,
      lastUsedAt: aggregate?.lastUsedAt ?? (hasExplicitRange ? undefined : (token.lastUsedAt ?? undefined)),
    };
  }

  private resolveUsageSummaryRange(query?: RelayTokenCurrentQuotaQueryDto): UsageSummaryRange {
    const now = new Date();
    const startDate = query?.startDate ? new Date(query.startDate) : undefined;
    const endDate = query?.endDate ? new Date(query.endDate) : now;

    if (startDate || query?.endDate) {
      if ((startDate && Number.isNaN(startDate.getTime())) || (endDate && Number.isNaN(endDate.getTime())))
        throw new BadRequestError("startDate and endDate must be valid datetimes", undefined, {
          messageKey: "relayToken.invalidDateRange",
        });

      return {
        mode: "custom",
        label: startDate && endDate ? `${startDate.toISOString()} ~ ${endDate.toISOString()}` : "custom-range",
        startDate,
        endDate,
      };
    }

    if (query?.resetAt) {
      const timezoneOffsetMinutes = Number.isFinite(Number(query.timezoneOffsetMinutes))
        ? Number(query.timezoneOffsetMinutes)
        : DEFAULT_DAILY_RESET_TIMEZONE_OFFSET_MINUTES;
      const resetRange = this.buildDailyResetRange(query.resetAt, timezoneOffsetMinutes, now);

      return {
        mode: "daily-reset",
        label: `since ${query.resetAt} (UTC${this.formatTimezoneOffset(timezoneOffsetMinutes)})`,
        startDate: resetRange.startDate,
        endDate: now,
      };
    }

    if (query?.windowHours != null) {
      const windowHours = round4(Number(query.windowHours));
      if (!Number.isFinite(windowHours) || windowHours < 0)
        throw new BadRequestError("windowHours must be a valid non-negative number", undefined, {
          messageKey: "relayToken.invalidWindowHours",
        });

      return {
        mode: "window",
        label: `last ${trimTrailingZeros(windowHours)}h`,
        startDate: new Date(now.getTime() - windowHours * MONTHLY_PASS_QUOTA_WINDOW_MS),
        endDate: now,
      };
    }

    return {
      mode: "lifetime",
      label: "lifetime",
    };
  }

  private buildDailyResetRange(resetAt: string, timezoneOffsetMinutes: number, now: Date): { startDate: Date } {
    const [hoursText, minutesText] = resetAt.split(":");
    const hours = Number(hoursText);
    const minutes = Number(minutesText);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes))
      throw new BadRequestError("resetAt must be in HH:mm format", undefined, {
        messageKey: "relayToken.invalidResetAt",
      });

    const shiftedNowMs = now.getTime() + timezoneOffsetMinutes * 60 * 1000;
    const shiftedNow = new Date(shiftedNowMs);
    const anchor = new Date(shiftedNow);
    anchor.setUTCHours(hours, minutes, 0, 0);
    if (anchor.getTime() > shiftedNow.getTime()) anchor.setUTCDate(anchor.getUTCDate() - 1);

    return {
      startDate: new Date(anchor.getTime() - timezoneOffsetMinutes * 60 * 1000),
    };
  }

  private formatTimezoneOffset(offsetMinutes: number): string {
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const absoluteMinutes = Math.abs(offsetMinutes);
    const hours = String(Math.floor(absoluteMinutes / 60)).padStart(2, "0");
    const minutes = String(absoluteMinutes % 60).padStart(2, "0");
    return `${sign}${hours}:${minutes}`;
  }

  private async getRequestedUsageSummaryTargets(
    actorUserId: string,
    tokenIds: string[],
    targetUserId?: string,
    permission: Permission = Permission.RELAY_TOKEN_MANAGE_OTHERS_READ,
  ): Promise<RelayTokenUsageSummaryTarget[]> {
    const userId = await this.resolveManagedUserId(actorUserId, targetUserId, permission);
    const tokens = await this.relayTokenRepo.findUsageSummaryTargetsByIds(userId, tokenIds);
    const tokenMap = new Map(tokens.map((token) => [token.id, token]));

    return tokenIds
      .map((id) => tokenMap.get(id))
      .filter((token): token is RelayTokenUsageSummaryTarget => Boolean(token));
  }

  private getQuotaWindowUsageKey(relayTokenId: string, quotaWindowHours: number): string {
    return `${relayTokenId}:${round4(quotaWindowHours)}`;
  }

  private getQuotaWindowConsumed(summary: RelayTokenUsageAggregate | undefined, unit: RelayTokenQuotaUnit): number {
    if (!summary) return 0;
    if (unit === "request") return summary.requestCount;
    if (unit === "token") return summary.totalTokens;
    return round4(summary.chargedAmount + summary.coveredAmount);
  }

  private isQuotaExceeded(consumed: number, limit: number, unit: RelayTokenQuotaUnit): boolean {
    if (unit === "amount") return round4(consumed) + RELAY_TOKEN_QUOTA_COMPARE_EPSILON >= round4(limit);
    return Math.floor(consumed) >= Math.floor(limit);
  }

  private normalizeConsumedQuotaValue(value: number, unit: RelayTokenQuotaUnit): number {
    if (unit === "amount") return round4(Math.max(0, value));
    return Math.max(0, Math.floor(value));
  }

  private async buildQuotaWindowUsageMap(
    tokens: Array<{
      id: string;
      quotaWindows: Array<Pick<RelayTokenWithRelations["quotaWindows"][number], "quotaWindowHours">>;
    }>,
  ): Promise<Map<string, RelayTokenUsageAggregate>> {
    const relayTokenIds = [...new Set(tokens.map((token) => token.id).filter(Boolean))];
    if (relayTokenIds.length === 0) return new Map();

    const uniqueWindowHours = [
      ...new Set(
        tokens.flatMap((token) =>
          Array.isArray(token.quotaWindows)
            ? token.quotaWindows
                .map((quotaWindow) => round4(Number(quotaWindow.quotaWindowHours)))
                .filter((quotaWindowHours) => Number.isFinite(quotaWindowHours) && quotaWindowHours > 0)
            : [],
        ),
      ),
    ];

    if (uniqueWindowHours.length === 0) return new Map();

    const now = new Date();
    const aggregateResults = await Promise.all(
      uniqueWindowHours.map(async (quotaWindowHours) => {
        const startDate = new Date(now.getTime() - quotaWindowHours * MONTHLY_PASS_QUOTA_WINDOW_MS);
        const aggregates = await this.relayUsageRepo.aggregateByRelayTokenIds(relayTokenIds, startDate, now);
        return [quotaWindowHours, aggregates] as const;
      }),
    );

    const quotaWindowUsageMap = new Map<string, RelayTokenUsageAggregate>();
    for (const [quotaWindowHours, aggregates] of aggregateResults)
      for (const aggregate of aggregates)
        quotaWindowUsageMap.set(this.getQuotaWindowUsageKey(aggregate.relayTokenId, quotaWindowHours), aggregate);

    return quotaWindowUsageMap;
  }

  private buildCopyName(baseName: string, reservedNames: Set<string>): string {
    for (const candidate of relayTokenCopyNames(baseName)) {
      if (!reservedNames.has(candidate)) {
        reservedNames.add(candidate);
        return candidate;
      }
    }
    // The shared generator throws when no bounded candidate remains.
    throw new BadRequestError("Unable to generate a unique relay token name", undefined, {
      messageKey: "relayToken.nameGenerationFailed",
    });
  }

  private toSwitchLogDto(log: any): RelayChannelSwitchLogDto {
    return {
      id: log.id,
      relayTokenId: log.relayTokenId,
      fromDisplayChannelId: log.fromDisplayChannelId || undefined,
      fromDisplayChannelName: log.fromDisplayChannelName || undefined,
      toDisplayChannelId: log.toDisplayChannelId || undefined,
      toDisplayChannelName: log.toDisplayChannelName || undefined,
      triggerStatusCode: log.triggerStatusCode ?? undefined,
      triggerError: log.triggerError ?? undefined,
      attemptNumber: log.attemptNumber,
      requestPath: log.requestPath,
      method: log.method,
      modelName: log.modelName ?? undefined,
      createTime: log.createTime,
    };
  }

  private async normalizeChannelConfiguration(
    actorUserId: string,
    channelId?: string,
    channelConfigs?: Array<{ channelId: string; priority: number }>,
  ): Promise<{ defaultChannelId: string; channelConfigs: Array<{ channelId: string; priority: number }> }> {
    const normalizedConfigs =
      channelConfigs && channelConfigs.length > 0
        ? [...channelConfigs]
            .sort((a, b) => a.priority - b.priority)
            .map((config, index) => ({ channelId: config.channelId, priority: index }))
        : channelId
          ? [{ channelId, priority: 0 }]
          : [];

    if (normalizedConfigs.length === 0)
      throw new BadRequestError("At least one relay channel must be configured", undefined, {
        messageKey: "relayToken.atLeastOneChannelRequired",
      });
    await this.assertChannelsExist(
      actorUserId,
      normalizedConfigs.map((config) => config.channelId),
    );
    return { defaultChannelId: normalizedConfigs[0].channelId, channelConfigs: normalizedConfigs };
  }

  private buildDuplicatedTokenName(baseName?: string | null, reservedNames?: Set<string>): string | undefined {
    const normalizedName = String(baseName || "").trim();
    if (!normalizedName) return undefined;
    return this.buildCopyName(normalizedName, reservedNames || new Set<string>());
  }

  private async getVisibleNameSet(userId: string): Promise<Set<string>> {
    const tokens = await this.relayTokenRepo.findByUserIdWithRelations(userId);
    return new Set(tokens.map((token) => token.name?.trim()).filter(Boolean) as string[]);
  }

  private async getOrderedTokensByIds(
    actorUserId: string,
    ids: string[],
    includeDisabled: boolean,
    targetUserId?: string,
    permission: Permission = Permission.RELAY_TOKEN_MANAGE_OTHERS_READ,
  ): Promise<RelayTokenWithRelations[]> {
    const userId = await this.resolveManagedUserId(actorUserId, targetUserId, permission);
    const uniqueIds = [...new Set(ids)];
    const tokens = await this.relayTokenRepo.findWithRelationsByIds(
      uniqueIds,
      includeDisabled ? [MANAGED_STATUS.ENABLED, MANAGED_STATUS.DISABLED] : [MANAGED_STATUS.ENABLED],
      userId,
    );

    if (tokens.length !== uniqueIds.length)
      throw new NotFoundError("One or more relay tokens were not found", undefined, {
        messageKey: "relayToken.batchNotFound",
      });

    const tokenMap = new Map(tokens.map((token) => [token.id, token]));
    return uniqueIds.map((id) => tokenMap.get(id)!).filter(Boolean);
  }

  private async resolveImportedTokenValue(
    preferredToken?: string | null,
    reservedTokens: Set<string> = new Set<string>(),
    tx?: RelayTokenTransactionClient,
  ): Promise<string> {
    const normalizedToken = String(preferredToken || "").trim();
    const reserved = (value: string) =>
      plaintextCredentialValues(value, "relayToken").some((candidate) => reservedTokens.has(candidate));
    if (
      normalizedToken &&
      !reserved(normalizedToken) &&
      !(await this.relayTokenRepo.isCredentialOccupied(normalizedToken, tx))
    ) {
      reservedTokens.add(normalizedToken);
      return normalizedToken;
    }

    let generatedToken = this.generateRelayTokenValue();
    while (reserved(generatedToken) || (await this.relayTokenRepo.isCredentialOccupied(generatedToken, tx)))
      generatedToken = this.generateRelayTokenValue();

    reservedTokens.add(generatedToken);
    return generatedToken;
  }

  private async createTokenFromImportData(
    actorUserId: string,
    userId: string,
    data: RelayTokenImportItemDto,
    reservedTokens: Set<string> = new Set<string>(),
    tx?: RelayTokenTransactionClient,
  ): Promise<RelayTokenWithRelations> {
    const modelMapping = prepareRelayTokenModelMapping(data);
    const automaticPoolId = data.routingMode === "automatic-pool" ? data.automaticProxyPoolChannelId : undefined;
    const automaticPool = automaticPoolId
      ? await this.assertAutomaticProxyPool(automaticPoolId, actorUserId)
      : undefined;
    const blockedAutomaticProxyPoolChannelIds = automaticPool
      ? this.normalizeBlockedAutomaticProxyPoolChannelIds(automaticPool, data.blockedAutomaticProxyPoolChannelIds)
      : [];
    const normalizedConfig =
      data.routingMode === "composite" || automaticPoolId
        ? { defaultChannelId: undefined, channelConfigs: [] }
        : await this.normalizeChannelConfiguration(actorUserId, data.channelId, data.channelConfigs);

    const hasCustomToken = Boolean(data.token?.trim());
    if (hasCustomToken) {
      await this.checkCustomKeyPermission(actorUserId);
      if (!(await this.canBypassCustomKeyLimits(actorUserId, userId))) {
        await this.assertCustomKeyLimit(userId);
        await this.assertCustomKeySetRateLimit(userId);
      }
    }

    const tokenValue = await this.resolveImportedTokenValue(data.token, reservedTokens, tx);
    const isCustomKey = hasCustomToken;
    const canonicalTokenValue = toCanonicalCredential(tokenValue, "relayToken");

    const create: RelayTokenCreateInput = {
      userId,
      status: data.enabled === false ? MANAGED_STATUS.DISABLED : MANAGED_STATUS.ENABLED,
      name: data.name?.trim() || undefined,
      token: canonicalTokenValue,
      legacyToken: tokenValue !== canonicalTokenValue ? tokenValue : undefined,
      isCustomKey,
      expiresAt: this.normalizeOptionalExpiresAt(data.expiresAt) ?? undefined,
      channelId: normalizedConfig.defaultChannelId,
      routingMode: data.routingMode === "composite" ? "composite" : automaticPoolId ? "automatic-pool" : "ordered",
      memberTokenConfigs: data.memberTokenConfigs,
      streamConfig: data.streamConfig,
      automaticProxyPoolChannelId: automaticPoolId,
      blockedAutomaticProxyPoolChannelIds,
      channelConfigs: normalizedConfig.channelConfigs,
      failoverConfig:
        data.failoverConfig ??
        (data.routingMode === "composite" ? this.compositeFailover(data.memberTokenConfigs?.length ?? 0) : undefined),
      quotaLimit: data.quotaLimit ?? undefined,
      quotaWindows: this.normalizeQuotaWindows(data.quotaWindows),
      allowedModels: data.allowedModels?.trim() || undefined,
      requestFormatTransforms: normalizeRequestFormatTransforms(data.requestFormatTransforms),
      normalizerConfig: data.normalizerConfig
        ? normalizeRelayTokenNormalizerConfig(data.normalizerConfig)
        : DEFAULT_RELAY_TOKEN_NORMALIZER_CONFIG,
      contentSafetyConfig: data.contentSafetyConfig ?? undefined,
      ipWhitelist: this.normalizeOptionalIpWhitelist(data.ipWhitelist),
      ...modelMapping,
    };
    await this.validateNewTokenMappingScope(create, actorUserId, tx);
    return this.relayTokenRepo.create(create, tx);
  }

  private async legacyMappingScopeChannels(
    ids: readonly string[],
    actorUserId: string,
    userId: string,
    tx?: RelayTokenTransactionClient,
  ) {
    const { RelayTokenUpdateAdmissionRepository } = await import(
      "@/store/relay/relay-token-update-admission.repository"
    );
    return RelayTokenUpdateAdmissionRepository.getInstance().legacyMappingChannelVisibility(
      ids,
      actorUserId,
      userId,
      tx,
    );
  }

  private async validateNewTokenMappingScope(
    create: RelayTokenCreateInput,
    actorUserId: string,
    tx?: RelayTokenTransactionClient,
  ) {
    await validateRelayTokenSavedModelMappingScope(
      {
        id: createId(),
        userId: create.userId,
        status: create.status ?? 1,
        routingMode: create.routingMode ?? "ordered",
        channelId: create.channelId ?? null,
        automaticProxyPoolChannelId: create.automaticProxyPoolChannelId ?? null,
        blockedAutomaticProxyPoolChannelIds: create.blockedAutomaticProxyPoolChannelIds ?? null,
        modelMappingRules: (create.modelMappingRules ?? null) as unknown as import("@prisma/client").Prisma.JsonValue,
        channelConfigs: create.channelConfigs ?? [],
        memberTokenConfigs: create.memberTokenConfigs ?? [],
      },
      {},
      tx,
      (ids) => this.legacyMappingScopeChannels(ids, actorUserId, create.userId, tx),
    );
  }

  private toQuotaWindowDtos(
    quotaWindows: Array<any> | undefined,
    quotaWindowUsageMap?: Map<string, RelayTokenUsageAggregate>,
    relayTokenId?: string,
  ): RelayTokenQuotaWindowDto[] {
    if (!Array.isArray(quotaWindows)) return [];

    return quotaWindows.map((quotaWindow) => {
      const quotaLimit = Number(quotaWindow.quotaLimit);
      const quotaUnit = normalizeQuotaUnit(quotaWindow.quotaUnit);
      const quotaWindowHours = Number(quotaWindow.quotaWindowHours);
      const aggregate =
        relayTokenId && quotaWindowUsageMap
          ? quotaWindowUsageMap.get(this.getQuotaWindowUsageKey(relayTokenId, quotaWindowHours))
          : undefined;
      const usedQuota = this.normalizeConsumedQuotaValue(this.getQuotaWindowConsumed(aggregate, quotaUnit), quotaUnit);
      const remainingQuota = this.normalizeConsumedQuotaValue(Math.max(quotaLimit - usedQuota, 0), quotaUnit);
      const quotaUsagePercent = quotaLimit > 0 ? (usedQuota / quotaLimit) * 100 : undefined;

      return {
        id: quotaWindow.id,
        quotaLimit,
        quotaUnit,
        quotaWindowHours,
        usedQuota,
        remainingQuota,
        quotaUsagePercent,
        isQuotaExceeded: this.isQuotaExceeded(usedQuota, quotaLimit, quotaUnit),
      };
    });
  }

  private normalizeQuotaWindows(quotaWindows?: RelayTokenQuotaWindowInputDto[]) {
    if (!quotaWindows?.length) return [];

    const seenRuleKeys = new Set<string>();
    const normalizedWindows = quotaWindows.map((quotaWindow) => {
      const quotaUnit = normalizeQuotaUnit(quotaWindow.quotaUnit);
      const quotaLimit = Number(quotaWindow.quotaLimit);
      const quotaWindowHours = normalizeQuotaWindowHours(Number(quotaWindow.quotaWindowHours));

      validateQuotaValue("quotaLimit", quotaLimit, quotaUnit);

      const ruleKey = `${quotaUnit}:${quotaWindowHours}`;
      if (seenRuleKeys.has(ruleKey))
        throw new BadRequestError("quotaWindowHours + quotaUnit must be unique", undefined, {
          messageKey: "monthlyPass.quotaWindowUnique",
        });
      seenRuleKeys.add(ruleKey);

      return {
        quotaLimit: normalizeQuotaValue(quotaLimit, quotaUnit),
        quotaUnit,
        quotaWindowHours,
      };
    });

    return normalizedWindows.sort((a, b) => {
      if (a.quotaWindowHours !== b.quotaWindowHours) return a.quotaWindowHours - b.quotaWindowHours;
      return a.quotaUnit.localeCompare(b.quotaUnit);
    });
  }

  private async assertChannelsExist(actorUserId: string, channelIds: string[]): Promise<void> {
    const uniqueChannelIds = [...new Set(channelIds)];
    const channels = await this.relayChannelRepo.listActiveByIds(uniqueChannelIds);
    if (channels.length !== uniqueChannelIds.length) {
      const foundIds = new Set(channels.map((channel) => channel.id));
      const missingIds = uniqueChannelIds.filter((id) => !foundIds.has(id));
      throw new BadRequestError(`Relay channel not found or disabled: ${missingIds.join(", ")}`, undefined, {
        messageKey: "relayToken.channelNotFoundOrDisabled",
        messageParams: { count: missingIds.length },
      });
    }

    const automaticPoolIds = channels
      .filter((channel) => channel.channelType === "automatic-proxy-pool")
      .map((channel) => channel.id);
    if (automaticPoolIds.length)
      throw new BadRequestError(
        `Automatic proxy pools can only be configured in automatic routing mode: ${automaticPoolIds.join(", ")}`,
        undefined,
        { messageKey: "relayToken.automaticPoolModeOnly" },
      );

    await Promise.all(
      uniqueChannelIds.map((channelId) =>
        this.relayChannelService.assertChannelBusinessSelectableById(channelId, actorUserId),
      ),
    );
  }

  private generateRelayTokenValue(): string {
    return generateRelayTokenValue();
  }

  private normalizeOptionalIpWhitelist(value?: string | null): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;

    const rawEntries = splitIpWhitelistEntries(value);
    if (rawEntries.length === 0) return null;

    for (const entry of rawEntries)
      if (!isValidIpWhitelistEntry(entry))
        throw new BadRequestError(`Invalid ipWhitelist entry: ${entry}`, undefined, {
          messageKey: "relayToken.invalidIpWhitelistEntry",
        });

    const normalizedEntries = normalizeIpWhitelistEntries(value);
    return normalizedEntries.length ? normalizedEntries.join("\n") : null;
  }
}
