import { resolveProbeCustomerFacingTargets, type RelayChannelProbeTopologyItem } from "./relay-probe-topology";
export { resolveProbeCustomerFacingTargets, type RelayChannelProbeTopologyItem } from "./relay-probe-topology";
import { RelayProbeRunApplyRepository } from "@/store/relay/relay-probe-run-apply.repository";
import { RelayProbeRoundRepository } from "@/store/relay/relay-probe-round.repository";
import { RelayProbeConfigurationRepository } from "@/store/relay/relay-probe-configuration.repository";
import { saveRelayProbeConfigurationSchema } from "@/api/schema/relay/relay-channel-probe.schema";
import type {
  SaveRelayProbeConfigurationRequest,
  SaveRelayProbeConfigurationResponse,
  RelayProbeOverviewPageDto,
  RelayProbeOverviewQueryDto,
  RelayProbeMemberPageDto,
} from "@/api/dto/relay/relay-channel-probe.dto";
import { RelayProbeScheduledAuthorityService } from "./relay-probe-scheduled-authority.service";
import {
  buildProbePricingSnapshot,
  fingerprintProbePricing,
  defaultProbeEndpoint,
  requiresLargeMultiplierConfirmation,
  resolveProbeModelPricing,
} from "./relay-probe-pricing";
export {
  defaultProbeEndpoint,
  requiresLargeMultiplierConfirmation,
  resolveProbeModelPricing,
} from "./relay-probe-pricing";
import { RELAY_PROBE_APPLY_POLICY } from "@/constant/relay-probe";
import { RelayProbeTargetConfigureRepository } from "@/store/relay/relay-probe-target-configure.repository";
import { platformRelayProbeAccountArn } from "@/iam/resources/platform-relay-probe-resources";
import { RelayProbeAccountBindingRepository } from "@/store/relay/relay-probe-account-binding.repository";
import { RelayProbeProfileCopyRepository } from "@/store/relay/relay-probe-profile-copy.repository";
import { RELAY_PROBE_BATCH_POLICY } from "@/constant/relay-probe";
import { RelayProbeBatchTargetRepository } from "@/store/relay/relay-probe-batch-target.repository";
import { translateMessage, DEFAULT_BACKEND_LOCALE } from "@/locales";
import { captureIamAccessKeyRevision } from "@/store/users/iam-access-key-authority";
import { PlatformManagementReadRepository } from "@/store/system/platform-management-read.repository";
import { assertProbeRunExecution, withProbeRunExecution } from "./relay-probe-execution-context";
import { RelayProbeRunAdmissionStore } from "./relay-probe-run-admission";
import { RelayProbeRunExecutionIamService } from "./relay-probe-run-execution-iam.service";
import { RelayProbeRunCreateRepository } from "@/store/relay/relay-probe-run-create.repository";
import { requestTransportConditionContext } from "@/iam/request/condition-context";
import { getIamPrincipal } from "@/iam/request/principal-context";
import {
  createRelayChannelProbeRunBodySchema,
  createRelayChannelProbeRunsBodySchema,
  copyRelayChannelProbeProfileBodySchema,
  bindRelayChannelProbeAccountsBodySchema,
  configureRelayChannelProbeTargetsBodySchema,
  applyRelayChannelProbeRunsBodySchema,
} from "@/api/schema/relay/relay-channel-probe.schema";
import { RELAY_PROBE_QUEUE_POLICY, relayProbeQueueSlotKey } from "./relay-channel-probe-queue-policy";
import {
  RelayProbeRunResetRepository,
  type RelayProbeQueueSnapshot,
} from "@/store/relay/relay-probe-run-reset.repository";
import { createId } from "@paralleldrive/cuid2";
import {
  RelayProbeProfileSaveRepository,
  type RelayProbeProfileSaveMetadata,
} from "@/store/relay/relay-probe-profile-save.repository";
import type { RelayProbeProfileReadRecord } from "@/store/relay/relay-probe-profile-read.repository";
import {
  RelayProbeOverviewReadRepository,
  type RelayProbeOverviewRecord,
  type ProbeOverviewReadWindow,
} from "@/store/relay/relay-probe-overview-read.repository";
import { RelayProbeProfileDeleteRepository } from "@/store/relay/relay-probe-profile-delete.repository";
import { RelayProbeProfileReadRepository } from "@/store/relay/relay-probe-profile-read.repository";
import { RelayProbeMutationIamService } from "./relay-probe-mutation-iam.service";
import { RelayProbeRunHistoryMutationRepository } from "@/store/relay/relay-probe-run-history-mutation.repository";
import {
  clearRelayChannelProbeRunHistoryQuerySchema,
  upsertRelayChannelProbeProfileBodySchema,
} from "@/api/schema/relay/relay-channel-probe.schema";
import { platformRelayChannelArn } from "@/iam/resources/platform-relay-channel-resources";
import { iamAccountDenied } from "@/store/users/iam-account-principal";
import { RelayProbeReadIamService } from "./relay-probe-read-iam.service";
import { RelayProbeRunHistoryReadRepository } from "@/store/relay/relay-probe-run-history-read.repository";
import { relayChannelProbeRunsQuerySchema } from "@/api/schema/relay/relay-channel-probe.schema";
import { RelayProbeLatestRunReadIamService } from "./relay-probe-latest-run-read-iam.service";
import type { RelayProbeRunPublicRecord } from "@/store/relay/relay-probe-run-public-select";
import type { TypedRequest } from "@/types/express";
import { configureAIOutboundAgents } from "@/services/infrastructure/ai-http-agent-pool";
import { getAIResourceConfig } from "@/services/infrastructure/ai-resource-config.service";
import { AIResourceService, aiResourceContext } from "@/services/infrastructure/ai-resource.service";
import axios from "axios";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "crypto";
import type { Prisma, RelayChannel, RelayProbeRoundTarget, RelayChannelProbeProfile } from "@prisma/client";
import { env } from "@/config/env";
import { assertSafeOutboundUrl } from "@/util/developer-outbound-url";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  LockBackendUnavailableError,
  NotFoundError,
} from "@/util/errors";
import { RelayChannelService } from "./relay-channel.service";
import { RelayConfigService } from "./relay-config.service";
import { computeMultiplierForTime } from "./time-period-multiplier.service";
import { resolveContextLengthMultiplier, type ContextLengthMultiplierRule } from "./context-length-multiplier.service";
import { RelayChannelProbeLockService } from "./relay-channel-probe-lock.service";
import { RedisService } from "@/services/infrastructure/redis.service";
import { PermissionService } from "@/services/users/permission.service";
import { Permission } from "@/constant/permission";
import { RelayChannelProbeAccountService, type ProbeStaticCredential } from "./relay-channel-probe-account.service";
import { readProbeJsonPath, interpolateRequiredProbeVariables } from "./probe-workflow.util";
export { readProbeJsonPath, interpolateRequiredProbeVariables } from "./probe-workflow.util";
import { RelayChannelProbeAccountRepository } from "@/store/relay/relay-channel-probe-account.repository";
import { RelayChannelRepository } from "@/store/relay/relay-channel.repository";
import { RELAY_CHANNEL_STATUS } from "@/constant/relay-channel";
import logger from "@/util/logger";
import {
  RelayChannelProbeRepository,
  type RelayChannelProbeProfileRecord,
  type RelayChannelProbeRunRecord,
} from "@/store/relay/relay-channel-probe.repository";
import {
  DEFAULT_CACHE_CREATION_MULTIPLIER,
  DEFAULT_CACHE_READ_MULTIPLIER,
  TOKEN_PRICE_DIVISOR,
} from "@/constant/pricing";
import {
  extractTokenUsageMetrics,
  hasTokenValue,
  normalizeTokenBreakdown,
  resolveFreshInputTokens,
} from "@/util/token-usage.util";
import {
  parseAllowedModelsJson,
  parseRelayRequestFormats,
  supportsRelayRequestFormat,
  type RelayConfiguredRequestFormat,
  type RelayProbeFormat,
  type RelayRequestFormat,
} from "@quyan/shared";
import type {
  ApplyRelayChannelProbeRunsRequest,
  ApplyRelayChannelProbeRunsResponse,
  CopyRelayChannelProbeProfileRequest,
  CopyRelayChannelProbeProfileResponse,
  CreateRelayChannelProbeRunRequest,
  CreateRelayChannelProbeRunsRequest,
  CreateRelayChannelProbeRunsResponse,
  ClearRelayChannelProbeRunHistoryResponse,
  RelayChannelProbeOverviewItemDto,
  RelayChannelProbeMemberDto,
  RelayChannelProbeTargetDto,
  RelayChannelProbeLatestRunDto,
  RelayChannelProbeLatestRunRequest,
  RelayChannelProbeProfileDto,
  RelayChannelProbeRunDto,
  RelayChannelProbeRunHistoryScope,
  RelayChannelProbeWorkflowStepDto,
  RelayChannelProbeCostBreakdownDto,
  RelayChannelProbeEndpoint,
  RelayChannelProbeCacheMode,
  RelayChannelProbeCalibrationStatus,
  RelayChannelProbeSampleDto,
  UpsertRelayChannelProbeProfileRequest,
  ConfigureRelayChannelProbeTargetsRequest,
  ConfigureRelayChannelProbeTargetsResponse,
  BindRelayChannelProbeAccountsRequest,
  RelayChannelProbeTargetConfigDto,
} from "@/api/dto/relay/relay-channel-probe.dto";
import type { RelayChannelMemberDto, RelayChannelType } from "@/api/dto/relay/relay-channel.dto";
import type { ModelPricingItemDto } from "@/api/dto/relay/relay-config.dto";

// Upstream authentication, balance ledgers, and low-priority probe requests
// can legitimately be slow. This is a per-request timeout, not a retry delay.
const PROBE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const PROBE_LOCK_ACQUIRE_TIMEOUT_MS = 5 * 60 * 1000;
const RUN_LEASE_MS = 6 * 60 * 1000;
const SUGGESTION_MAX_AGE_MS = RELAY_PROBE_APPLY_POLICY.suggestionMaxAgeMs;
const RUN_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const GROUP_LOCK_TIMEOUT_MS = 5 * 60 * 1000;

// Upstream billing ledgers are commonly eventually consistent. Keep both
// snapshots outside the actual model request by a small, deterministic window
// while the channel write lock is held, so an in-app request cannot distort a
// calibration run between its two balance reads.
const PROBE_BEFORE_REQUEST_SETTLEMENT_DELAY_MS = 1_000;
const PROBE_BALANCE_SETTLEMENT_POLL_MS = 2_000;
const PROBE_BALANCE_SETTLEMENT_TIMEOUT_MS = 30_000;
const MIN_VERIFIED_SAMPLE_COUNT = 3;
const MAX_ACCEPTED_SAMPLE_SPREAD = 0.2;
const LARGE_MULTIPLIER_CHANGE_RATIO = RELAY_PROBE_APPLY_POLICY.largeChangeRatio;

type ProbeProfileRecord = RelayChannelProbeProfileRecord;
type ProbeRunRecord = RelayChannelProbeRunRecord;

type ProbeCompatibilityMetadata = Pick<RelayChannel, "allowedFormats" | "allowedModels"> & {
  upstreamConfigured: boolean;
};
type ProbeFormat = RelayProbeFormat;
type ConfiguredProbeFormat = RelayConfiguredRequestFormat;
type ProbeBalanceSnapshot = { balance: number; observedAt: string };
type RelayChannelWithProbeMembers = RelayChannel & {
  pooledChildren?: RelayChannel[];
  poolMembers?: Array<{ enabled: boolean; memberChannel?: RelayChannel | null }>;
};
type ProbePoolMember = { channel: RelayChannel; membershipEnabled: boolean };

/** Keep probe format availability aligned with the channel request-format contract. */
export function resolveAllowedProbeFormats(value: string | null | undefined): ConfiguredProbeFormat[] {
  return parseRelayRequestFormats(value);
}

const isProbeableChannelType = (channelType: RelayChannelType | undefined): boolean =>
  channelType === "standalone" || channelType === "pooled";

export function resolveProbeBillableInputTokens(
  requestTokens: number,
  cacheReadTokens: number,
  cacheCreationTokens: number,
  inputIncludesCacheRead: boolean,
): number {
  return resolveFreshInputTokens(requestTokens, cacheReadTokens, cacheCreationTokens, inputIncludesCacheRead);
}

export function assertProbeEndpointCompatibility(endpoint: RelayChannelProbeEndpoint, format: ProbeFormat): void {
  const compatible = isProbeEndpointCompatible(endpoint, format);
  if (!compatible)
    throw new BadRequestError("探针接口与请求格式不兼容", undefined, {
      messageKey: "relayChannelProbe.apiFormatIncompatible",
    });
}

export function isProbeEndpointCompatible(endpoint: RelayChannelProbeEndpoint, format: ProbeFormat): boolean {
  return (
    (endpoint === "openai-chat-completions" && (format === "openai" || format === "openai-chat-completions")) ||
    (endpoint === "openai-responses" && format === "openai-responses") ||
    (endpoint === "anthropic-messages" && format === "anthropic") ||
    (endpoint === "gemini-generate-content" && format === "gemini")
  );
}

export function normalizeProbeEndpoint(
  endpoint: string | null | undefined,
  format: ProbeFormat,
): RelayChannelProbeEndpoint {
  const candidate = endpoint as RelayChannelProbeEndpoint;
  return isProbeEndpointCompatible(candidate, format) ? candidate : defaultProbeEndpoint(format);
}

/** Minimal billable request body used when an older profile has no request payload yet. */
export function createDefaultProbePayload(
  format: ProbeFormat,
  endpoint: RelayChannelProbeEndpoint = defaultProbeEndpoint(format),
): Record<string, unknown> {
  const prompt = "Reply with OK.";
  if (endpoint === "openai-responses") {
    return {
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      max_output_tokens: 1,
    };
  }
  if (format === "anthropic") {
    return { max_tokens: 1, messages: [{ role: "user", content: prompt }] };
  }
  if (format === "gemini") {
    return { contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 1 } };
  }
  return { messages: [{ role: "user", content: prompt }], max_tokens: 1 };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Adds a unique probe marker where each supported upstream format treats it as
 * a highest-priority instruction. The caller owns the original JSON payload.
 */
export function injectProbeCacheBuster(
  sourcePayload: Record<string, unknown>,
  format: ProbeFormat,
  cacheBusterId: string,
  endpoint: RelayChannelProbeEndpoint = defaultProbeEndpoint(format),
): Record<string, unknown> | undefined {
  const payload = structuredClone(sourcePayload);
  const marker = `[probe-cache-buster:${cacheBusterId}]`;

  if (endpoint === "openai-responses") {
    if (typeof payload.input === "string") {
      payload.input = `${marker}\n${payload.input}`;
      return payload;
    }
    if (!Array.isArray(payload.input)) return undefined;
    payload.input = [{ role: "developer", content: [{ type: "input_text", text: marker }] }, ...payload.input];
    return payload;
  }

  if (format === "openai" || format === "openai-chat-completions") {
    if (!Array.isArray(payload.messages)) return undefined;
    payload.messages = [{ role: "system", content: marker }, ...payload.messages];
    return payload;
  }

  if (format === "anthropic") {
    if (payload.system == null) {
      payload.system = marker;
      return payload;
    }
    if (typeof payload.system === "string") {
      payload.system = `${marker}\n${payload.system}`;
      return payload;
    }
    if (Array.isArray(payload.system)) {
      payload.system = [{ type: "text", text: marker }, ...payload.system];
      return payload;
    }
    return undefined;
  }

  if (payload.systemInstruction == null) {
    payload.systemInstruction = { parts: [{ text: marker }] };
    return payload;
  }
  if (!isRecord(payload.systemInstruction) || !Array.isArray(payload.systemInstruction.parts)) return undefined;
  payload.systemInstruction = {
    ...payload.systemInstruction,
    parts: [{ text: marker }, ...payload.systemInstruction.parts],
  };
  return payload;
}

/**
 * Adds deterministic, inert text to an existing user prompt so a balance
 * ledger with coarse precision can observe a real charge. It only changes a
 * supported text field and returns undefined for opaque custom payloads.
 */
export function injectProbeMeasurementInput(
  sourcePayload: Record<string, unknown>,
  format: ProbeFormat,
  measurementInputTokens: number,
  endpoint: RelayChannelProbeEndpoint = defaultProbeEndpoint(format),
): Record<string, unknown> | undefined {
  if (measurementInputTokens <= 0) return structuredClone(sourcePayload);
  const payload = structuredClone(sourcePayload);
  const padding = `\n[probe-measurement]\n${"calibration ".repeat(Math.ceil((measurementInputTokens * 4) / 12))}`;
  const appendContent = (content: unknown): unknown | undefined => {
    if (typeof content === "string") return `${content}${padding}`;
    if (!Array.isArray(content)) return undefined;
    const index = content.findIndex(
      (part) => isRecord(part) && typeof part.text === "string" && ["text", "input_text"].includes(String(part.type)),
    );
    if (index < 0) return undefined;
    return content.map((part, itemIndex) =>
      itemIndex === index
        ? { ...(part as Record<string, unknown>), text: `${String((part as Record<string, unknown>).text)}${padding}` }
        : part,
    );
  };
  const appendToMessages = (key: "messages" | "input"): boolean => {
    const messages = payload[key];
    if (!Array.isArray(messages)) return false;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!isRecord(message)) continue;
      const content = appendContent(message.content);
      if (content === undefined) continue;
      payload[key] = messages.map((item, itemIndex) =>
        itemIndex === index ? { ...(item as Record<string, unknown>), content } : item,
      );
      return true;
    }
    return false;
  };

  if (endpoint === "openai-responses") {
    if (typeof payload.input === "string") {
      payload.input = `${payload.input}${padding}`;
      return payload;
    }
    return appendToMessages("input") ? payload : undefined;
  }
  if (format === "openai" || format === "openai-chat-completions" || format === "anthropic")
    return appendToMessages("messages") ? payload : undefined;
  if (!Array.isArray(payload.contents)) return undefined;
  for (let index = payload.contents.length - 1; index >= 0; index -= 1) {
    const content = payload.contents[index];
    if (!isRecord(content) || !Array.isArray(content.parts)) continue;
    const partIndex = content.parts.findIndex((part) => isRecord(part) && typeof part.text === "string");
    if (partIndex < 0) continue;
    payload.contents = payload.contents.map((item, itemIndex) =>
      itemIndex === index
        ? {
            ...(item as Record<string, unknown>),
            parts: (content.parts as unknown[]).map((part, nestedIndex) =>
              nestedIndex === partIndex
                ? {
                    ...(part as Record<string, unknown>),
                    text: `${String((part as Record<string, unknown>).text)}${padding}`,
                  }
                : part,
            ),
          }
        : item,
    );
    return payload;
  }
  return undefined;
}

export function interpolateProbeVariables(value: unknown, variables: Record<string, string>): unknown {
  if (typeof value === "string")
    return value.replace(/\{\{([A-Za-z][A-Za-z0-9_.]*)\}\}/g, (_, key) => variables[key] ?? "");
  if (Array.isArray(value)) return value.map((item) => interpolateProbeVariables(item, variables));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        interpolateProbeVariables(item, variables),
      ]),
    );
  return value;
}

/**
 * Probe workflows contain credentials and extracted values. Unlike the generic
 * interpolation helper, never turn an absent value into an empty upstream
 * header, query parameter, or request body field.
 */
export function normalizeProbeNetworkError(message: string): string {
  return /invalid ip address:\s*undefined/i.test(message) ? "PROBE_NETWORK_CONFIGURATION_INVALID" : message;
}

export function calculateSuggestedProbeMultiplier(
  upstreamBalanceDelta: number,
  upstreamRateMultiplier: number,
  distributionMultiplier: number,
  baseLocalCost: number,
): number | undefined {
  const value = (upstreamBalanceDelta * upstreamRateMultiplier * distributionMultiplier) / baseLocalCost;
  if (
    !Number.isFinite(value) ||
    upstreamBalanceDelta <= 0 ||
    upstreamRateMultiplier <= 0 ||
    baseLocalCost <= 0 ||
    value < 0 ||
    value > 1000
  )
    return undefined;
  // A channel multiplier must never be rounded below the measured upstream cost.
  return Math.ceil((value - Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function waitForProbeSettlement(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** Uses the robust median absolute deviation rather than a mean/stddev pair, so a single bad ledger sample cannot bias calibration. */
export function findProbeOutlierIndexes(values: readonly number[], threshold = 3.5): Set<number> {
  if (values.length < 3) return new Set();
  const median = (items: readonly number[]) => {
    const ordered = [...items].sort((left, right) => left - right);
    const middle = Math.floor(ordered.length / 2);
    return ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
  };
  const center = median(values);
  const mad = median(values.map((value) => Math.abs(value - center)));
  // With zero MAD, equal samples form the baseline and every different value is a clear outlier.
  if (mad === 0) return new Set(values.flatMap((value, index) => (value === center ? [] : [index])));
  return new Set(
    values.flatMap((value, index) => (Math.abs((0.6745 * (value - center)) / mad) > threshold ? [index] : [])),
  );
}

/**
 * Strict validation is an explicit operator choice. The default retains every
 * comparable sample so a deliberate one-shot measurement can still produce a
 * usable suggestion; it never turns a malformed or non-comparable response
 * into a measurement.
 */
export function finalizeProbeCalibration(
  samples: RelayChannelProbeSampleDto[],
  strictCalibrationValidation: boolean,
): {
  accepted: RelayChannelProbeSampleDto[];
  discardedCount: number;
  calibrationStatus: RelayChannelProbeCalibrationStatus;
} {
  const candidates = samples.filter((sample) => sample.accepted && sample.suggestedMultiplier != null);
  if (strictCalibrationValidation) {
    const outlierIndexes = findProbeOutlierIndexes(candidates.map((sample) => sample.suggestedMultiplier!));
    for (const [index, sample] of candidates.entries()) {
      if (!outlierIndexes.has(index)) continue;
      sample.status = "discarded";
      sample.accepted = false;
      sample.errorMessage = "样本波动超出 MAD 3.5 阈值，已排除";
    }
  }
  const accepted = samples.filter((sample) => sample.accepted);
  const suggestedValues = accepted.flatMap((sample) =>
    sample.suggestedMultiplier == null ? [] : [sample.suggestedMultiplier],
  );
  const meanSuggestion = suggestedValues.length
    ? suggestedValues.reduce((sum, value) => sum + value, 0) / suggestedValues.length
    : 0;
  const relativeSpread =
    meanSuggestion > 0 && suggestedValues.length > 1
      ? (Math.max(...suggestedValues) - Math.min(...suggestedValues)) / meanSuggestion
      : 0;
  const calibrationStatus: RelayChannelProbeCalibrationStatus = strictCalibrationValidation
    ? samples.some((sample) => sample.status === "low_signal")
      ? "low-signal"
      : samples.some((sample) => sample.status === "settlement_timeout")
        ? "unstable"
        : accepted.length < MIN_VERIFIED_SAMPLE_COUNT
          ? "insufficient-samples"
          : relativeSpread <= MAX_ACCEPTED_SAMPLE_SPREAD
            ? "verified"
            : "unstable"
    : accepted.length > 0
      ? "verified"
      : samples.some((sample) => sample.status === "low_signal")
        ? "low-signal"
        : samples.some((sample) => sample.status === "settlement_timeout")
          ? "unstable"
          : "insufficient-samples";
  return {
    accepted,
    discardedCount: samples.filter((sample) => sample.status === "discarded").length,
    calibrationStatus,
  };
}

function averageProbeSampleValue(
  samples: readonly RelayChannelProbeSampleDto[],
  key: keyof RelayChannelProbeSampleDto,
) {
  const values = samples
    .map((sample) => sample[key])
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined;
}

/**
 * Axios treats an explicitly supplied empty object as a JSON request body. A
 * balance workflow normally uses GET and several upstreams reject even that
 * empty body (for example with HTTP 413). Omit it entirely unless the step is
 * a body-capable request with actual fields to send.
 */
export function getProbeWorkflowRequestBody(method: string, body: unknown): unknown {
  if (method.toUpperCase() === "GET" || method.toUpperCase() === "HEAD") return undefined;
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length === 0) return undefined;
  return body;
}

/** GET/HEAD balance reads must not retain stale body transport headers from imported templates. */
export function getProbeWorkflowHeaders(method: string, headers: Record<string, string>): Record<string, string> {
  if (method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD") return headers;
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !["content-length", "transfer-encoding"].includes(name.toLowerCase())),
  );
}

/** An ungrouped channel is its own scheduling scope; grouped channels serialize by group. */
export function getProbeSchedulingScope(channelId: string, probeGroup: string | null | undefined): string {
  const normalizedGroup = probeGroup?.trim().toLocaleLowerCase();
  return normalizedGroup ? `group:${normalizedGroup}` : `channel:${channelId}`;
}

/** Account and manual-group locks use a stable ordering across workers. */
export function resolveProbeLockScopes(probeGroup?: string | null, accountId?: string | null): string[] {
  return [
    ...(probeGroup
      ? ["probe-group:" + createHash("sha256").update(probeGroup.trim().toLocaleLowerCase()).digest("hex").slice(0, 32)]
      : []),
    ...(accountId ? [`probe-account:${accountId}`] : []),
  ].sort();
}

type ProbeUsage = {
  requestTokens: number;
  responseTokens: number;
  totalTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
};

/**
 * Probe URLs are configured as API base URLs. Some providers include the API
 * version in that base URL while others use the origin only, so avoid adding a
 * duplicate version segment in either case.
 */
export function buildProbeUpstreamEndpoint(
  upstreamUrl: string,
  format: ProbeFormat,
  model: string,
  endpoint: RelayChannelProbeEndpoint = defaultProbeEndpoint(format),
): string {
  assertProbeEndpointCompatibility(endpoint, format);
  const base = new URL(upstreamUrl);
  const endpointPath =
    endpoint === "openai-responses"
      ? "/v1/responses"
      : endpoint === "openai-chat-completions"
        ? "/v1/chat/completions"
        : format === "anthropic"
          ? "/v1/messages"
          : `/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const normalizedBasePath = base.pathname.replace(/\/+$/, "");
  const normalizedEndpointPath = endpointPath.replace(/^\/+/, "");
  const endpointWithLeadingSlash = `/${normalizedEndpointPath}`;
  const path =
    normalizedBasePath && endpointWithLeadingSlash.startsWith(`${normalizedBasePath}/`)
      ? endpointWithLeadingSlash.slice(normalizedBasePath.length)
      : endpointWithLeadingSlash;
  base.pathname = `${normalizedBasePath}/${path.replace(/^\/+/, "")}`.replace(/\/{2,}/g, "/");
  return base.toString();
}

export function assertProbeUsage(usage: ProbeUsage): void {
  if (usage.totalTokens > 0) return;
  throw new BadRequestError(
    "最小模型请求未返回可计费用量；请确认上游地址包含正确 API 版本、请求格式和模型。",
    undefined,
    { messageKey: "relayChannelProbe.minimalRequestNoBillableUsage" },
  );
}

function redactProbeErrorText(value: string): string {
  return value
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;"']+/gi, "$1 [REDACTED]")
    .replace(/([?&](?:api[_-]?key|key|token|authorization)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\b(?:sk|rk|dpk)_[A-Za-z0-9_-]+\b/gi, "[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 300);
}

function readProbeUpstreamMessage(data: unknown): string | undefined {
  if (typeof data === "string") return redactProbeErrorText(data) || undefined;
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const record = data as Record<string, unknown>;
  const direct = [record.message, record.msg, record.detail, record.error_description].find(
    (value): value is string => typeof value === "string" && Boolean(value.trim()),
  );
  if (direct) return redactProbeErrorText(direct) || undefined;
  const nestedError = record.error;
  if (typeof nestedError === "string") return redactProbeErrorText(nestedError) || undefined;
  if (!nestedError || typeof nestedError !== "object" || Array.isArray(nestedError)) return undefined;
  const nested = nestedError as Record<string, unknown>;
  const nestedMessage = [nested.message, nested.msg, nested.detail].find(
    (value): value is string => typeof value === "string" && Boolean(value.trim()),
  );
  return nestedMessage ? redactProbeErrorText(nestedMessage) || undefined : undefined;
}

/** Formats upstream failures without exposing credentials, response bodies, or query parameters. */
export function formatProbeUpstreamError(
  status: number | undefined,
  requestUrl: string | undefined,
  responseData: unknown,
): string {
  let endpoint = "";
  if (requestUrl) {
    try {
      endpoint = new URL(requestUrl).pathname;
    } catch {
      endpoint = "";
    }
  }
  const parts = [
    status ? `上游响应 HTTP ${status}${endpoint ? `（${endpoint}）` : ""}` : "上游请求失败",
    readProbeUpstreamMessage(responseData),
  ].filter((value): value is string => Boolean(value));
  const details = parts.join("：");
  if (
    status === 403 &&
    /(?:\bip\b|IP|地址).{0,80}(?:white|allow|permit|白名单|允许|访问)|(?:white|allow|permit|白名单|允许访问).{0,80}(?:\bip\b|IP|地址)/i.test(
      details,
    )
  )
    parts.push("上游令牌 IP 白名单拒绝：请在上游将本服务端的公网出口 IP 加入允许列表；浏览器 IP 不参与服务端探针");
  else if (status === 401 || status === 403)
    parts.push("请检查渠道的上游 API Key、该 Key 的模型权限；余额工作流凭据不会替代渠道上游 Key");
  return parts.join("：");
}

function toNumber(value: unknown): number | undefined {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : undefined;
}

export class RelayChannelProbeService {
  private static instance: RelayChannelProbeService;
  private scheduling = false;
  private schedulerTimer: ReturnType<typeof setInterval> | undefined;
  private cleanupTimer: ReturnType<typeof setInterval> | undefined;
  private readonly activeRunIds = new Set<string>();
  private readonly activeSchedulingScopes = new Set<string>();
  private lastCleanupAt = 0;
  private readonly channelLockService = RelayChannelProbeLockService.getInstance();
  private readonly relayChannelRepository = RelayChannelRepository.getInstance();
  private readonly repository = RelayChannelProbeRepository.getInstance();
  private readonly accountRepository = RelayChannelProbeAccountRepository.getInstance();
  private readonly accountService = RelayChannelProbeAccountService.getInstance();
  private readonly redis = RedisService.getInstance();

  static getInstance(): RelayChannelProbeService {
    if (!this.instance) this.instance = new RelayChannelProbeService();
    return this.instance;
  }

  async listOverview(actorUserId: string, request?: TypedRequest): Promise<RelayChannelProbeOverviewItemDto[]> {
    return RelayProbeReadIamService.getInstance().read(
      "quyan:relay:ListProbeOverview",
      actorUserId,
      request,
      ({ principal, decide, decideRelated, recheck, visible }) =>
        RelayProbeOverviewReadRepository.getInstance().list(
          principal,
          decide,
          decideRelated,
          recheck,
          visible,
          (records) => this.toIamOverview(records),
        ),
      () => this.listOverviewLegacy(actorUserId),
    );
  }

  private async readOverviewWindow<T>(
    actorUserId: string,
    request: TypedRequest | undefined,
    window: ProbeOverviewReadWindow,
    map: (records: RelayProbeOverviewRecord[]) => T,
  ): Promise<T> {
    const repository = RelayProbeOverviewReadRepository.getInstance();
    return RelayProbeReadIamService.getInstance().read(
      "quyan:relay:ListProbeOverview",
      actorUserId,
      request,
      ({ principal, decide, decideRelated, recheck, visible }) =>
        repository.list(principal, decide, decideRelated, recheck, visible, map, window),
      async () => {
        const recheck = async () => {
          if (!(await PermissionService.getInstance().hasPermission(actorUserId, Permission.RELAY_CHANNEL_PROBE_READ)))
            throw iamAccountDenied();
        };
        await recheck();
        const allow = async (resources: readonly string[]) => resources.map(() => "Allow");
        return repository.list(
          undefined,
          allow,
          (_action, resources) => allow(resources),
          recheck,
          (channel) => RelayChannelService.getInstance().canAccessChannelMetadata(channel, actorUserId),
          map,
          window,
        );
      },
    );
  }

  async listOverviewPage(
    query: RelayProbeOverviewQueryDto,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayProbeOverviewPageDto> {
    const page = query.page ?? 1,
      pageSize = query.pageSize ?? 20;
    let total = 0;
    const items = await this.readOverviewWindow(
      actorUserId,
      request,
      {
        ...query,
        page,
        pageSize,
        summary: true,
        onTotal: (value) => {
          total = value;
        },
      },
      (records) => {
        const mapped = this.toIamOverview(records);
        return mapped.map((row, index) => {
          const { members: _members, profile, targetConfig, ...rest } = row;
          const { workflow: _workflow, probePayload: _payload, credentialNames: _names, ...summary } = profile ?? {};
          const { probePayload: _targetPayload, ...targetSummary } = targetConfig ?? {};
          return {
            ...rest,
            ...(profile
              ? { profile: summary as NonNullable<RelayProbeOverviewPageDto["items"][number]["profile"]> }
              : {}),
            ...(targetConfig
              ? {
                  targetConfig: targetSummary as NonNullable<
                    RelayProbeOverviewPageDto["items"][number]["targetConfig"]
                  >,
                }
              : {}),
            memberCount: records[index]!.memberCount ?? 0,
            hasCredentials: Boolean(records[index]!.hasCredentials || targetConfig?.accountId),
          };
        });
      },
    );
    return { items, total, page, pageSize };
  }

  async getConfiguration(
    channelId: string,
    memberChannelId: string | undefined,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayChannelProbeOverviewItemDto> {
    const rows = await this.readOverviewWindow(
      actorUserId,
      request,
      {
        channelId,
        memberChannelId,
        page: 1,
        pageSize: 1,
        members: { page: 1, pageSize: 1, onTotal: () => {} },
        onTotal: () => {},
      },
      (records) => this.toIamOverview(records),
    );
    const row = rows[0];
    if (!row || (memberChannelId && !row.members?.some((member) => member.channelId === memberChannelId)))
      throw iamAccountDenied();
    return row;
  }

  async listMemberPage(
    channelId: string,
    page: number,
    pageSize: number,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayProbeMemberPageDto> {
    let total = 0;
    const items = await this.readOverviewWindow(
      actorUserId,
      request,
      {
        channelId,
        page: 1,
        pageSize: 1,
        members: {
          page,
          pageSize,
          onTotal: (value) => {
            total = value;
          },
        },
        onTotal: () => {},
      },
      (records) => this.toIamOverview(records)[0]?.members ?? [],
    );
    return { items, total, page, pageSize };
  }

  private toIamOverview(records: RelayProbeOverviewRecord[]): RelayChannelProbeOverviewItemDto[] {
    const enabled = (channel: RelayProbeOverviewRecord["channel"]) =>
      channel.status === RELAY_CHANNEL_STATUS.ENABLED && channel.providerServiceEnabled !== false;
    const topology: RelayChannelProbeTopologyItem[] = records.map((row) => ({
      id: row.channel.id,
      name: row.channel.name,
      channelType: row.channel.channelType as RelayChannelType,
      enabled: enabled(row.channel),
      poolMembers: row.members?.map((member) => ({
        memberChannelId: member.channel.id,
        enabled: member.membershipEnabled,
        memberChannelEnabled: enabled(member.channel) && member.channel.pooledMemberEnabled !== false,
        priority: 0,
        weight: 1,
      })),
    }));
    return records.map((row) => {
      const channel = row.channel,
        profile = row.profile;
      // Decryption is reached only after the exact profile grant; denied/member-external names never enter the DTO.
      const credentials = profile?.encryptedCredentials ? this.decryptCredentials(profile) : {};
      const profileDto = profile ? this.toProfileDto(profile) : undefined;
      if (profileDto && row.members)
        profileDto.credentialNames = profileDto.credentialNames.filter((id) => row.profileMembers.has(id));
      return {
        channelId: channel.id,
        channelName: channel.name,
        channelType: channel.channelType as RelayChannelType,
        enabled: enabled(channel),
        visibilityMode: channel.visibilityMode as RelayChannelProbeOverviewItemDto["visibilityMode"],
        customerFacingTargets: row.customerFacingTargets ?? resolveProbeCustomerFacingTargets(topology, channel.id),
        multiplier: Number(channel.multiplier),
        allowedProbeFormats: this.toAllowedProbeFormats(channel.allowedFormats ?? ""),
        allowedProbeModels: parseAllowedModelsJson(channel.allowedModels) ?? [],
        profile: profileDto,
        targetConfig: this.toTargetConfigDto(channel.id, undefined, row.targetConfig ?? null),
        ...(row.latestRun ? { latestRun: this.toRunDto(row.latestRun) } : {}),
        ...(row.members
          ? {
              members: row.members.map((member) => {
                const compatibility = profile
                  ? this.getProbeChannelCompatibility(
                      {
                        allowedFormats: member.channel.allowedFormats,
                        allowedModels: member.channel.allowedModels,
                        upstreamConfigured: member.upstreamConfigured,
                      },
                      member.targetConfig?.probeFormat ?? profile.probeFormat,
                      member.targetConfig?.probeModel ?? profile.probeModel,
                    )
                  : { compatible: true };
                return {
                  channelId: member.channel.id,
                  channelName: member.channel.name,
                  enabled:
                    member.membershipEnabled && enabled(member.channel) && member.channel.pooledMemberEnabled !== false,
                  hasCredentials:
                    (row.profileMembers.has(member.channel.id) && Boolean(credentials[member.channel.id])) ||
                    Boolean(member.targetConfig?.accountId),
                  allowedProbeFormats: this.toAllowedProbeFormats(member.channel.allowedFormats ?? ""),
                  allowedProbeModels: parseAllowedModelsJson(member.channel.allowedModels) ?? [],
                  compatible: compatibility.compatible,
                  ...(compatibility.reason ? { incompatibilityReason: compatibility.reason } : {}),
                  targetConfig: this.toTargetConfigDto(channel.id, member.channel.id, member.targetConfig ?? null),
                  ...(member.latestRun ? { latestRun: this.toRunDto(member.latestRun) } : {}),
                };
              }),
            }
          : {}),
      };
    });
  }

  private async listOverviewLegacy(actorUserId: string): Promise<RelayChannelProbeOverviewItemDto[]> {
    const [channels, topology] = await Promise.all([
      RelayChannelService.getInstance().listChannels(actorUserId, true),
      this.listChannelTopology(),
    ]);
    const probeableChannels = channels.filter((channel) => isProbeableChannelType(channel.channelType));
    const channelIds = probeableChannels.map((item) => item.id);
    const [profiles, runs] = await Promise.all([
      this.repository.listProfiles(channelIds),
      this.repository.listLatestRuns(channelIds),
    ]);
    const targetConfigs = await this.accountRepository.listTargets(profiles.map((profile) => profile.id));
    const configMap = new Map(targetConfigs.map((config) => [`${config.profileId}:${config.targetChannelId}`, config]));
    const profileMap = new Map(profiles.map((profile) => [profile.relayChannelId, profile]));
    const runMap = new Map(runs.map((run) => [`${run.relayChannelId}:${run.probeMemberChannelId || ""}`, run]));
    return Promise.all(
      probeableChannels.map(async (channel) => {
        const profile = profileMap.get(channel.id);
        const members =
          channel.channelType === "pooled"
            ? await this.toProbeMembers(channel.id, profile, runMap, configMap)
            : undefined;
        return {
          channelId: channel.id,
          channelName: channel.name,
          channelType: channel.channelType,
          enabled: channel.enabled,
          visibilityMode: channel.visibilityMode,
          customerFacingTargets: resolveProbeCustomerFacingTargets(topology, channel.id),
          multiplier: channel.multiplier,
          allowedProbeFormats: this.toAllowedProbeFormats(channel.allowedFormats ?? ""),
          allowedProbeModels: channel.allowedModels,
          profile: profile ? this.toProfileDto(profile) : undefined,
          targetConfig: profile
            ? this.toTargetConfigDto(channel.id, undefined, configMap.get(`${profile.id}:${channel.id}`) ?? null)
            : undefined,
          latestRun:
            channel.channelType === "pooled"
              ? undefined
              : runMap.has(`${channel.id}:`)
                ? this.toRunDto(runMap.get(`${channel.id}:`)!)
                : undefined,
          ...(members ? { members } : {}),
        };
      }),
    );
  }

  private async toProbeMembers(
    channelId: string,
    profile:
      | Pick<
          ProbeProfileRecord,
          "id" | "encryptedCredentials" | "credentialIv" | "credentialAuthTag" | "probeFormat" | "probeModel"
        >
      | undefined,
    runMap: Map<string, ProbeRunRecord>,
    configMap: Map<string, Awaited<ReturnType<RelayChannelProbeAccountRepository["listTargets"]>>[number]>,
  ): Promise<RelayChannelProbeMemberDto[]> {
    const members = await this.resolvePoolMembers(channelId);
    const credentialMap = profile ? this.tryDecryptCredentials(profile) : {};
    return members.map((member) => {
      const config = profile ? configMap.get(`${profile.id}:${member.channel.id}`) : undefined;
      const compatibility = profile
        ? this.getProbeChannelCompatibility(
            member.channel,
            config?.probeFormat ?? profile.probeFormat,
            config?.probeModel ?? profile.probeModel,
          )
        : { compatible: true };
      const latestRun = runMap.get(`${channelId}:${member.channel.id}`);
      return {
        channelId: member.channel.id,
        channelName: member.channel.name,
        enabled: member.membershipEnabled && this.isEnabledProbeMember(member.channel),
        hasCredentials: Boolean(credentialMap[member.channel.id]) || Boolean(config?.accountId),
        allowedProbeFormats: this.toAllowedProbeFormats(member.channel.allowedFormats ?? ""),
        allowedProbeModels: parseAllowedModelsJson(member.channel.allowedModels) ?? [],
        targetConfig: this.toTargetConfigDto(channelId, member.channel.id, config ?? null),
        compatible: compatibility.compatible,
        ...(compatibility.reason ? { incompatibilityReason: compatibility.reason } : {}),
        ...(latestRun ? { latestRun: this.toRunDto(latestRun) } : {}),
      };
    });
  }

  private async resolvePoolMembers(channelId: string): Promise<ProbePoolMember[]> {
    const pooled = (await this.relayChannelRepository.findVisibleById(
      channelId,
    )) as RelayChannelWithProbeMembers | null;
    if (!pooled || pooled.channelType !== "pooled") return [];
    // A strict parent-child topology takes precedence whenever it is configured.
    // Keep unavailable members in the projection so an operator can see why an
    // account cannot be selected; execution validates its enabled state below.
    const strictMembers = pooled.pooledChildren ?? [];
    if (strictMembers.length) return strictMembers.map((channel) => ({ channel, membershipEnabled: true }));
    return (pooled.poolMembers ?? [])
      .filter((edge) => edge.memberChannel)
      .map((edge) => ({ channel: edge.memberChannel!, membershipEnabled: edge.enabled }));
  }

  private isEnabledProbeMember(member: RelayChannel): boolean {
    return (
      member.status === RELAY_CHANNEL_STATUS.ENABLED &&
      member.providerServiceEnabled !== false &&
      member.pooledMemberEnabled !== false
    );
  }

  private async assertPoolMember(channelId: string, memberChannelId?: string): Promise<RelayChannel> {
    if (!memberChannelId)
      throw new BadRequestError("逻辑混池探针必须指定物理成员", undefined, {
        messageKey: "relayChannelProbe.pooledProbeMemberRequired",
      });
    const member = (await this.resolvePoolMembers(channelId)).find(
      (candidate) => candidate.channel.id === memberChannelId,
    );
    if (!member || !member.membershipEnabled || !this.isEnabledProbeMember(member.channel))
      throw new BadRequestError("物理成员不属于该逻辑混池或当前不可用", undefined, {
        messageKey: "relayChannelProbe.pooledMemberUnavailable",
      });
    return member.channel;
  }

  private tryDecryptCredentials(
    profile: Pick<ProbeProfileRecord, "encryptedCredentials" | "credentialIv" | "credentialAuthTag">,
  ) {
    try {
      return this.decryptCredentials(profile);
    } catch {
      return {};
    }
  }

  private getProbeChannelCompatibility(
    member: RelayChannel | ProbeCompatibilityMetadata,
    format: string,
    model: string,
  ) {
    try {
      this.assertProbeRelayChannelCompatibility(member, format, model);
      return { compatible: true };
    } catch (error) {
      return { compatible: false, reason: error instanceof Error ? error.message : "物理成员不支持当前探针配置" };
    }
  }

  private assertProbeRelayChannelCompatibility(
    channel: RelayChannel | ProbeCompatibilityMetadata,
    format: string,
    model: string,
  ): void {
    if (!supportsRelayRequestFormat(channel.allowedFormats, format as RelayRequestFormat))
      throw new BadRequestError(`渠道不支持 ${format} 格式探针请求`, undefined, {
        messageKey: "relayChannelProbe.formatProbeUnsupported",
      });
    const allowedModels = parseAllowedModelsJson(channel.allowedModels) ?? [];
    if (allowedModels.length && !allowedModels.includes(model))
      throw new BadRequestError(`渠道不支持探针模型 ${model}，请从渠道已配置模型中选择`, undefined, {
        messageKey: "relayChannelProbe.modelNotSupportedByChannel",
      });
    const upstreamConfigured =
      "upstreamConfigured" in channel
        ? channel.upstreamConfigured
        : format === "openai" || format.startsWith("openai-")
          ? Boolean(channel.openaiUpstreamUrl && channel.openaiUpstreamApiKey)
          : format === "anthropic"
            ? Boolean(channel.anthropicUpstreamUrl && channel.anthropicUpstreamApiKey)
            : Boolean(channel.geminiUpstreamUrl && channel.geminiUpstreamApiKey);
    if (!upstreamConfigured)
      throw new BadRequestError(`渠道缺少 ${format} 格式的上游地址或凭据`, undefined, {
        messageKey: "relayChannelProbe.upstreamMissingForFormat",
      });
  }

  /**
   * Probe readers can only inspect channels they are allowed to manage, but a
   * member's customer-facing pool can use a private management visibility mode.
   * Read the topology separately so notices consistently use the pool label.
   */
  private async listChannelTopology(): Promise<RelayChannelProbeTopologyItem[]> {
    const channels = await this.relayChannelRepository.listVisible();
    return channels.map((channel) => {
      const members = (
        channel as typeof channel & {
          poolMembers?: Array<{
            memberChannelId: string;
            priority: number;
            weight: number;
            enabled: boolean;
            memberChannel?: { status: number; providerServiceEnabled?: boolean } | null;
          }>;
        }
      ).poolMembers;
      return {
        id: channel.id,
        name: channel.name,
        enabled: channel.status === RELAY_CHANNEL_STATUS.ENABLED && channel.providerServiceEnabled !== false,
        channelType: channel.channelType as RelayChannelType,
        poolMembers: members?.map(
          (member): RelayChannelMemberDto => ({
            memberChannelId: member.memberChannelId,
            priority: member.priority,
            weight: Number(member.weight),
            enabled: member.enabled,
            memberChannelEnabled:
              member.memberChannel?.status === RELAY_CHANNEL_STATUS.ENABLED &&
              member.memberChannel.providerServiceEnabled !== false,
          }),
        ),
      };
    });
  }

  async getProfile(
    channelId: string,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayChannelProbeProfileDto> {
    return RelayProbeReadIamService.getInstance().read(
      "quyan:relay:GetProbeProfile",
      actorUserId,
      request,
      async ({ principal, decide, recheck, visible }) => {
        try {
          platformRelayChannelArn(channelId);
        } catch {
          throw iamAccountDenied();
        }
        return RelayProbeProfileReadRepository.getInstance().get(
          principal,
          channelId,
          decide,
          recheck,
          visible,
          (profile, members) => {
            const dto = this.toProfileDto(profile);
            if (members) dto.credentialNames = dto.credentialNames.filter((name) => members.has(name));
            return dto;
          },
        );
      },
      () => this.getProfileLegacy(channelId, actorUserId),
    );
  }
  private async getProfileLegacy(channelId: string, actorUserId: string): Promise<RelayChannelProbeProfileDto> {
    await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    const profile = await this.repository.findProfile(channelId);
    if (!profile)
      throw new NotFoundError("渠道探针档案不存在", undefined, { messageKey: "relayChannelProbe.profileNotFound" });
    return this.toProfileDto(profile);
  }

  private async assertCanModifyBoundProfile(profileId: string, actorUserId: string): Promise<void> {
    if (await this.accountRepository.countBoundTargets(profileId)) {
      if (
        !(await PermissionService.getInstance().hasPermission(
          actorUserId,
          Permission.RELAY_CHANNEL_PROBE_ACCOUNT_MANAGE,
        ))
      )
        throw new ForbiddenError("Bound probe configuration requires account management permission", undefined, {
          messageKey: "relayChannelProbe.accountManagementRequired",
        });
    }
  }

  async saveConfiguration(
    channelId: string,
    input: SaveRelayProbeConfigurationRequest,
    actorUserId: string,
    request: TypedRequest,
  ): Promise<SaveRelayProbeConfigurationResponse> {
    const body = saveRelayProbeConfigurationSchema.parse(input);
    const authority = RelayProbeScheduledAuthorityService.getInstance();
    const guard = await authority.context(
      actorUserId,
      "quyan:relay:SaveProbeProfile",
      Permission.RELAY_CHANNEL_PROBE_EXECUTE,
      request,
    );
    const targetGuard = body.target
      ? await authority.context(
          actorUserId,
          "quyan:relay:ConfigureProbeTarget",
          Permission.RELAY_CHANNEL_PROBE_EXECUTE,
          request,
        )
      : undefined;
    const bindingGuard =
      body.accountId !== undefined
        ? await authority.context(
            actorUserId,
            "quyan:relay:BindProbeAccount",
            Permission.RELAY_CHANNEL_PROBE_ACCOUNT_MANAGE,
            request,
          )
        : undefined;
    const unbindGuard = bindingGuard
      ? await authority.context(
          actorUserId,
          "quyan:relay:UnbindProbeAccount",
          Permission.RELAY_CHANNEL_PROBE_ACCOUNT_MANAGE,
          request,
        )
      : undefined;
    const extra = [targetGuard, bindingGuard, unbindGuard].filter((value) => value !== undefined);
    const originalRecheck = guard.recheck;
    guard.recheck = async () => {
      await originalRecheck();
      for (const check of extra) await check.recheck();
    };
    guard.authorizeBoundProfileEdit = async (resources) => {
      const bound = await authority.context(
        actorUserId,
        "quyan:relay:ModifyBoundProbeProfile",
        Permission.RELAY_CHANNEL_PROBE_ACCOUNT_MANAGE,
        request,
      );
      await bound.authorize(resources);
      extra.push(bound);
    };
    let targetConfig: RelayChannelProbeTargetConfigDto | undefined;
    const result = await this.channelLockService.withWrite(channelId, () =>
      RelayProbeProfileSaveRepository.getInstance().save(
        channelId,
        createId(),
        body.profile.probeFormat,
        guard,
        (metadata, previous) => {
          if (metadata.channelType !== "pooled")
            this.assertProbeRelayChannelCompatibility(metadata, body.profile.probeFormat, body.profile.probeModel);
          return this.prepareProfileConfiguration(body.profile, metadata, previous);
        },
        (profile) => ({ profile: this.toProfileDto(profile), targetConfig }),
        {
          expectedUpdatedAt: body.expectedProfileUpdatedAt,
          afterSave: async (tx, profile) => {
            targetConfig = await RelayProbeConfigurationRepository.getInstance().saveTarget(
              tx,
              channelId,
              profile,
              body,
              { profile: guard, target: targetGuard, binding: bindingGuard, unbind: unbindGuard },
            );
          },
        },
      ),
    );
    if (!result) throw iamAccountDenied();
    return result;
  }

  async upsertProfile(
    channelId: string,
    input: UpsertRelayChannelProbeProfileRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayChannelProbeProfileDto> {
    const body = upsertRelayChannelProbeProfileBodySchema.parse(input),
      reservedId = createId();
    const result = await RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:SaveProbeProfile",
      actorUserId,
      request,
      (guard) => {
        try {
          platformRelayChannelArn(channelId);
        } catch {
          throw iamAccountDenied();
        }
        return this.channelLockService.withWrite(channelId, () =>
          RelayProbeProfileSaveRepository.getInstance().save(
            channelId,
            reservedId,
            body.probeFormat,
            guard,
            (metadata, previous) => {
              if (metadata.channelType !== "pooled")
                this.assertProbeRelayChannelCompatibility(metadata, body.probeFormat, body.probeModel);
              return this.prepareProfileConfiguration(body, metadata, previous);
            },
            (profile) => this.toProfileDto(profile),
          ),
        );
      },
      () => this.upsertProfileLegacy(channelId, body, actorUserId, reservedId),
    );
    if (!result) throw iamAccountDenied();
    return result;
  }
  private async upsertProfileLegacy(
    channelId: string,
    body: UpsertRelayChannelProbeProfileRequest,
    actorUserId: string,
    reservedId: string,
  ) {
    const channel = await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    if (!isProbeableChannelType(channel.channelType))
      throw new BadRequestError("Unsupported probe target", undefined, {
        messageKey: "relayChannelProbe.balanceProbeScopeInvalid",
      });
    const existing = await this.repository.findProfile(channelId);
    if (existing) await this.assertCanModifyBoundProfile(existing.id, actorUserId);
    if (channel.channelType !== "pooled")
      this.assertProbeChannelCompatibility(channel, body.probeFormat, body.probeModel);
    const members = channel.channelType === "pooled" ? await this.resolvePoolMembers(channelId) : [];
    const data = this.prepareProfileConfiguration(
      body,
      {
        channelType: channel.channelType,
        allowedFormats: channel.allowedFormats,
        allowedModels: JSON.stringify(channel.allowedModels),
        upstreamConfigured: true,
        members: members.map((member) => ({
          id: member.channel.id,
          active: member.membershipEnabled && this.isEnabledProbeMember(member.channel),
        })),
      },
      existing ?? undefined,
    );
    const profile = await this.repository.upsertProfile({
      where: { relayChannelId: channelId },
      create: { ...data, id: reservedId, relayChannelId: channelId },
      update: data,
    });
    return this.toProfileDto(profile);
  }
  private prepareProfileConfiguration(
    body: UpsertRelayChannelProbeProfileRequest,
    metadata: RelayProbeProfileSaveMetadata,
    existing: RelayProbeProfileReadRecord | undefined,
  ): Omit<Prisma.RelayChannelProbeProfileUncheckedCreateInput, "id" | "relayChannelId"> {
    const probeEndpoint = body.probeEndpoint ?? normalizeProbeEndpoint(existing?.probeEndpoint, body.probeFormat);
    assertProbeEndpointCompatibility(probeEndpoint, body.probeFormat);
    const cacheMode: RelayChannelProbeCacheMode =
      body.cacheMode ??
      (body.preventCache === false
        ? "allow-cache"
        : body.preventCache === true
          ? "cache-bust"
          : ((existing?.cacheMode as RelayChannelProbeCacheMode | undefined) ?? "cache-bust"));
    const preventCache = body.cacheMode
      ? cacheMode === "cache-bust"
      : (body.preventCache ?? existing?.preventCache ?? true);
    const encrypted = body.credentials ? this.encryptCredentials(body.credentials) : undefined;
    let encryptedMemberCredentials: { ciphertext: string; iv: string; authTag: string } | undefined;
    if (metadata.channelType === "pooled") {
      if (body.credentials)
        throw new BadRequestError("逻辑混池必须按物理成员配置探针凭据", undefined, {
          messageKey: "relayChannelProbe.pooledMemberCredentialsRequired",
        });
      const members = metadata.members;
      const activeMembers = members.filter((member) => member.active);
      if (!activeMembers.length)
        throw new BadRequestError("逻辑混池没有可用的物理成员用于探针", undefined, {
          messageKey: "relayChannelProbe.pooledNoUsableMember",
        });
      const memberIds = new Set(members.map((member) => member.id));
      const existingCredentials = existing?.encryptedCredentials ? this.decryptCredentials(existing) : {};
      if (body.memberCredentials && Object.keys(body.memberCredentials).some((id) => !memberIds.has(id)))
        throw new BadRequestError("逻辑混池包含无效的物理成员探针凭据", undefined, {
          messageKey: "relayChannelProbe.pooledInvalidMemberCredentials",
        });
      const mergedCredentials = { ...existingCredentials, ...(body.memberCredentials ?? {}) };

      encryptedMemberCredentials = this.encryptCredentials(
        Object.fromEntries(
          [...memberIds].flatMap((memberId) =>
            mergedCredentials[memberId] ? [[memberId, mergedCredentials[memberId]]] : [],
          ),
        ),
      );
    } else if (body.memberCredentials) {
      throw new BadRequestError("仅逻辑混池可按成员配置探针凭据", undefined, {
        messageKey: "relayChannelProbe.pooledMemberCredentialsOnly",
      });
    }
    return {
      enabled: body.enabled,
      probeFormat: body.probeFormat,
      probeEndpoint,
      probeModel: body.probeModel,
      probePayload: body.probePayload as Prisma.InputJsonValue,
      preventCache,
      cacheMode,
      sampleCount: body.sampleCount ?? existing?.sampleCount ?? MIN_VERIFIED_SAMPLE_COUNT,
      strictCalibrationValidation: body.strictCalibrationValidation ?? existing?.strictCalibrationValidation ?? false,
      measurementInputTokens: body.measurementInputTokens ?? existing?.measurementInputTokens ?? 1024,
      balanceSettlementTolerance: body.balanceSettlementTolerance ?? existing?.balanceSettlementTolerance ?? 0.000001,
      balanceSettlementReads: body.balanceSettlementReads ?? existing?.balanceSettlementReads ?? 2,
      upstreamCurrency: body.upstreamCurrency || "CNY",
      localCurrency: body.localCurrency || "CNY",
      upstreamBalanceDivisor: body.upstreamBalanceDivisor ?? 1,
      upstreamRateMultiplier: body.upstreamRateMultiplier ?? 1,
      probeGroup: this.normalizeProbeGroup(body.probeGroup),
      distributionMultiplier: body.distributionMultiplier ?? 1,
      workflow: body.workflow as unknown as Prisma.InputJsonValue,
      ...(encryptedMemberCredentials || encrypted
        ? {
            encryptedCredentials: (encryptedMemberCredentials ?? encrypted)!.ciphertext,
            credentialIv: (encryptedMemberCredentials ?? encrypted)!.iv,
            credentialAuthTag: (encryptedMemberCredentials ?? encrypted)!.authTag,
          }
        : {}),
    };
  }

  async clearProfile(channelId: string, actorUserId: string, request?: TypedRequest): Promise<void> {
    return RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:DeleteProbeProfile",
      actorUserId,
      request,
      async (guard) => {
        try {
          platformRelayChannelArn(channelId);
        } catch {
          throw iamAccountDenied();
        }
        return this.channelLockService.withWrite(channelId, () =>
          RelayProbeProfileDeleteRepository.getInstance().remove(channelId, guard),
        );
      },
      () => this.clearProfileLegacy(channelId, actorUserId),
    );
  }
  private async clearProfileLegacy(channelId: string, actorUserId: string): Promise<void> {
    await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    await this.channelLockService.withWrite(channelId, async () => {
      if (await this.repository.findActiveRun(channelId))
        throw new ConflictError("渠道存在排队或运行中的探针，暂时不能清空档案", undefined, {
          messageKey: "relayChannelProbe.activeProbeBlocksProfileReset",
        });
      const profile = await this.repository.findProfile(channelId);
      if (!profile)
        throw new NotFoundError("渠道探针档案不存在", undefined, { messageKey: "relayChannelProbe.profileNotFound" });
      await this.assertCanModifyBoundProfile(profile.id, actorUserId);
      await this.repository.deleteProfile(channelId);
    });
  }

  /** Cancels stuck queued/running work and releases its queue slot without changing the probe profile. */
  async resetRunState(
    channelId: string,
    actorUserId: string,
    memberChannelId?: string,
    request?: TypedRequest,
  ): Promise<void> {
    return RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:ResetProbeRuns",
      actorUserId,
      request,
      (guard) =>
        this.channelLockService.withQueueWrite(channelId, async () => {
          try {
            platformRelayChannelArn(channelId);
            if (memberChannelId) platformRelayChannelArn(memberChannelId);
          } catch {
            throw iamAccountDenied();
          }
          const observed = await RelayProbeRunResetRepository.getInstance().reset(
            channelId,
            memberChannelId,
            "Probe task reset by operator",
            guard,
            (ids) => this.readProbeQueueSlots(channelId, ids),
          );
          if (guard.persist) {
            await guard.recheck();
            await this.releaseObservedProbeQueueSlots(channelId, observed);
          }
        }),
      () =>
        this.channelLockService.withQueueWrite(channelId, () =>
          this.resetRunStateLegacy(channelId, actorUserId, memberChannelId),
        ),
    );
  }
  private async readProbeQueueSlots(
    channelId: string,
    memberIds: readonly (string | undefined)[],
  ): Promise<RelayProbeQueueSnapshot[]> {
    const observed: RelayProbeQueueSnapshot[] = [];
    for (const memberChannelId of memberIds) {
      const result = await this.redis.getWithResult(relayProbeQueueSlotKey(channelId, memberChannelId));
      if (!result)
        throw new LockBackendUnavailableError("Probe queue unavailable", undefined, {
          messageKey: "relayChannelProbe.queueBackendUnavailable",
        });
      const { value } = result;
      observed.push({ memberChannelId, value });
    }
    return observed;
  }
  private async releaseObservedProbeQueueSlots(channelId: string, observed: RelayProbeQueueSnapshot[]): Promise<void> {
    for (const slot of observed) {
      if (!slot.value) continue;
      if (
        (await this.redis.deleteIfValueMatches(relayProbeQueueSlotKey(channelId, slot.memberChannelId), slot.value)) ===
        null
      )
        throw new LockBackendUnavailableError("Probe queue cleanup unavailable after task cancellation", undefined, {
          messageKey: "relayChannelProbe.queueBackendUnavailable",
        });
    }
  }
  private async resetRunStateLegacy(channelId: string, actorUserId: string, memberChannelId?: string): Promise<void> {
    const channel = await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    if (memberChannelId) await this.assertPoolMember(channelId, memberChannelId);
    const activeMembers = await this.repository.listActiveRunMembers(channelId, memberChannelId);
    const current =
      !memberChannelId && channel.channelType === "pooled"
        ? (await this.resolvePoolMembers(channelId)).map((member) => member.channel.id)
        : [];
    const slots = memberChannelId
      ? [memberChannelId]
      : [
          undefined,
          ...new Set([
            ...current,
            ...activeMembers.flatMap((row) => (row.probeMemberChannelId ? [row.probeMemberChannelId] : [])),
          ]),
        ];
    const observed = await this.readProbeQueueSlots(channelId, slots);
    await this.repository.cancelActiveRuns(channelId, "Probe task reset by operator", memberChannelId);
    await this.releaseObservedProbeQueueSlots(channelId, observed);
  }

  async scheduledTargetConfigured(
    profile: RelayChannelProbeProfile,
    targetId: string,
    pooled: boolean,
    accountId: string | null,
  ): Promise<boolean> {
    try {
      const saved = profile.encryptedCredentials ? this.decryptCredentials(profile) : {};
      const candidate = pooled ? saved[targetId] : saved;
      if ((!candidate || typeof candidate !== "object" || Array.isArray(candidate)) && !accountId) return false;
      const variables = { ...(candidate && typeof candidate === "object" ? candidate : {}) } as Record<string, string>;
      if (Object.values(variables).some((value) => typeof value !== "string")) return false;
      if (accountId) {
        const names = await this.accountService.configuredVariableNames(accountId);
        if (!names) return false;
        names.forEach((name) => {
          variables[name] = "configured";
        });
      }
      const workflow = profile.workflow as unknown as RelayChannelProbeWorkflowStepDto[];
      if (!Array.isArray(workflow) || workflow.filter((step) => step.balancePath).length !== 1) return false;
      for (const step of workflow) {
        interpolateRequiredProbeVariables(
          { url: step.url, headers: step.headers, query: step.query, body: step.body },
          variables,
        );
        Object.keys(step.extract ?? {}).forEach((name) => {
          variables[name] = "extracted";
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  async createScheduledRun(target: RelayProbeRoundTarget, roundOwner: string): Promise<void> {
    const round = await RelayProbeRoundRepository.getInstance().execution(target.id);
    if (round) return; // The deterministic run ID has already been attached atomically.
    const actor = await RelayProbeRoundRepository.getInstance().actorForRound(target.roundId);
    const guard = await RelayProbeScheduledAuthorityService.getInstance().context(actor);
    const runId = target.id;
    const queueKey = relayProbeQueueSlotKey(target.channelId, target.memberChannelId || undefined);
    await this.channelLockService.withQueueWrite(target.channelId, async () => {
      let owned = false;
      try {
        await RelayProbeRunCreateRepository.getInstance().create(
          target.channelId,
          runId,
          { memberChannelId: target.memberChannelId || undefined },
          guard,
          (format, previous, override) =>
            override
              ? defaultProbeEndpoint(format as ProbeFormat)
              : normalizeProbeEndpoint(previous, format as ProbeFormat),
          async () => {
            const reserved = await this.redis.setIfNotExists(queueKey, runId, RELAY_PROBE_QUEUE_POLICY.slotTtlMs);
            if (reserved === null)
              throw new LockBackendUnavailableError("Probe queue unavailable", undefined, {
                messageKey: "relayChannelProbe.queueBackendUnavailable",
              });
            if (reserved !== true)
              throw new ConflictError("Probe queue occupied", undefined, {
                messageKey: "relayChannelProbe.probeAlreadyQueued",
              });
            owned = true;
          },
          (tx, admission) =>
            RelayProbeRoundRepository.getInstance().attachRun(tx, target, roundOwner, runId, admission),
        );
      } catch (error) {
        if (owned) await this.redis.deleteIfValueMatches(queueKey, runId).catch(() => null);
        throw error;
      }
    });
  }

  async createRun(
    channelId: string,
    input: CreateRelayChannelProbeRunRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayChannelProbeRunDto> {
    const parsed = createRelayChannelProbeRunBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid probe target", undefined, { messageKey: "errors.badRequest" });
    const body = parsed.data,
      runId = createId();
    const result = await RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:CreateProbeRun",
      actorUserId,
      request,
      (guard) =>
        this.channelLockService.withQueueWrite(channelId, async () => {
          try {
            platformRelayChannelArn(channelId);
            if (body.memberChannelId) platformRelayChannelArn(body.memberChannelId);
          } catch {
            throw iamAccountDenied();
          }
          const queueKey = relayProbeQueueSlotKey(channelId, body.memberChannelId);
          let undoAdmission: (() => Promise<void>) | undefined,
            owned = false;
          try {
            const run = await RelayProbeRunCreateRepository.getInstance().create(
              channelId,
              runId,
              body,
              guard,
              (format, previous, override) =>
                override
                  ? defaultProbeEndpoint(format as ProbeFormat)
                  : normalizeProbeEndpoint(previous, format as ProbeFormat),
              async (target) => {
                if (
                  request!.user?.impersonatorId ||
                  request!.user?.updatedAt !==
                    guard.snapshot.users
                      .find((user) => user.id === guard.principal.subjectUserId)
                      ?.updateTime.toISOString()
                )
                  throw iamAccountDenied();
                const reserved = await this.redis.setIfNotExists(queueKey, runId, RELAY_PROBE_QUEUE_POLICY.slotTtlMs);
                if (reserved !== true)
                  throw reserved === false
                    ? new ConflictError("Probe already reserved", undefined, {
                        messageKey: "relayChannelProbe.probeAlreadyQueued",
                      })
                    : new LockBackendUnavailableError("Probe queue unavailable", undefined, {
                        messageKey: "relayChannelProbe.queueBackendUnavailable",
                      });
                owned = true;
                undoAdmission = await RelayProbeRunAdmissionStore.getInstance().save({
                  version: 1,
                  runId,
                  channelId,
                  memberChannelId: body.memberChannelId ?? null,
                  ...target,
                  principal: guard.principal,
                  identity: {
                    principalUpdatedAt: guard.snapshot.users
                      .find((user) => user.id === guard.principal.subjectUserId)!
                      .updateTime.toISOString(),
                    ownerUpdatedAt: guard.snapshot.users
                      .find((user) => user.id === guard.principal.accountOwnerId)!
                      .updateTime.toISOString(),
                    accessKeyId: request!.accessKey?.id,
                    accessKeyRevision: await captureIamAccessKeyRevision(guard.principal, request!.accessKey?.id),
                  },
                  transport: {
                    ...requestTransportConditionContext(request!),
                    "acs:SecureTransport": request!.secure === true,
                  },
                  expiresAt: Date.now() + RELAY_PROBE_QUEUE_POLICY.slotTtlMs,
                });
              },
            );
            return run ? this.toRunDto(run) : undefined;
          } catch (error) {
            await undoAdmission?.().catch(() => undefined);
            if (owned) await this.redis.deleteIfValueMatches(queueKey, runId).catch(() => null);
            throw error;
          }
        }),
      () =>
        this.channelLockService.withQueueWrite(channelId, () =>
          this.createRunLegacy(channelId, body, actorUserId, runId, request),
        ),
    );
    if (!result) throw iamAccountDenied();
    return result;
  }
  private async createRunLegacy(
    channelId: string,
    body: CreateRelayChannelProbeRunRequest,
    actorUserId: string,
    reservedId?: string,
    request?: TypedRequest,
  ): Promise<RelayChannelProbeRunDto> {
    const profile = await this.repository.findProfileWithChannel(channelId);
    if (!profile)
      throw new NotFoundError("渠道探针档案不存在", undefined, { messageKey: "relayChannelProbe.profileNotFound" });
    if (!profile.enabled)
      throw new BadRequestError("渠道探针已停用", undefined, { messageKey: "relayChannelProbe.probeDisabled" });
    const targetConfig = await this.accountRepository.findTarget(profile.id, body.memberChannelId ?? channelId);
    const targetFormat = (targetConfig?.probeFormat ?? profile.probeFormat) as ProbeFormat;
    const targetModel = targetConfig?.probeModel ?? profile.probeModel;
    const probeEndpoint = targetConfig?.probeFormat
      ? defaultProbeEndpoint(targetFormat)
      : normalizeProbeEndpoint(profile.probeEndpoint, targetFormat);
    if (!isProbeableChannelType(profile.relayChannel.channelType as RelayChannelType))
      throw new BadRequestError("仅独立渠道或逻辑混池支持余额探针", undefined, {
        messageKey: "relayChannelProbe.balanceProbeScopeInvalid",
      });
    const executionChannel =
      profile.relayChannel.channelType === "pooled"
        ? await this.assertPoolMember(channelId, body.memberChannelId)
        : profile.relayChannel;
    if (profile.relayChannel.channelType !== "pooled" && body.memberChannelId)
      throw new BadRequestError("仅逻辑混池可指定物理成员探针目标", undefined, {
        messageKey: "relayChannelProbe.pooledMemberTargetOnly",
      });
    this.assertProbeRelayChannelCompatibility(executionChannel, targetFormat, targetModel);
    const memberChannelId = profile.relayChannel.channelType === "pooled" ? executionChannel.id : null;
    const active = await this.repository.findActiveRun(channelId, memberChannelId);
    if (active)
      throw new ConflictError("该渠道已有探针任务正在排队或执行", undefined, {
        messageKey: "relayChannelProbe.probeAlreadyQueued",
      });
    if (!this.redis.isRedisAvailable())
      throw new LockBackendUnavailableError("Relay channel probe queue backend unavailable", undefined, {
        messageKey: "relayChannelProbe.queueBackendUnavailable",
      });
    const reservationId = randomUUID();
    const queueKey = relayProbeQueueSlotKey(channelId, memberChannelId || undefined);
    const reserved = await this.redis.setIfNotExists(queueKey, reservationId, RELAY_PROBE_QUEUE_POLICY.slotTtlMs);
    if (reserved === null)
      throw new LockBackendUnavailableError("Relay channel probe queue backend unavailable", undefined, {
        messageKey: "relayChannelProbe.queueBackendUnavailable",
      });
    if (!reserved)
      throw new ConflictError("该渠道已有探针任务正在排队或执行", undefined, {
        messageKey: "relayChannelProbe.probeAlreadyQueued",
      });

    try {
      const run = await this.repository.createRun({
        ...(reservedId ? { id: reservedId } : {}),
        relayChannelId: channelId,
        probeMemberChannelId: memberChannelId,
        probeMemberChannelName: memberChannelId ? executionChannel.name : null,
        profileId: profile.id,
        requestedByUserId: actorUserId,
        distributionMultiplier: body.distributionMultiplier ?? profile.distributionMultiplier,
        cacheBustingEnabled: profile.cacheMode === "cache-bust",
        probeEndpoint,
        cacheMode: profile.cacheMode,
        sampleCount: profile.sampleCount,
        strictCalibrationValidation: profile.strictCalibrationValidation,
        measurementInputTokens: profile.measurementInputTokens,
        balanceSettlementTolerance: profile.balanceSettlementTolerance,
        balanceSettlementReads: profile.balanceSettlementReads,
        forceWithoutCacheBuster: body.forceWithoutCacheBuster === true,
      });
      if (request && env.security.iamAuthorizationMode === "shadow") {
        const principal = getIamPrincipal(request);
        if (principal) {
          try {
            const snapshot = await PlatformManagementReadRepository.getInstance().snapshot(
              principal,
              Permission.RELAY_CHANNEL_PROBE_EXECUTE,
            );
            if (
              request.user?.impersonatorId ||
              request.user?.updatedAt !==
                snapshot.users.find((user) => user.id === principal.subjectUserId)?.updateTime.toISOString()
            )
              throw iamAccountDenied();
            await RelayProbeRunAdmissionStore.getInstance().save({
              version: 1,
              runId: run.id,
              channelId,
              memberChannelId,
              profileId: profile.id,
              profileUpdatedAt: profile.updateTime.toISOString(),
              targetConfigId: targetConfig?.id ?? null,
              targetConfigUpdatedAt: targetConfig?.updateTime.toISOString() ?? null,
              accountId: targetConfig?.accountId ?? null,
              principal,
              identity: {
                principalUpdatedAt: snapshot.users
                  .find((user) => user.id === principal.subjectUserId)!
                  .updateTime.toISOString(),
                ownerUpdatedAt: snapshot.users
                  .find((user) => user.id === principal.accountOwnerId)!
                  .updateTime.toISOString(),
                accessKeyId: request.accessKey?.id,
                accessKeyRevision: await captureIamAccessKeyRevision(principal, request.accessKey?.id),
              },
              transport: {
                ...requestTransportConditionContext(request),
                "acs:SecureTransport": request.secure === true,
              },
              expiresAt: Date.now() + RELAY_PROBE_QUEUE_POLICY.slotTtlMs,
            });
          } catch {
            /* Shadow admission storage must not change the legacy result. */
          }
        }
      }
      const attached = await this.redis.replaceIfValueMatches(
        queueKey,
        reservationId,
        run.id,
        RELAY_PROBE_QUEUE_POLICY.slotTtlMs,
      );
      // The persistent run remains authoritative if Redis recovers between the
      // reservation and attachment. The database active-run check still keeps
      // later submissions from creating a second task.
      if (attached !== true)
        logger.warn("Relay channel probe queue slot could not be attached", { channelId, runId: run.id });
      return this.toRunDto(run);
    } catch (error) {
      await this.redis.deleteIfValueMatches(queueKey, reservationId).catch(() => null);
      throw error;
    }
  }

  async createRuns(
    input: CreateRelayChannelProbeRunsRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<CreateRelayChannelProbeRunsResponse> {
    const parsed = createRelayChannelProbeRunsBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid probe batch", undefined, { messageKey: "errors.badRequest" });
    const body = parsed.data;
    const targets: RelayChannelProbeTargetDto[] = [...(body.targets ?? [])],
      rejected: CreateRelayChannelProbeRunsResponse["rejected"] = [];
    const deduplicate = (entries: readonly RelayChannelProbeTargetDto[]) => [
      ...new Map(
        entries.map((target) => [JSON.stringify([target.channelId, target.memberChannelId ?? null]), target]),
      ).values(),
    ];
    const reason = (error: unknown) =>
      translateMessage(
        error instanceof ConflictError
          ? "relayChannelProbe.probeAlreadyQueued"
          : error instanceof LockBackendUnavailableError
            ? "relayChannelProbe.queueBackendUnavailable"
            : error instanceof BadRequestError
              ? "errors.badRequest"
              : "permission.insufficientPermission",
        request?.locale ?? DEFAULT_BACKEND_LOCALE,
      );
    await RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:CreateProbeRun",
      actorUserId,
      request,
      async (guard) => {
        const discovered: RelayChannelProbeTargetDto[] = [],
          failures: typeof rejected = [];
        for (const channelId of body.channelIds ?? []) {
          try {
            discovered.push(...(await RelayProbeBatchTargetRepository.getInstance().expand(channelId, guard)));
          } catch (error) {
            failures.push({ channelId, reason: reason(error) });
          }
          if (deduplicate([...discovered, ...targets]).length > RELAY_PROBE_BATCH_POLICY.targets)
            throw new BadRequestError("Probe expansion exceeds batch limit", undefined, {
              messageKey: "errors.badRequest",
            });
        }
        if (guard.persist) {
          targets.push(...discovered);
          rejected.push(...failures);
        }
        return undefined;
      },
      async () => {
        for (const channelId of body.channelIds ?? []) {
          try {
            const channel = await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
            if (channel.channelType === "pooled") {
              const members = await this.resolvePoolMembers(channelId);
              targets.push(
                ...members
                  .filter((member) => member.membershipEnabled && this.isEnabledProbeMember(member.channel))
                  .map((member) => ({ channelId, memberChannelId: member.channel.id })),
              );
            } else targets.push({ channelId });
          } catch (error) {
            rejected.push({ channelId, reason: reason(error) });
          }
          if (deduplicate(targets).length > RELAY_PROBE_BATCH_POLICY.targets)
            throw new BadRequestError("Probe expansion exceeds batch limit", undefined, {
              messageKey: "errors.badRequest",
            });
        }
      },
    );
    // Deduplicate explicit + expanded entries before independent per-resource scheduling.
    const unique = deduplicate(targets);
    if (unique.length > RELAY_PROBE_BATCH_POLICY.targets)
      throw new BadRequestError("Probe expansion exceeds batch limit", undefined, { messageKey: "errors.badRequest" });
    const queued: RelayChannelProbeRunDto[] = [];
    for (const target of unique) {
      try {
        queued.push(
          await this.createRun(
            target.channelId,
            {
              memberChannelId: target.memberChannelId,
              distributionMultiplier: body.distributionMultiplier,
              forceWithoutCacheBuster: body.forceWithoutCacheBuster,
            },
            actorUserId,
            request,
          ),
        );
      } catch (error) {
        rejected.push({ ...target, reason: reason(error) });
      }
    }
    return { queued, rejected };
  }

  /**
   * Copies a profile entirely within the server. In particular, encrypted
   * workflow credentials never need to be decrypted or exposed to the UI.
   * Targets are handled independently so one incompatible channel does not
   * prevent the operator from configuring the rest of the selected set.
   */
  async copyProfile(
    input: CopyRelayChannelProbeProfileRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<CopyRelayChannelProbeProfileResponse> {
    const parsed = copyRelayChannelProbeProfileBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid profile copy targets", undefined, { messageKey: "errors.badRequest" });
    const body = parsed.data,
      reserved = new Map(body.targetChannelIds.map((id) => [id, createId()]));
    const result = await RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:CopyProbeProfile",
      actorUserId,
      request,
      async (guard) => {
        const copied: RelayChannelProbeProfileDto[] = [],
          rejected: CopyRelayChannelProbeProfileResponse["rejected"] = [];
        for (const targetId of body.targetChannelIds) {
          try {
            platformRelayChannelArn(body.sourceChannelId);
            platformRelayChannelArn(targetId);
            const ids = [body.sourceChannelId, targetId].sort();
            const record = await this.channelLockService.withWrite(ids[0]!, () =>
              this.channelLockService.withWrite(ids[1]!, () =>
                RelayProbeProfileCopyRepository.getInstance().copy(
                  body.sourceChannelId,
                  targetId,
                  reserved.get(targetId)!,
                  Boolean(body.overwriteExisting),
                  guard,
                  (row) => this.toProfileDto(row),
                ),
              ),
            );
            if (record) copied.push(record);
          } catch {
            rejected.push({
              channelId: targetId,
              reason: translateMessage("permission.insufficientPermission", request?.locale ?? DEFAULT_BACKEND_LOCALE),
            });
          }
        }
        return { copied, rejected };
      },
      () => this.copyProfileLegacy(body, actorUserId, reserved),
    );
    return result;
  }

  private async copyProfileLegacy(
    body: CopyRelayChannelProbeProfileRequest,
    actorUserId: string,
    reserved?: ReadonlyMap<string, string>,
  ): Promise<CopyRelayChannelProbeProfileResponse> {
    const channelService = RelayChannelService.getInstance();
    const sourceChannel = await channelService.getChannel(body.sourceChannelId, actorUserId);
    if (!isProbeableChannelType(sourceChannel.channelType))
      throw new BadRequestError("仅独立渠道或逻辑混池支持余额探针", undefined, {
        messageKey: "relayChannelProbe.balanceProbeScopeInvalid",
      });
    // Pool credentials are keyed by physical member ID. Reusing their encrypted map
    // on another logical pool silently creates an unusable (and misleading) profile.
    if (sourceChannel.channelType === "pooled")
      throw new BadRequestError("混池探针不能复制成员凭据；请逐成员配置", undefined, {
        messageKey: "relayChannelProbe.pooledProfileCopyUnsupported",
      });
    const sourceProfile = await this.repository.findProfileWithChannel(body.sourceChannelId);
    if (!sourceProfile)
      throw new NotFoundError("来源渠道尚未配置探针档案", undefined, {
        messageKey: "relayChannelProbe.sourceProfileNotFound",
      });

    const copied: RelayChannelProbeProfileDto[] = [];
    const rejected: Array<{ channelId: string; reason: string }> = [];
    for (const channelId of body.targetChannelIds) {
      try {
        const targetChannel = await channelService.getChannel(channelId, actorUserId);
        if (!isProbeableChannelType(targetChannel.channelType)) {
          rejected.push({ channelId, reason: "仅独立渠道或逻辑混池支持余额探针" });
          continue;
        }
        if (targetChannel.channelType !== sourceChannel.channelType) {
          rejected.push({ channelId, reason: "独立渠道与逻辑混池的探针凭据结构不兼容" });
          continue;
        }
        this.assertProbeChannelCompatibility(targetChannel, sourceProfile.probeFormat, sourceProfile.probeModel);
        const [existing, activeRun] = await Promise.all([
          this.repository.findProfile(channelId),
          this.repository.findActiveRun(channelId),
        ]);
        if (activeRun) {
          rejected.push({ channelId, reason: "渠道存在排队或运行中的探针，暂时不能覆盖档案" });
          continue;
        }
        if (existing && !body.overwriteExisting) {
          rejected.push({ channelId, reason: "目标渠道已有探针档案，未选择覆盖" });
          continue;
        }
        if (existing) await this.assertCanModifyBoundProfile(existing.id, actorUserId);
        copied.push(
          this.toProfileDto(
            await this.repository.copyProfile(sourceProfile, channelId, true, reserved?.get(channelId)),
          ),
        );
      } catch (error) {
        rejected.push({
          channelId,
          reason: error instanceof Error ? this.safeError(error) : "无法复制探针档案",
        });
      }
    }
    return { copied, rejected };
  }

  private toTargetConfigDto(
    channelId: string,
    memberChannelId: string | undefined,
    config: Awaited<ReturnType<RelayChannelProbeAccountRepository["findTarget"]>>,
  ): RelayChannelProbeTargetConfigDto | undefined {
    if (!config) return undefined;
    return {
      channelId,
      ...(memberChannelId ? { memberChannelId } : {}),
      ...(config.probeFormat ? { probeFormat: config.probeFormat as ProbeFormat } : {}),
      ...(config.probeModel ? { probeModel: config.probeModel } : {}),
      ...(config.probePayload ? { probePayload: config.probePayload as Record<string, unknown> } : {}),
      ...(config.probeGroup !== null ? { probeGroup: config.probeGroup } : {}),
      ...(config.accountId ? { accountId: config.accountId } : {}),
      updateTime: config.updateTime,
    };
  }

  private async resolveConfigTarget(channelId: string, memberChannelId: string | undefined, actorUserId: string) {
    const channel = await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    if (!isProbeableChannelType(channel.channelType))
      throw new BadRequestError("Unsupported probe target", undefined, {
        messageKey: "relayChannelProbe.balanceProbeScopeInvalid",
      });
    if (channel.channelType === "pooled") {
      if (!memberChannelId)
        throw new BadRequestError("Pool requires a member", undefined, {
          messageKey: "relayChannelProbe.pooledMissingMemberTarget",
        });
      return this.assertPoolMember(channelId, memberChannelId);
    }
    if (memberChannelId)
      throw new BadRequestError("Only pools have members", undefined, {
        messageKey: "relayChannelProbe.pooledMemberTargetOnly",
      });
    const record = await this.relayChannelRepository.findVisibleById(channelId);
    if (!record || record.channelType !== "standalone")
      throw new BadRequestError("Probe target unavailable", undefined, {
        messageKey: "relayChannelProbe.balanceProbeScopeInvalid",
      });
    return record;
  }

  async configureTargets(
    input: ConfigureRelayChannelProbeTargetsRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<ConfigureRelayChannelProbeTargetsResponse> {
    const parsed = configureRelayChannelProbeTargetsBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid probe targets", undefined, { messageKey: "errors.badRequest" });
    const body = parsed.data,
      reserved = new Map([...new Set(body.targets.map((row) => row.channelId))].map((id) => [id, createId()]));
    return RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:ConfigureProbeTarget",
      actorUserId,
      request,
      async (guard) => {
        const configured: RelayChannelProbeTargetConfigDto[] = [],
          rejected: ConfigureRelayChannelProbeTargetsResponse["rejected"] = [];
        for (const target of body.targets) {
          try {
            platformRelayChannelArn(target.channelId);
            if (target.memberChannelId) platformRelayChannelArn(target.memberChannelId);
            if (body.sourceChannelId) platformRelayChannelArn(body.sourceChannelId);
            const ids = [
              ...new Set([target.channelId, ...(body.sourceChannelId ? [body.sourceChannelId] : [])]),
            ].sort();
            const operation = () =>
              RelayProbeTargetConfigureRepository.getInstance().configure(
                target,
                body.sourceChannelId,
                reserved.get(target.channelId)!,
                Boolean(body.overwriteExisting),
                guard,
              );
            const record = await this.channelLockService.withWrite(ids[0]!, () =>
              ids.length > 1 ? this.channelLockService.withWrite(ids[1]!, operation) : operation(),
            );
            if (record) configured.push(record);
          } catch {
            rejected.push({
              channelId: target.channelId,
              ...(target.memberChannelId ? { memberChannelId: target.memberChannelId } : {}),
              reason: translateMessage("permission.insufficientPermission", request?.locale ?? DEFAULT_BACKEND_LOCALE),
            });
          }
        }
        return { configured, rejected };
      },
      () => this.configureTargetsLegacy(body, actorUserId, reserved),
    );
  }

  private async configureTargetsLegacy(
    body: ConfigureRelayChannelProbeTargetsRequest,
    actorUserId: string,
    reserved?: ReadonlyMap<string, string>,
  ): Promise<ConfigureRelayChannelProbeTargetsResponse> {
    const configured: RelayChannelProbeTargetConfigDto[] = [];
    const rejected: ConfigureRelayChannelProbeTargetsResponse["rejected"] = [];
    const source = body.sourceChannelId
      ? (await RelayChannelService.getInstance().getChannel(body.sourceChannelId, actorUserId),
        await this.repository.findProfileWithChannel(body.sourceChannelId))
      : null;
    if (body.sourceChannelId && !source)
      throw new NotFoundError("Source probe profile not found", undefined, {
        messageKey: "relayChannelProbe.sourceProfileNotFound",
      });
    for (const target of body.targets) {
      try {
        const channel = await this.resolveConfigTarget(target.channelId, target.memberChannelId, actorUserId);
        let profile = await this.repository.findProfile(target.channelId);
        if (profile) await this.assertCanModifyBoundProfile(profile.id, actorUserId);
        if (!profile && !source)
          throw new BadRequestError("Configure a template first", undefined, {
            messageKey: "relayChannelProbe.targetProfileRequired",
          });
        if (await this.repository.findActiveRun(target.channelId))
          throw new ConflictError("Probe is running", undefined, {
            messageKey: "relayChannelProbe.probeAlreadyQueued",
          });
        const template =
          source && target.channelId !== body.sourceChannelId && (!profile || body.overwriteExisting)
            ? source
            : profile;
        if (!template)
          throw new BadRequestError("Configure a template first", undefined, {
            messageKey: "relayChannelProbe.targetProfileRequired",
          });
        const format = target.probeFormat ?? template.probeFormat;
        const model = target.probeModel ?? template.probeModel;
        if (format !== template.probeFormat && target.probePayload === undefined)
          throw new BadRequestError("Format changes require a compatible request payload", undefined, {
            messageKey: "relayChannelProbe.formatChangeRequiresPayload",
          });
        this.assertProbeRelayChannelCompatibility(channel, format, model);
        assertProbeEndpointCompatibility(defaultProbeEndpoint(format as ProbeFormat), format as ProbeFormat);
        if (template === source && source) {
          // Validate first; a rejected target must not retain an unusable copied profile.
          profile = await this.repository.copyProfile(source, target.channelId, false, reserved?.get(target.channelId));
        }
        if (!profile)
          throw new BadRequestError("Configure a template first", undefined, {
            messageKey: "relayChannelProbe.targetProfileRequired",
          });
        const stored = await this.accountRepository.upsertTarget(
          profile.id,
          target.memberChannelId ?? target.channelId,
          {
            ...(target.probeFormat !== undefined ? { probeFormat: target.probeFormat } : {}),
            ...(target.probeModel !== undefined ? { probeModel: target.probeModel } : {}),
            ...(target.probePayload !== undefined
              ? { probePayload: target.probePayload as Prisma.InputJsonValue }
              : {}),
            ...(target.probeGroup !== undefined ? { probeGroup: target.probeGroup.trim() } : {}),
          },
        );
        configured.push(this.toTargetConfigDto(target.channelId, target.memberChannelId, stored)!);
      } catch (error) {
        rejected.push({
          channelId: target.channelId,
          ...(target.memberChannelId ? { memberChannelId: target.memberChannelId } : {}),
          reason: this.safeError(error),
        });
      }
    }
    return { configured, rejected };
  }

  async bindAccounts(
    input: BindRelayChannelProbeAccountsRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<ConfigureRelayChannelProbeTargetsResponse> {
    const parsed = bindRelayChannelProbeAccountsBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid probe bindings", undefined, { messageKey: "errors.badRequest" });
    const body = parsed.data;
    return RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:BindProbeAccount",
      actorUserId,
      request,
      async (guard) => {
        const configured: RelayChannelProbeTargetConfigDto[] = [],
          rejected: ConfigureRelayChannelProbeTargetsResponse["rejected"] = [];
        for (const target of body.targets) {
          try {
            platformRelayChannelArn(target.channelId);
            if (target.memberChannelId) platformRelayChannelArn(target.memberChannelId);
            if (target.accountId) platformRelayProbeAccountArn(target.accountId);
            const record = await this.channelLockService.withWrite(target.channelId, () =>
              RelayProbeAccountBindingRepository.getInstance().bind(target, guard),
            );
            if (record) configured.push(record);
          } catch {
            rejected.push({
              channelId: target.channelId,
              ...(target.memberChannelId ? { memberChannelId: target.memberChannelId } : {}),
              reason: translateMessage("permission.insufficientPermission", request?.locale ?? DEFAULT_BACKEND_LOCALE),
            });
          }
        }
        return { configured, rejected };
      },
      () => this.bindAccountsLegacy(body, actorUserId),
    );
  }

  private async bindAccountsLegacy(
    body: BindRelayChannelProbeAccountsRequest,
    actorUserId: string,
  ): Promise<ConfigureRelayChannelProbeTargetsResponse> {
    const configured: RelayChannelProbeTargetConfigDto[] = [];
    const rejected: ConfigureRelayChannelProbeTargetsResponse["rejected"] = [];
    for (const target of body.targets) {
      try {
        await this.resolveConfigTarget(target.channelId, target.memberChannelId, actorUserId);
        const profile = await this.repository.findProfile(target.channelId);
        if (!profile)
          throw new BadRequestError("Configure a template first", undefined, {
            messageKey: "relayChannelProbe.targetProfileRequired",
          });
        if (await this.repository.findActiveRun(target.channelId))
          throw new ConflictError("Probe is running", undefined, {
            messageKey: "relayChannelProbe.probeAlreadyQueued",
          });
        if (target.accountId) await this.accountService.assertExists(target.accountId);
        const stored = await this.accountRepository.upsertTarget(
          profile.id,
          target.memberChannelId ?? target.channelId,
          { accountId: target.accountId },
        );
        configured.push(this.toTargetConfigDto(target.channelId, target.memberChannelId, stored)!);
      } catch (error) {
        rejected.push({
          channelId: target.channelId,
          ...(target.memberChannelId ? { memberChannelId: target.memberChannelId } : {}),
          reason: this.safeError(error),
        });
      }
    }
    return { configured, rejected };
  }

  async listRuns(
    channelId: string,
    actorUserId: string,
    page = 1,
    pageSize = 20,
    memberChannelId?: string,
    request?: TypedRequest,
  ) {
    const parsed = relayChannelProbeRunsQuerySchema.safeParse({ page, pageSize, memberChannelId });
    if (!parsed.success)
      throw new BadRequestError("Invalid probe history pagination", undefined, { messageKey: "errors.badRequest" });
    return RelayProbeReadIamService.getInstance().read(
      "quyan:relay:ListProbeRuns",
      actorUserId,
      request,
      async ({ principal, decide, recheck, visible }) => {
        try {
          platformRelayChannelArn(channelId);
          if (parsed.data.memberChannelId) platformRelayChannelArn(parsed.data.memberChannelId);
        } catch {
          throw iamAccountDenied();
        }
        return RelayProbeRunHistoryReadRepository.getInstance().list(
          principal,
          { channelId, memberChannelId: parsed.data.memberChannelId, page, pageSize },
          decide,
          recheck,
          visible,
          (run) => this.toRunDto(run),
        );
      },
      () => this.listRunsLegacy(channelId, actorUserId, page, pageSize, memberChannelId),
    );
  }
  private async listRunsLegacy(
    channelId: string,
    actorUserId: string,
    page: number,
    pageSize: number,
    memberChannelId?: string,
  ) {
    await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    if (memberChannelId) await this.assertPoolMember(channelId, memberChannelId);
    const result = await this.repository.listRuns(channelId, page, pageSize, memberChannelId);
    return { items: result.items.map((record) => this.toRunDto(record)), total: result.total, page, pageSize };
  }

  /**
   * Poll only the channels the console knows are active. This deliberately
   * avoids rebuilding profiles, pool topology, and every channel overview on
   * each polling interval.
   */
  async listLatestRuns(
    body: RelayChannelProbeLatestRunRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<RelayChannelProbeLatestRunDto[]> {
    return RelayProbeLatestRunReadIamService.getInstance().latest(
      actorUserId,
      body,
      request,
      (run) => this.toRunDto(run),
      () => this.listLatestRunsLegacy(body, actorUserId),
    );
  }
  private async listLatestRunsLegacy(
    body: RelayChannelProbeLatestRunRequest,
    actorUserId: string,
  ): Promise<RelayChannelProbeLatestRunDto[]> {
    const targets = body.targets;
    const uniqueChannelIds = [...new Set(targets.map((target) => target.channelId))];
    await Promise.all(
      uniqueChannelIds.map((channelId) => RelayChannelService.getInstance().getChannel(channelId, actorUserId)),
    );
    const runs = await this.repository.listLatestRuns(uniqueChannelIds);
    const runMap = new Map(runs.map((run) => [`${run.relayChannelId}:${run.probeMemberChannelId || ""}`, run]));
    return targets.map((target) => {
      const latestRun = runMap.get(`${target.channelId}:${target.memberChannelId || ""}`);
      return {
        ...target,
        ...(latestRun ? { latestRun: this.toRunDto(latestRun) } : {}),
      };
    });
  }

  async clearRunHistory(
    channelId: string,
    scope: RelayChannelProbeRunHistoryScope,
    actorUserId: string,
    memberChannelId?: string,
    request?: TypedRequest,
  ): Promise<ClearRelayChannelProbeRunHistoryResponse> {
    const parsed = clearRelayChannelProbeRunHistoryQuerySchema.safeParse({ scope, memberChannelId });
    if (!parsed.success)
      throw new BadRequestError("Invalid probe history clear scope", undefined, { messageKey: "errors.badRequest" });
    return RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:ClearProbeHistory",
      actorUserId,
      request,
      async (guard) => {
        try {
          platformRelayChannelArn(channelId);
          if (parsed.data.memberChannelId) platformRelayChannelArn(parsed.data.memberChannelId);
        } catch {
          throw iamAccountDenied();
        }
        return RelayProbeRunHistoryMutationRepository.getInstance().clear(
          channelId,
          scope,
          parsed.data.memberChannelId,
          guard,
        );
      },
      () => this.clearRunHistoryLegacy(channelId, scope, actorUserId, memberChannelId),
    );
  }
  private async clearRunHistoryLegacy(
    channelId: string,
    scope: RelayChannelProbeRunHistoryScope,
    actorUserId: string,
    memberChannelId?: string,
  ): Promise<ClearRelayChannelProbeRunHistoryResponse> {
    await RelayChannelService.getInstance().getChannel(channelId, actorUserId);
    if (memberChannelId) await this.assertPoolMember(channelId, memberChannelId);
    const result = await this.repository.clearRunHistory(channelId, scope, memberChannelId);
    return { deleted: result.count };
  }

  async applyRuns(
    input: ApplyRelayChannelProbeRunsRequest,
    actorUserId: string,
    request?: TypedRequest,
  ): Promise<ApplyRelayChannelProbeRunsResponse> {
    const parsed = applyRelayChannelProbeRunsBodySchema.safeParse(input);
    if (!parsed.success)
      throw new BadRequestError("Invalid probe applications", undefined, { messageKey: "errors.badRequest" });
    const body = parsed.data;
    return RelayProbeMutationIamService.getInstance().mutate(
      "quyan:relay:ApplyProbeRun",
      actorUserId,
      request,
      async (guard) => {
        let applied = 0;
        const rejected: ApplyRelayChannelProbeRunsResponse["rejected"] = [];
        const overrides = new Map((body.overrides ?? []).map((row) => [row.runId, row.multiplier]));
        for (const runId of body.runIds) {
          try {
            if (
              await RelayProbeRunApplyRepository.getInstance().apply(
                runId,
                overrides.get(runId),
                Boolean(body.forceLargeChange),
                guard,
                (channelId, operation) => this.channelLockService.withWrite(channelId, operation),
              )
            )
              applied++;
          } catch (error) {
            // Only parameter-free, closed-domain diagnostics may reach this partial-success response.
            const messageKey =
              error instanceof BadRequestError || error instanceof ConflictError
                ? (
                    [
                      "relayChannelProbe.resultNotApplicable",
                      "relayChannelProbe.resultStabilityFailed",
                      "relayChannelProbe.suggestionExpired",
                      "relayChannelProbe.legacyResultMissingBillingSnapshot",
                      "relayChannelProbe.multiplierChangedReprobe",
                      "relayChannelProbe.billingConfigChangedReprobe",
                      "relayChannelProbe.largeMultiplierChangeNeedsConfirmation",
                      "relayChannelProbe.modelNoLocalPricing",
                      "relayChannelProbe.modelMissingUpstreamId",
                    ] as const
                  ).find((key) => key === error.messageKey)
                : undefined;
            rejected.push({
              runId,
              reason: translateMessage(
                messageKey ?? "permission.insufficientPermission",
                request?.locale ?? DEFAULT_BACKEND_LOCALE,
              ),
            });
          }
        }
        return { applied, rejected };
      },
      () => this.applyRunsLegacy(body, actorUserId),
    );
  }
  private async applyRunsLegacy(
    body: ApplyRelayChannelProbeRunsRequest,
    actorUserId: string,
  ): Promise<ApplyRelayChannelProbeRunsResponse> {
    const runs = await this.repository.findRunsWithChannels(body.runIds);
    const overrides = new Map((body.overrides || []).map((item) => [item.runId, item.multiplier]));
    const rejected: Array<{ runId: string; reason: string }> = [];
    let applied = 0;
    for (const run of runs) {
      try {
        await RelayChannelService.getInstance().getChannel(run.relayChannelId, actorUserId);
        if (run.status !== "succeeded" || run.suggestedMultiplier == null || run.appliedAt)
          throw new BadRequestError("探针结果不可应用", undefined, {
            messageKey: "relayChannelProbe.resultNotApplicable",
          });
        if (run.calibrationStatus !== "verified")
          throw new BadRequestError("探针结果未通过稳定性校验", undefined, {
            messageKey: "relayChannelProbe.resultStabilityFailed",
          });
        if (!run.finishedAt || Date.now() - run.finishedAt.getTime() > SUGGESTION_MAX_AGE_MS)
          throw new BadRequestError("探针建议已过期", undefined, { messageKey: "relayChannelProbe.suggestionExpired" });
        if (
          run.sourceChannelMultiplier == null ||
          Number(run.relayChannel.multiplier) !== Number(run.sourceChannelMultiplier)
        )
          throw new ConflictError("渠道倍率已变更，请重新探针", undefined, {
            messageKey: "relayChannelProbe.multiplierChangedReprobe",
          });
        if (!run.profile || !run.pricingFingerprint)
          throw new BadRequestError("旧探针结果缺少计费快照，不可应用", undefined, {
            messageKey: "relayChannelProbe.legacyResultMissingBillingSnapshot",
          });
        const currentProfile = await this.repository.findProfileWithChannel(run.relayChannelId);
        if (!currentProfile)
          throw new BadRequestError("Probe profile was removed", undefined, {
            messageKey: "relayChannelProbe.profileNotFound",
          });
        const target = await this.accountRepository.findTarget(
          currentProfile.id,
          run.probeMemberChannelId ?? run.relayChannelId,
        );
        const effectiveProfile = {
          ...currentProfile,
          probeFormat: target?.probeFormat ?? currentProfile.probeFormat,
          probeEndpoint: target?.probeFormat
            ? defaultProbeEndpoint(target.probeFormat as ProbeFormat)
            : currentProfile.probeEndpoint,
          probeModel: target?.probeModel ?? currentProfile.probeModel,
          probePayload: target?.probePayload ?? currentProfile.probePayload,
        } as ProbeProfileRecord;
        const currentPricing = await this.resolveProbeModelPricing(effectiveProfile, run.probeMemberChannelId);
        const currentFingerprint = this.fingerprintPricingSnapshot(
          await this.createPricingSnapshot(effectiveProfile, currentPricing.rate, run.probeMemberChannelId),
        );
        if (currentFingerprint !== run.pricingFingerprint)
          throw new ConflictError("探针计费配置已变更，请重新探针", undefined, {
            messageKey: "relayChannelProbe.billingConfigChangedReprobe",
          });
        const targetMultiplier = overrides.get(run.id) ?? Number(run.suggestedMultiplier);
        const sourceMultiplier = Number(run.sourceChannelMultiplier);
        if (
          !body.forceLargeChange &&
          Math.abs(targetMultiplier - sourceMultiplier) / Math.max(sourceMultiplier, Number.EPSILON) >
            LARGE_MULTIPLIER_CHANGE_RATIO
        ) {
          const previous = await this.repository.findRecentVerifiedRuns(
            run.relayChannelId,
            run.probeMemberChannelId,
            run.id,
            new Date(Date.now() - SUGGESTION_MAX_AGE_MS),
          );
          const previousSuggestedMultiplier =
            previous[0]?.suggestedMultiplier == null ? undefined : Number(previous[0].suggestedMultiplier);
          if (requiresLargeMultiplierConfirmation(sourceMultiplier, targetMultiplier, previousSuggestedMultiplier))
            throw new BadRequestError("大幅倍率变更需要另一条独立、稳定的探针结果确认", undefined, {
              messageKey: "relayChannelProbe.largeMultiplierChangeNeedsConfirmation",
            });
        }
        const appliedRun = await this.repository.applySuggestedMultiplier({
          runId: run.id,
          channelId: run.relayChannelId,
          expectedMultiplier: run.sourceChannelMultiplier,
          suggestedMultiplier: targetMultiplier,
          actorUserId,
        });
        if (!appliedRun)
          throw new ConflictError("渠道倍率已变更，请重新探针", undefined, {
            messageKey: "relayChannelProbe.multiplierChangedReprobe",
          });
        applied += 1;
      } catch (error) {
        rejected.push({ runId: run.id, reason: error instanceof Error ? error.message : "应用失败" });
      }
    }
    const foundRunIds = new Set(runs.map((run) => run.id));
    for (const runId of body.runIds) if (!foundRunIds.has(runId)) rejected.push({ runId, reason: "探针记录不存在" });
    return { applied, rejected };
  }

  start(): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => void this.schedulePendingRuns(), 5_000);
    this.schedulerTimer.unref();
    this.cleanupTimer = setInterval(() => void this.cleanupExpiredRuns(), 60 * 60 * 1000);
    this.cleanupTimer.unref();
    void this.schedulePendingRuns();
    void this.cleanupExpiredRuns();
  }

  stop(): void {
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.schedulerTimer = undefined;
    this.cleanupTimer = undefined;
  }

  private async schedulePendingRuns(): Promise<void> {
    if (this.scheduling) return;
    this.scheduling = true;
    try {
      const availableSlots = getAIResourceConfig().relay.channelProbe.maxConcurrency - this.activeRunIds.size;
      if (availableSlots <= 0) return;
      const now = new Date();
      // Inspect more than the immediate capacity so a queued job in an active
      // group never prevents an independent group from starting.
      const candidates = await this.repository.findClaimableRuns(now, availableSlots * 8);
      for (const candidate of candidates) {
        if (this.activeRunIds.size >= getAIResourceConfig().relay.channelProbe.maxConcurrency) break;
        const scope = getProbeSchedulingScope(candidate.relayChannelId, candidate.profile?.probeGroup);
        if (this.activeRunIds.has(candidate.id) || this.activeSchedulingScopes.has(scope)) continue;

        const resource = AIResourceService.getInstance().tryAcquire();
        if (!resource) break;
        const owner = randomUUID();
        let claimed;
        try {
          claimed = await this.repository.claimRun(candidate.id, owner, now, new Date(Date.now() + RUN_LEASE_MS));
        } catch (error) {
          resource.release();
          throw error;
        }
        if (!claimed.count) {
          resource.release();
          continue;
        }

        this.activeRunIds.add(candidate.id);
        this.activeSchedulingScopes.add(scope);
        void aiResourceContext
          .run(resource, () => this.executeRun(candidate.id, owner))
          .catch((error) =>
            logger.error("Relay channel probe worker crashed", { runId: candidate.id, error: this.safeError(error) }),
          )
          .finally(() => {
            resource.release();
            this.activeRunIds.delete(candidate.id);
            this.activeSchedulingScopes.delete(scope);
            void this.schedulePendingRuns();
          });
      }
    } finally {
      this.scheduling = false;
    }
  }

  private async executeRun(runId: string, owner: string): Promise<void> {
    try {
      const recheck = await RelayProbeRunExecutionIamService.getInstance().prepare(runId, owner);
      await withProbeRunExecution(recheck, () => this.executeAuthorizedRun(runId, owner));
    } catch {
      const cancelled = await this.repository.completeClaimedRun(runId, owner, {
        status: "cancelled",
        finishedAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
        errorMessage: "Probe execution authorization unavailable",
      });
      if (!cancelled.count) return;
      const identity = await this.repository.findRunQueueIdentity(runId);
      if (identity)
        await this.redis
          .deleteIfValueMatches(
            relayProbeQueueSlotKey(identity.relayChannelId, identity.probeMemberChannelId ?? undefined),
            runId,
          )
          .catch(() => null);
    }
  }
  private async executeAuthorizedRun(runId: string, owner: string): Promise<void> {
    await assertProbeRunExecution();
    const run = await this.repository.findRunWithProfile(runId);
    if (!run || run.leaseOwner !== owner) return;
    if (!run.profile) {
      const finalized = await this.repository.completeClaimedRun(runId, owner, {
        status: "cancelled",
        finishedAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
        errorMessage: "探针档案已清空，任务已取消",
      });
      if (finalized.count)
        await this.redis
          .deleteIfValueMatches(
            relayProbeQueueSlotKey(run.relayChannelId, run.probeMemberChannelId ?? undefined),
            runId,
          )
          .catch(() => null);
      return;
    }
    const leaseHeartbeat = setInterval(
      () => {
        void this.repository.heartbeatRun(runId, owner, new Date(Date.now() + RUN_LEASE_MS));
      },
      Math.floor(RUN_LEASE_MS / 3),
    );
    leaseHeartbeat.unref();
    let accountBound = false,
      completed = false;
    try {
      const original = run.profile;
      const target = await this.accountRepository.findTarget(
        original.id,
        run.probeMemberChannelId ?? original.relayChannelId,
      );
      accountBound = Boolean(target?.accountId);
      const profile = {
        ...original,
        probeFormat: target?.probeFormat ?? original.probeFormat,
        probeEndpoint: target?.probeFormat
          ? defaultProbeEndpoint(target.probeFormat as ProbeFormat)
          : original.probeEndpoint,
        probeModel: target?.probeModel ?? original.probeModel,
        probePayload: target?.probePayload ?? original.probePayload,
        probeGroup: target?.probeGroup ?? original.probeGroup,
      } as ProbeProfileRecord;
      const pricing = await this.resolveProbeModelPricing(profile, run.probeMemberChannelId);
      const lockChannelId = run.probeMemberChannelId || profile.relayChannelId;
      const executeSamples = () =>
        this.channelLockService.withWrite(
          lockChannelId,
          () => this.executeSamples(profile, run, pricing, target?.accountId ?? undefined),
          PROBE_LOCK_ACQUIRE_TIMEOUT_MS,
        );
      const scopes = resolveProbeLockScopes(profile.probeGroup, target?.accountId);
      const withScopes = (index: number): ReturnType<typeof executeSamples> =>
        index >= scopes.length
          ? executeSamples()
          : this.channelLockService.withWrite(scopes[index]!, () => withScopes(index + 1), GROUP_LOCK_TIMEOUT_MS);
      const result = await withScopes(0);
      await assertProbeRunExecution();
      const finalized = await this.repository.completeClaimedRun(runId, owner, {
        status: result.succeededCount ? "succeeded" : "failed",
        finishedAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
        upstreamBalanceBefore: result.upstreamBalanceBefore,
        upstreamBalanceAfter: result.upstreamBalanceAfter,
        upstreamBalanceDelta: result.upstreamBalanceDelta,
        upstreamRateMultiplier: Number(profile.upstreamRateMultiplier),
        localBalanceBefore: 0,
        localBalanceAfter: result.localBalanceDelta == null ? 0 : -result.localBalanceDelta,
        localBalanceDelta: result.localBalanceDelta ?? 0,
        baseLocalCost: result.baseLocalCost,
        requestTokens: result.requestTokens,
        responseTokens: result.responseTokens,
        totalTokens: result.totalTokens,
        cacheCreationTokens: result.cacheCreationTokens,
        cacheReadTokens: result.cacheReadTokens,
        cacheBusterId: result.samples.find((sample) => sample.accepted)?.cacheBusterId,
        upstreamUsage: result.upstreamUsage as Prisma.InputJsonValue,
        costBreakdown: result.costBreakdown as unknown as Prisma.InputJsonValue,
        suggestedMultiplier: result.suggestedMultiplier,
        sourceChannelMultiplier: profile.relayChannel.multiplier,
        sampleSucceededCount: result.succeededCount,
        sampleAcceptedCount: result.acceptedCount,
        sampleDiscardedCount: result.discardedCount,
        warmupRequestCount: result.warmupRequestCount,
        warmupCacheCreationTokens: result.warmupCacheCreationTokens,
        warmupCacheReadTokens: result.warmupCacheReadTokens,
        warmupUsage: result.warmupUsage as Prisma.InputJsonValue,
        samples: result.samples as unknown as Prisma.InputJsonValue,
        calibrationStatus: result.calibrationStatus,
        pricingFingerprint: result.pricingFingerprint,
        pricingSnapshot: result.pricingSnapshot as Prisma.InputJsonValue,
        balanceSnapshots: result.balanceSnapshots as Prisma.InputJsonValue,
        errorMessage: result.succeededCount ? null : (result.samples[0]?.errorMessage ?? "所有探针样本均失败"),
      });
      completed = finalized.count > 0;
    } catch (error) {
      const finalized = await this.repository.completeClaimedRun(runId, owner, {
        status: axios.isAxiosError(error) && error.code === "ECONNABORTED" ? "timed_out" : "failed",
        finishedAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
        errorMessage: accountBound ? "号池探针执行失败，请检查账号状态和登录冷却" : this.safeError(error),
      });
      completed = finalized.count > 0;
    } finally {
      clearInterval(leaseHeartbeat);
      if (completed)
        await this.redis
          .deleteIfValueMatches(
            relayProbeQueueSlotKey(run.profile.relayChannelId, run.probeMemberChannelId || undefined),
            runId,
          )
          .catch(() => null);
    }
  }

  private async executeSamples(
    profile: ProbeProfileRecord,
    run: ProbeRunRecord,
    pricing: { rate: ModelPricingItemDto; upstreamModelId: string },
    accountId?: string,
  ) {
    const workflow = profile.workflow as unknown as RelayChannelProbeWorkflowStepDto[];
    const samples: RelayChannelProbeSampleDto[] = [];
    const warmups: Array<{ cacheCreationTokens: number; cacheReadTokens: number; usage: Record<string, unknown> }> = [];
    let costBreakdown: RelayChannelProbeCostBreakdownDto | undefined;
    const pricingSnapshot = await this.createPricingSnapshot(profile, pricing.rate, run.probeMemberChannelId);
    const balanceTolerance = Number(profile.balanceSettlementTolerance);
    const balanceReads = profile.balanceSettlementReads;
    const staticCredential = accountId ? await this.accountService.getStaticCredential(accountId) : undefined;
    const readBalance = (variables: Record<string, string>, baseline?: number) =>
      this.readSettledBalance(
        workflow,
        { ...variables },
        balanceTolerance,
        balanceReads,
        baseline,
        accountId,
        staticCredential,
      );
    let accountReloginAttempted = false;
    for (let index = 0; index < run.sampleCount; index += 1) {
      let modelRequestSent = false;
      let observedAccountToken: string | undefined;
      try {
        await assertProbeRunExecution();
        const executionChannel = this.resolveProbeExecutionChannel(profile, run.probeMemberChannelId);
        const variables = await this.resolveProbeVariables(profile, executionChannel.id, accountId, staticCredential);
        observedAccountToken = accountId ? variables.accountToken : undefined;
        const cacheBusterId = run.cacheMode === "allow-cache" ? undefined : randomUUID();
        if (run.cacheMode === "warm-and-read") {
          const warmupBefore = await this.runProbePhase("读取预热前稳定余额", () => readBalance(variables));
          const warmup = await this.runProbePhase("缓存预热请求", () => {
            modelRequestSent = true;
            return this.callUpstream(
              profile,
              executionChannel,
              variables,
              pricing.upstreamModelId,
              true,
              run.forceWithoutCacheBuster,
              cacheBusterId,
              run.probeEndpoint as RelayChannelProbeEndpoint,
            );
          });
          const warmupUsage = this.extractUsage(warmup.response);
          assertProbeUsage(warmupUsage);
          warmups.push({
            cacheCreationTokens: warmupUsage.cacheCreationTokens,
            cacheReadTokens: warmupUsage.cacheReadTokens,
            usage: warmupUsage.upstreamUsage,
          });
          // A warmup must finish posting before its matching measurement baseline.
          await readBalance(variables, warmupBefore.balance);
        }
        const before = await this.runProbePhase("读取请求前稳定余额", () => readBalance(variables));
        await waitForProbeSettlement(PROBE_BEFORE_REQUEST_SETTLEMENT_DELAY_MS);
        const upstream = await this.runProbePhase("最小模型请求", () => {
          modelRequestSent = true;
          return this.callUpstream(
            profile,
            executionChannel,
            variables,
            pricing.upstreamModelId,
            run.cacheMode !== "allow-cache",
            run.forceWithoutCacheBuster,
            cacheBusterId,
            run.probeEndpoint as RelayChannelProbeEndpoint,
          );
        });
        const usage = this.extractUsage(upstream.response);
        assertProbeUsage(usage);
        const after = await this.runProbePhase("等待上游扣费稳定", () => readBalance(variables, before.balance));
        const divisor = Number(profile.upstreamBalanceDivisor);
        if (!Number.isFinite(divisor) || divisor <= 0)
          throw new BadRequestError("上游余额换算除数无效", undefined, {
            messageKey: "relayChannelProbe.invalidBalanceDivisor",
          });
        const upstreamBalanceBefore = before.balance / divisor;
        const upstreamBalanceAfter = after.balance / divisor;
        const upstreamBalanceDelta = upstreamBalanceBefore - upstreamBalanceAfter;
        const calculated = await this.calculateBaseCost(profile, usage, pricing.rate);
        costBreakdown ??= calculated.breakdown;
        const cacheHitVerified = run.cacheMode !== "warm-and-read" || usage.cacheReadTokens > 0;
        const measurementInputInjected = upstream.measurementInputInjected;
        const hasMeasurableBalanceDelta = upstreamBalanceDelta > balanceTolerance;
        const comparable =
          cacheHitVerified &&
          measurementInputInjected &&
          hasMeasurableBalanceDelta &&
          profile.upstreamCurrency === profile.localCurrency &&
          calculated.baseCost > 0 &&
          usage.totalTokens > 0;
        const suggestedMultiplier = comparable
          ? calculateSuggestedProbeMultiplier(
              upstreamBalanceDelta,
              Number(profile.upstreamRateMultiplier),
              Number(run.distributionMultiplier),
              calculated.baseCost,
            )
          : undefined;
        const status = !measurementInputInjected || !hasMeasurableBalanceDelta ? "low_signal" : "succeeded";
        samples.push({
          index: index + 1,
          status,
          accepted: suggestedMultiplier != null,
          cacheBusterId: upstream.cacheBusterId,
          upstreamBalanceBefore,
          upstreamBalanceAfter,
          upstreamBalanceDelta,
          baseLocalCost: calculated.baseCost,
          requestTokens: usage.requestTokens,
          responseTokens: usage.responseTokens,
          totalTokens: usage.totalTokens,
          cacheCreationTokens: usage.cacheCreationTokens,
          cacheReadTokens: usage.cacheReadTokens,
          upstreamUsage: usage.upstreamUsage,
          suggestedMultiplier,
          cacheHitVerified,
          measurementInputInjected,
          balanceSnapshots: [
            ...before.snapshots.map((snapshot) => ({ phase: "before" as const, ...snapshot })),
            ...after.snapshots.map((snapshot) => ({ phase: "after" as const, ...snapshot })),
          ],
          errorMessage: !measurementInputInjected
            ? "当前请求体不包含可扩展的文本字段，无法形成足够测量信号"
            : !hasMeasurableBalanceDelta
              ? "余额变化低于配置的最小可分辨阈值"
              : cacheHitVerified
                ? undefined
                : "缓存命中未被上游用量验证",
        });
      } catch (error) {
        await assertProbeRunExecution();
        const balanceUnauthorized =
          accountId && error instanceof Error && error.message.includes("PROBE_BALANCE_AUTH_EXPIRED");
        if (balanceUnauthorized && !staticCredential) {
          // A balance 401 is distinct from an upstream model-key 401. Evict the
          // session, but never reissue a model request that may have been billed.
          if (observedAccountToken) await this.accountService.invalidateSession(accountId, observedAccountToken);
          if (!modelRequestSent && !accountReloginAttempted) {
            accountReloginAttempted = true;
            try {
              await this.accountService.getToken(accountId);
              index -= 1;
              continue;
            } catch {
              // The account cooldown or login failure is enforced by getToken.
            }
          }
        }
        // A shared session may have appeared in a workflow URL/header/body. Do not
        // expose arbitrary upstream diagnostics containing a credential in a run DTO.
        const errorMessage = staticCredential
          ? translateMessage(
              balanceUnauthorized
                ? "relayChannelProbe.accountStaticUnauthorized"
                : "relayChannelProbe.accountStaticBalanceFailed",
              DEFAULT_BACKEND_LOCALE,
            )
          : accountId
            ? "余额请求失败；号池令牌可能已失效，请在登录冷却后重新运行"
            : this.safeError(error);
        samples.push({
          index: index + 1,
          status: errorMessage.includes("PROBE_BALANCE_SETTLEMENT_TIMEOUT") ? "settlement_timeout" : "failed",
          accepted: false,
          errorMessage,
        });
        // A charge may already have posted. Never repeat the model request after
        // a balance/session failure within the same account-bound run.
        if (accountId && (modelRequestSent || balanceUnauthorized)) break;
      }
    }
    const { accepted, discardedCount, calibrationStatus } = finalizeProbeCalibration(
      samples,
      run.strictCalibrationValidation,
    );
    const baseLocalCost = averageProbeSampleValue(accepted, "baseLocalCost");
    const upstreamBalanceDelta = averageProbeSampleValue(accepted, "upstreamBalanceDelta");
    const localBalanceDelta =
      upstreamBalanceDelta == null
        ? undefined
        : upstreamBalanceDelta * Number(profile.upstreamRateMultiplier) * Number(run.distributionMultiplier);
    return {
      samples,
      succeededCount: samples.filter((sample) => sample.status !== "failed" && sample.status !== "settlement_timeout")
        .length,
      acceptedCount: accepted.length,
      discardedCount,
      warmupRequestCount: warmups.length,
      warmupCacheCreationTokens: warmups.reduce((sum, item) => sum + item.cacheCreationTokens, 0) || undefined,
      warmupCacheReadTokens: warmups.reduce((sum, item) => sum + item.cacheReadTokens, 0) || undefined,
      warmupUsage: warmups.length ? { samples: warmups.map((item) => item.usage) } : undefined,
      upstreamBalanceBefore: averageProbeSampleValue(accepted, "upstreamBalanceBefore"),
      upstreamBalanceAfter: averageProbeSampleValue(accepted, "upstreamBalanceAfter"),
      upstreamBalanceDelta,
      localBalanceDelta,
      baseLocalCost,
      requestTokens: averageProbeSampleValue(accepted, "requestTokens"),
      responseTokens: averageProbeSampleValue(accepted, "responseTokens"),
      totalTokens: averageProbeSampleValue(accepted, "totalTokens"),
      cacheCreationTokens: averageProbeSampleValue(accepted, "cacheCreationTokens"),
      cacheReadTokens: averageProbeSampleValue(accepted, "cacheReadTokens"),
      suggestedMultiplier:
        calibrationStatus === "verified" ? averageProbeSampleValue(accepted, "suggestedMultiplier") : undefined,
      upstreamUsage: this.toAggregateUpstreamUsage(samples),
      costBreakdown,
      calibrationStatus,
      pricingSnapshot,
      pricingFingerprint: this.fingerprintPricingSnapshot(pricingSnapshot),
      balanceSnapshots: samples.flatMap((sample) => sample.balanceSnapshots ?? []),
    };
  }

  private async readBalanceSnapshot(
    workflow: RelayChannelProbeWorkflowStepDto[],
    variables: Record<string, string>,
    accountId?: string,
    staticCredential?: ProbeStaticCredential,
  ): Promise<ProbeBalanceSnapshot> {
    let balance: number | undefined;
    for (const step of workflow) {
      if (staticCredential) variables.accountToken = staticCredential.staticAccessToken;
      else if (accountId) variables = await this.accountService.getRequestVariables(accountId, step, variables);
      const rawUrl = interpolateRequiredProbeVariables(step.url, variables) as string;
      if (staticCredential) this.accountService.assertStaticRequest(staticCredential, step, rawUrl);
      const safe = configureAIOutboundAgents(await assertSafeOutboundUrl(rawUrl));
      try {
        await assertProbeRunExecution();
        const body = interpolateRequiredProbeVariables(step.body || {}, variables);
        const headers = getProbeWorkflowHeaders(
          step.method,
          interpolateRequiredProbeVariables(step.headers || {}, variables) as Record<string, string>,
        );
        const response = await axios
          .request({
            method: step.method,
            url: safe.url.toString(),
            headers,
            params: interpolateRequiredProbeVariables(step.query || {}, variables),
            data: getProbeWorkflowRequestBody(step.method, body),
            httpAgent: safe.httpAgent,
            httpsAgent: safe.httpsAgent,
            // A probe must use the validated and DNS-pinned target directly. Letting
            // Axios inherit HTTP(S)_PROXY bypasses that boundary and can turn a bad
            // deployment proxy into an opaque "Invalid IP address" probe failure.
            proxy: false,
            timeout: PROBE_TIMEOUT_MS,
            maxRedirects: 0,
            maxContentLength: MAX_RESPONSE_BYTES,
            validateStatus: (status) => status >= 200 && status < 300,
          })
          .catch((error: unknown) => {
            if (variables.accountToken && axios.isAxiosError(error) && error.response?.status === 401)
              throw new BadRequestError("PROBE_BALANCE_AUTH_EXPIRED", undefined, {
                messageKey: "relayChannelProbe.accountBalanceUnauthorized",
              });
            throw error;
          });
        for (const [name, path] of Object.entries(step.extract || {})) {
          const value = readProbeJsonPath(response.data, path);
          if (value == null)
            throw new BadRequestError(`探针变量 ${name} 未在上游响应中找到`, undefined, {
              messageKey: "relayChannelProbe.variableNotFound",
              messageParams: { variable: name },
            });
          variables[name] = String(value);
        }
        if (step.balancePath) {
          balance = toNumber(readProbeJsonPath(response.data, step.balancePath));
          if (balance === undefined)
            throw new BadRequestError("上游余额字段不是有效数值", undefined, {
              messageKey: "relayChannelProbe.invalidBalanceValue",
            });
        }
      } finally {
        safe.httpAgent.destroy();
        safe.httpsAgent.destroy();
      }
    }
    if (balance === undefined)
      throw new BadRequestError("余额工作流未返回余额", undefined, {
        messageKey: "relayChannelProbe.balanceWorkflowNoBalance",
      });
    return { balance, observedAt: new Date().toISOString() };
  }

  private async readSettledBalance(
    workflow: RelayChannelProbeWorkflowStepDto[],
    variables: Record<string, string>,
    tolerance: number,
    stableReadCount: number,
    baseline?: number,
    accountId?: string,
    staticCredential?: ProbeStaticCredential,
  ): Promise<{ balance: number; snapshots: ProbeBalanceSnapshot[] }> {
    const normalizedTolerance = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0.000001;
    const requiredReads = Math.max(2, Math.floor(stableReadCount || 2));
    const snapshots: ProbeBalanceSnapshot[] = [];
    const deadline = Date.now() + PROBE_BALANCE_SETTLEMENT_TIMEOUT_MS;
    let stableReads = 0;
    let previous: ProbeBalanceSnapshot | undefined;
    while (Date.now() <= deadline) {
      const snapshot = await this.readBalanceSnapshot(workflow, { ...variables }, accountId, staticCredential);
      snapshots.push(snapshot);
      const chargeObserved = baseline == null || snapshot.balance < baseline - normalizedTolerance;
      stableReads =
        chargeObserved && previous && Math.abs(snapshot.balance - previous.balance) <= normalizedTolerance
          ? stableReads + 1
          : 1;
      if (chargeObserved && stableReads >= requiredReads) return { balance: snapshot.balance, snapshots };
      previous = snapshot;
      await waitForProbeSettlement(PROBE_BALANCE_SETTLEMENT_POLL_MS);
    }
    throw new BadRequestError("PROBE_BALANCE_SETTLEMENT_TIMEOUT:上游余额在超时前未显示稳定扣费", undefined, {
      messageKey: "relayChannelProbe.balanceSettlementTimeout",
    });
  }

  private async callUpstream(
    profile: ProbeProfileRecord,
    channel: RelayChannel,
    variables: Record<string, string>,
    upstreamModelId: string,
    cacheBustingEnabled: boolean,
    forceWithoutCacheBuster: boolean,
    cacheBusterId?: string,
    configuredEndpoint?: RelayChannelProbeEndpoint,
  ): Promise<{ response: Record<string, unknown>; cacheBusterId?: string; measurementInputInjected: boolean }> {
    const format = profile.probeFormat as ProbeFormat;
    const endpoint = normalizeProbeEndpoint(configuredEndpoint ?? profile.probeEndpoint, format);
    assertProbeEndpointCompatibility(endpoint, format);
    const upstreamUrl =
      format === "anthropic"
        ? channel.anthropicUpstreamUrl
        : format === "gemini"
          ? channel.geminiUpstreamUrl
          : channel.openaiUpstreamUrl;
    const apiKey =
      format === "anthropic"
        ? channel.anthropicUpstreamApiKey
        : format === "gemini"
          ? channel.geminiUpstreamApiKey
          : channel.openaiUpstreamApiKey;
    if (!upstreamUrl || !apiKey)
      throw new BadRequestError("渠道缺少对应格式的上游配置", undefined, {
        messageKey: "relayChannel.upstreamConfigMissingForFormat",
      });
    const base = configureAIOutboundAgents(await assertSafeOutboundUrl(upstreamUrl));
    try {
      const interpolatedPayload = interpolateRequiredProbeVariables(
        { ...(profile.probePayload as Record<string, unknown>), model: upstreamModelId },
        Object.fromEntries(
          Object.entries(variables).filter(([name]) => name !== "accountToken" && !name.startsWith("account.")),
        ),
      );
      if (!isRecord(interpolatedPayload))
        throw new BadRequestError("探针请求体必须是 JSON 对象", undefined, {
          messageKey: "relayChannelProbe.requestBodyMustBeJson",
        });
      let payload = interpolatedPayload;
      // Earlier profiles were initialized with {}, which cannot safely carry a cache marker.
      // Preserve every configured field, but turn that exact empty legacy shape into the same
      // minimal request the UI now starts with.
      if (Object.keys(payload).every((key) => key === "model")) {
        payload = { ...payload, ...createDefaultProbePayload(format, endpoint) };
      }
      const measured = injectProbeMeasurementInput(payload, format, profile.measurementInputTokens, endpoint);
      const measurementInputInjected = measured != null;
      if (measured) payload = measured;
      let injectedCacheBusterId: string | undefined;
      if (cacheBustingEnabled) {
        const candidateId = cacheBusterId ?? randomUUID();
        const injected = injectProbeCacheBuster(payload, format, candidateId, endpoint);
        if (injected) {
          payload = injected;
          injectedCacheBusterId = candidateId;
        } else if (!forceWithoutCacheBuster) {
          throw new BadRequestError(
            "PROBE_CACHE_BUSTER_INJECTION_FAILED:当前请求体不包含该接口可注入的提示字段，请应用最小请求预设或修正请求格式",
            undefined,
            { messageKey: "relayChannelProbe.cacheBusterInjectionFailed" },
          );
        }
      }
      const headers: Record<string, string> =
        format === "anthropic"
          ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
          : { Authorization: `Bearer ${apiKey}` };
      const endpointUrl = new URL(buildProbeUpstreamEndpoint(base.url.toString(), format, upstreamModelId, endpoint));
      if (format === "gemini") endpointUrl.searchParams.set("key", apiKey);
      await assertProbeRunExecution();
      const response = await axios.post(endpointUrl.toString(), payload, {
        headers,
        httpAgent: base.httpAgent,
        httpsAgent: base.httpsAgent,
        proxy: false,
        timeout: PROBE_TIMEOUT_MS,
        maxRedirects: 0,
        maxContentLength: MAX_RESPONSE_BYTES,
        validateStatus: (status) => status >= 200 && status < 300,
      });
      if (!isRecord(response.data))
        throw new BadRequestError("上游模型响应必须是 JSON 对象", undefined, {
          messageKey: "relayChannelProbe.upstreamModelResponseMustBeJson",
        });
      return { response: response.data, cacheBusterId: injectedCacheBusterId, measurementInputInjected };
    } finally {
      base.httpAgent.destroy();
      base.httpsAgent.destroy();
    }
  }

  private extractUsage(response: Record<string, unknown>) {
    const usage = isRecord(response.usage)
      ? response.usage
      : isRecord(response.usageMetadata)
        ? response.usageMetadata
        : {};
    const metrics = extractTokenUsageMetrics(usage);
    const hasExplicitInputTokens =
      hasTokenValue(usage.prompt_tokens) || hasTokenValue(usage.input_tokens) || hasTokenValue(usage.promptTokenCount);
    const normalized = normalizeTokenBreakdown(
      metrics.inputTokens,
      metrics.outputTokens,
      metrics.totalTokens,
      hasExplicitInputTokens ? 0 : 0,
    );
    return {
      requestTokens: normalized.requestTokens,
      responseTokens: normalized.responseTokens,
      totalTokens: normalized.totalTokens,
      cacheCreationTokens: metrics.cacheCreationTokens,
      cacheReadTokens: metrics.cacheReadTokens,
      upstreamUsage: usage,
    };
  }

  /**
   * A one-sample run should expose precisely the object the provider returned.
   * Multi-sample runs retain every successful raw usage object with only the
   * sample index added outside that object, so diagnostics never alter usage.
   */
  private toAggregateUpstreamUsage(
    samples: readonly RelayChannelProbeSampleDto[],
  ): Record<string, unknown> | undefined {
    const measured = samples.filter(
      (sample): sample is RelayChannelProbeSampleDto & { upstreamUsage: Record<string, unknown> } =>
        sample.upstreamUsage != null,
    );
    if (measured.length === 0) return undefined;
    if (measured.length === 1) return measured[0].upstreamUsage;
    return {
      samples: measured.map((sample) => ({ index: sample.index, usage: sample.upstreamUsage })),
    };
  }

  private async calculateBaseCost(
    profile: ProbeProfileRecord,
    usage: {
      requestTokens: number;
      responseTokens: number;
      totalTokens: number;
      cacheCreationTokens: number;
      cacheReadTokens: number;
    },
    rate: ModelPricingItemDto,
  ): Promise<{ baseCost: number; breakdown: RelayChannelProbeCostBreakdownDto }> {
    const relayConfig = await RelayConfigService.getInstance().getRelayConfig();
    const timeMultiplier = computeMultiplierForTime(
      (profile.relayChannel.timePeriodMultipliers as any[]) || [],
      new Date(),
    );
    const globalMultiplier = Number(relayConfig.globalMultiplier);
    const contextInputTokens =
      profile.relayChannel.inputTokensIncludeCacheRead === true
        ? usage.requestTokens
        : usage.requestTokens + usage.cacheCreationTokens + usage.cacheReadTokens;
    const contextMatch = resolveContextLengthMultiplier(
      profile.relayChannel.contextLengthMultipliers as unknown as ContextLengthMultiplierRule[] | undefined,
      contextInputTokens,
    );
    const multiplier = globalMultiplier * timeMultiplier * contextMatch.multiplier;
    const cacheCreationMultiplier = Number(rate.cacheCreationMultiplier ?? DEFAULT_CACHE_CREATION_MULTIPLIER);
    const cacheReadMultiplier = Number(rate.cacheReadMultiplier ?? DEFAULT_CACHE_READ_MULTIPLIER);
    if (rate.pricingType === "per-request") {
      const fixedPrice = Number(rate.fixedPrice || 0);
      const rawCost = fixedPrice * multiplier;
      return {
        baseCost: Number.isFinite(rawCost) ? Math.max(0, Math.ceil(rawCost * 10_000) / 10_000) : 0,
        breakdown: {
          pricingType: "per-request",
          fixedPrice,
          inputRate: 0,
          outputRate: 0,
          billableInputTokens: 0,
          cacheCreationMultiplier,
          cacheReadMultiplier,
          globalMultiplier,
          timeMultiplier,
          contextMultiplier: contextMatch.multiplier,
          contextTokens: contextMatch.contextTokens,
          contextRuleName: contextMatch.ruleName,
          rawCost: Number.isFinite(rawCost) ? rawCost : 0,
        },
      };
    }

    const inputRate = Number(rate.inputPrice || 0) / TOKEN_PRICE_DIVISOR;
    const outputRate = Number(rate.outputPrice || 0) / TOKEN_PRICE_DIVISOR;
    const billableInputTokens = resolveProbeBillableInputTokens(
      usage.requestTokens,
      usage.cacheReadTokens,
      usage.cacheCreationTokens,
      profile.relayChannel.inputTokensIncludeCacheRead === true,
    );
    const rawCost =
      (billableInputTokens * inputRate +
        usage.cacheCreationTokens * inputRate * cacheCreationMultiplier +
        usage.cacheReadTokens * inputRate * cacheReadMultiplier +
        usage.responseTokens * outputRate) *
      multiplier;
    return {
      baseCost: Number.isFinite(rawCost) ? Math.max(0, Math.ceil(rawCost * 10_000) / 10_000) : 0,
      breakdown: {
        pricingType: "token-based",
        inputRate,
        outputRate,
        billableInputTokens,
        cacheCreationMultiplier,
        cacheReadMultiplier,
        globalMultiplier,
        timeMultiplier,
        contextMultiplier: contextMatch.multiplier,
        contextTokens: contextMatch.contextTokens,
        contextRuleName: contextMatch.ruleName,
        rawCost: Number.isFinite(rawCost) ? rawCost : 0,
      },
    };
  }

  private async resolveProbeModelPricing(profile: ProbeProfileRecord, memberChannelId?: string | null) {
    const relayConfig = await RelayConfigService.getInstance().getRelayConfig();
    const executionChannel = this.resolveProbeExecutionChannel(profile, memberChannelId ?? null);
    return resolveProbeModelPricing(
      profile.probeModel,
      executionChannel.modelMapping as Record<string, string> | null | undefined,
      relayConfig.modelRates,
    );
  }

  private async createPricingSnapshot(
    profile: ProbeProfileRecord,
    rate: ModelPricingItemDto,
    memberChannelId?: string | null,
  ): Promise<Record<string, unknown>> {
    const relayConfig = await RelayConfigService.getInstance().getRelayConfig();
    const executionChannel = this.resolveProbeExecutionChannel(profile, memberChannelId ?? null);
    return buildProbePricingSnapshot(
      profile,
      profile.relayChannel,
      executionChannel.modelMapping,
      rate,
      relayConfig.globalMultiplier,
    );
  }

  private fingerprintPricingSnapshot(snapshot: Record<string, unknown>): string {
    return fingerprintProbePricing(snapshot);
  }

  private getEncryptionKey(): Buffer {
    const secret = env.relay.channelProbe.masterKey;
    if (secret.length < 64)
      throw new BadRequestError("渠道探针主密钥未配置", undefined, {
        messageKey: "relayChannelProbe.masterKeyNotConfigured",
      });
    return createHash("sha256").update(secret).digest();
  }
  private encryptCredentials(credentials: Record<string, unknown>) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.getEncryptionKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), "utf8"), cipher.final()]).toString(
      "base64",
    );
    return { ciphertext, iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64") };
  }
  private decryptCredentials(
    profile: Pick<ProbeProfileRecord, "encryptedCredentials" | "credentialIv" | "credentialAuthTag">,
  ): Record<string, unknown> {
    if (!profile.encryptedCredentials || !profile.credentialIv || !profile.credentialAuthTag)
      throw new BadRequestError("渠道探针凭据未配置", undefined, {
        messageKey: "relayChannelProbe.credentialsNotConfigured",
      });
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.getEncryptionKey(),
      Buffer.from(profile.credentialIv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(profile.credentialAuthTag, "base64"));
    const parsed: unknown = JSON.parse(
      Buffer.concat([decipher.update(Buffer.from(profile.encryptedCredentials, "base64")), decipher.final()]).toString(
        "utf8",
      ),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new BadRequestError("渠道探针凭据格式无效", undefined, {
        messageKey: "relayChannelProbe.credentialsInvalidFormat",
      });
    return parsed as Record<string, unknown>;
  }

  private resolveProbeExecutionChannel(profile: ProbeProfileRecord, memberChannelId: string | null) {
    if (profile.relayChannel.channelType !== "pooled") return profile.relayChannel;
    if (!memberChannelId)
      throw new BadRequestError("逻辑混池探针缺少物理成员目标", undefined, {
        messageKey: "relayChannelProbe.pooledMissingMemberTarget",
      });
    const pooled = profile.relayChannel as RelayChannelWithProbeMembers;
    const strictMembers = pooled.pooledChildren ?? [];
    const members = strictMembers.length
      ? strictMembers
      : (pooled.poolMembers ?? [])
          .filter((edge) => edge.enabled && edge.memberChannel && this.isEnabledProbeMember(edge.memberChannel))
          .map((edge) => edge.memberChannel!);
    const member = members.find(
      (candidate) => candidate.id === memberChannelId && this.isEnabledProbeMember(candidate),
    );
    if (!member)
      throw new BadRequestError("逻辑混池物理成员已不可用", undefined, {
        messageKey: "relayChannelProbe.pooledMemberNoLongerAvailable",
      });
    return member;
  }

  private async resolveProbeVariables(
    profile: ProbeProfileRecord,
    memberId: string,
    accountId?: string,
    staticCredential?: ProbeStaticCredential,
  ): Promise<Record<string, string>> {
    const credentials = profile.encryptedCredentials ? this.decryptCredentials(profile) : {};
    const candidate = profile.relayChannel.channelType === "pooled" ? credentials[memberId] : credentials;
    if ((!candidate || typeof candidate !== "object" || Array.isArray(candidate)) && !accountId)
      throw new BadRequestError("Probe credentials not configured", undefined, {
        messageKey: "relayChannelProbe.credentialsNotConfigured",
      });
    const entries =
      candidate && typeof candidate === "object" && !Array.isArray(candidate) ? Object.entries(candidate) : [];
    if (entries.some(([, value]) => typeof value !== "string"))
      throw new BadRequestError("Probe credentials invalid", undefined, {
        messageKey: "relayChannelProbe.credentialsInvalidFormat",
      });
    const variables = Object.fromEntries(entries) as Record<string, string>;
    if (accountId && !staticCredential) {
      await assertProbeRunExecution();
      variables.accountToken = await this.accountService.getToken(accountId);
    }
    return variables;
  }
  private toProfileDto(profile: any): RelayChannelProbeProfileDto {
    return {
      id: profile.id,
      relayChannelId: profile.relayChannelId,
      enabled: profile.enabled,
      probeFormat: profile.probeFormat,
      probeEndpoint: normalizeProbeEndpoint(profile.probeEndpoint, profile.probeFormat as ProbeFormat),
      probeModel: profile.probeModel,
      probePayload: profile.probePayload as Record<string, unknown>,
      preventCache: profile.preventCache,
      cacheMode: profile.cacheMode as RelayChannelProbeCacheMode,
      sampleCount: profile.sampleCount,
      strictCalibrationValidation: profile.strictCalibrationValidation,
      measurementInputTokens: profile.measurementInputTokens,
      balanceSettlementTolerance: Number(profile.balanceSettlementTolerance),
      balanceSettlementReads: profile.balanceSettlementReads,
      upstreamCurrency: profile.upstreamCurrency,
      localCurrency: profile.localCurrency,
      upstreamBalanceDivisor: Number(profile.upstreamBalanceDivisor),
      upstreamRateMultiplier: Number(profile.upstreamRateMultiplier),
      probeGroup: profile.probeGroup || undefined,
      distributionMultiplier: Number(profile.distributionMultiplier),
      workflow: profile.workflow as RelayChannelProbeWorkflowStepDto[],
      credentialNames: profile.encryptedCredentials ? Object.keys(this.decryptCredentials(profile)) : [],
      createTime: profile.createTime,
      updateTime: profile.updateTime,
    };
  }
  private toRunDto(run: RelayProbeRunPublicRecord): RelayChannelProbeRunDto {
    const n = (value: Prisma.Decimal | null) => (value == null ? undefined : Number(value));
    return {
      id: run.id,
      relayChannelId: run.relayChannelId,
      probeMemberChannelId: run.probeMemberChannelId || undefined,
      probeMemberChannelName: run.probeMemberChannelName || undefined,
      profileId: run.profileId || undefined,
      status: run.status as RelayChannelProbeRunDto["status"],
      queuedAt: run.queuedAt,
      startedAt: run.startedAt || undefined,
      finishedAt: run.finishedAt || undefined,
      distributionMultiplier: Number(run.distributionMultiplier),
      probeEndpoint: run.probeEndpoint as RelayChannelProbeEndpoint,
      cacheMode: run.cacheMode as RelayChannelProbeCacheMode,
      sampleCount: run.sampleCount,
      strictCalibrationValidation: run.strictCalibrationValidation,
      measurementInputTokens: run.measurementInputTokens,
      balanceSettlementTolerance: Number(run.balanceSettlementTolerance),
      balanceSettlementReads: run.balanceSettlementReads,
      sampleSucceededCount: run.sampleSucceededCount,
      sampleAcceptedCount: run.sampleAcceptedCount,
      sampleDiscardedCount: run.sampleDiscardedCount,
      warmupRequestCount: run.warmupRequestCount,
      warmupCacheCreationTokens: run.warmupCacheCreationTokens ?? undefined,
      warmupCacheReadTokens: run.warmupCacheReadTokens ?? undefined,
      warmupUsage: (run.warmupUsage as Record<string, unknown> | null) ?? undefined,
      samples: (run.samples as RelayChannelProbeSampleDto[] | null) ?? undefined,
      upstreamBalanceBefore: n(run.upstreamBalanceBefore),
      upstreamBalanceAfter: n(run.upstreamBalanceAfter),
      upstreamBalanceDelta: n(run.upstreamBalanceDelta),
      upstreamRateMultiplier: Number(run.upstreamRateMultiplier),
      localBalanceBefore: n(run.localBalanceBefore),
      localBalanceAfter: n(run.localBalanceAfter),
      localBalanceDelta: n(run.localBalanceDelta),
      baseLocalCost: n(run.baseLocalCost),
      requestTokens: run.requestTokens ?? undefined,
      responseTokens: run.responseTokens ?? undefined,
      totalTokens: run.totalTokens ?? undefined,
      cacheCreationTokens: run.cacheCreationTokens ?? undefined,
      cacheReadTokens: run.cacheReadTokens ?? undefined,
      cacheBustingEnabled: run.cacheBustingEnabled,
      forceWithoutCacheBuster: run.forceWithoutCacheBuster,
      calibrationStatus: run.calibrationStatus as RelayChannelProbeRunDto["calibrationStatus"],
      pricingFingerprint: run.pricingFingerprint || undefined,
      pricingSnapshot: (run.pricingSnapshot as Record<string, unknown> | null) ?? undefined,
      balanceSnapshots: (run.balanceSnapshots as RelayChannelProbeRunDto["balanceSnapshots"] | null) ?? undefined,
      cacheBusterId: run.cacheBusterId ?? undefined,
      upstreamUsage: (run.upstreamUsage as Record<string, unknown> | null) ?? undefined,
      costBreakdown: (run.costBreakdown as RelayChannelProbeCostBreakdownDto | null) ?? undefined,
      suggestedMultiplier: n(run.suggestedMultiplier),
      sourceChannelMultiplier: n(run.sourceChannelMultiplier),
      appliedMultiplier: n(run.appliedMultiplier),
      appliedAt: run.appliedAt || undefined,
      errorMessage: run.errorMessage || undefined,
      requestedByUserId: run.requestedByUserId,
      createTime: run.createTime,
      updateTime: run.updateTime,
    };
  }
  private safeError(error: unknown): string {
    if (axios.isAxiosError(error)) {
      if (error.response)
        return formatProbeUpstreamError(error.response.status, error.config?.url, error.response.data);
      return normalizeProbeNetworkError(redactProbeErrorText(error.message) || "上游请求失败");
    }
    const message = error instanceof Error ? error.message : "探针执行失败";
    return normalizeProbeNetworkError(redactProbeErrorText(message) || "探针执行失败");
  }

  private async runProbePhase<T>(phase: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw new Error(`${phase}失败：${this.safeError(error)}`);
    }
  }

  private normalizeProbeGroup(value: string | undefined): string | null {
    const group = value?.trim();
    return group || null;
  }

  private toAllowedProbeFormats(value: string): ConfiguredProbeFormat[] {
    return resolveAllowedProbeFormats(value);
  }

  private assertProbeChannelCompatibility(
    channel: Awaited<ReturnType<RelayChannelService["getChannel"]>>,
    format: string,
    model: string,
  ): void {
    if (!supportsRelayRequestFormat(channel.allowedFormats, format as RelayRequestFormat))
      throw new BadRequestError(`渠道不支持 ${format} 格式探针请求`, undefined, {
        messageKey: "relayChannelProbe.formatProbeUnsupported",
      });

    if (channel.allowedModels.length && !channel.allowedModels.includes(model))
      throw new BadRequestError(`渠道不支持探针模型 ${model}，请从渠道已配置模型中选择`, undefined, {
        messageKey: "relayChannelProbe.modelNotSupportedByChannel",
      });

    const upstreamConfigured = format.startsWith("openai-")
      ? Boolean(channel.openaiUpstreamUrl && channel.hasOpenaiUpstreamApiKey)
      : format === "anthropic"
        ? Boolean(channel.anthropicUpstreamUrl && channel.hasAnthropicUpstreamApiKey)
        : Boolean(channel.geminiUpstreamUrl && channel.hasGeminiUpstreamApiKey);
    if (!upstreamConfigured)
      throw new BadRequestError(`渠道缺少 ${format} 格式的上游地址或凭据`, undefined, {
        messageKey: "relayChannelProbe.upstreamMissingForFormat",
      });
  }

  private async cleanupExpiredRuns(): Promise<void> {
    if (Date.now() - this.lastCleanupAt < 60 * 60 * 1000) return;
    this.lastCleanupAt = Date.now();
    await this.repository.deleteRunsBefore(new Date(Date.now() - RUN_RETENTION_MS));
  }
}
