import type { RelayChannelType, RelayChannelVisibilityMode } from "@/api/dto/relay/relay-channel.dto";
import type { RelayConfiguredRequestFormat, RelayProbeFormat } from "@quyan/shared";

export type RelayChannelProbeFormat = RelayProbeFormat;
export type RelayChannelProbeEndpoint =
  | "openai-chat-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "gemini-generate-content";
export type RelayChannelProbeCacheMode = "cache-bust" | "allow-cache" | "warm-and-read";
export type RelayChannelProbeRunStatus = "queued" | "running" | "succeeded" | "failed" | "timed_out" | "cancelled";
export type RelayChannelProbeCalibrationStatus =
  | "pending"
  | "verified"
  | "insufficient-samples"
  | "low-signal"
  | "unstable"
  | "pricing-mismatch";

export interface RelayChannelProbeWorkflowStepDto {
  name: string;
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  extract?: Record<string, string>;
  balancePath?: string;
}

export interface RelayChannelProbeProfileDto {
  id: string;
  relayChannelId: string;
  enabled: boolean;
  probeFormat: RelayChannelProbeFormat;
  probeEndpoint: RelayChannelProbeEndpoint;
  probeModel: string;
  probePayload: Record<string, unknown>;
  /** Inject a unique marker into each probe request to prevent upstream cache collisions. */
  preventCache: boolean;
  cacheMode: RelayChannelProbeCacheMode;
  sampleCount: number;
  /** Enables the conservative three-sample, MAD outlier, and stability checks. */
  strictCalibrationValidation: boolean;
  measurementInputTokens: number;
  balanceSettlementTolerance: number;
  balanceSettlementReads: number;
  upstreamCurrency: string;
  localCurrency: string;
  upstreamBalanceDivisor: number;
  upstreamRateMultiplier: number;
  /** Channels in the same non-empty probe group are calibrated serially. */
  probeGroup?: string;
  distributionMultiplier: number;
  workflow: RelayChannelProbeWorkflowStepDto[];
  credentialNames: string[];
  createTime: Date;
  updateTime: Date;
}

export interface UpsertRelayChannelProbeProfileRequest {
  enabled: boolean;
  probeFormat: RelayChannelProbeFormat;
  probeEndpoint?: RelayChannelProbeEndpoint;
  probeModel: string;
  probePayload: Record<string, unknown>;
  preventCache?: boolean;
  cacheMode?: RelayChannelProbeCacheMode;
  sampleCount?: number;
  /** Opt in to conservative multi-sample validation. The default keeps all comparable samples. */
  strictCalibrationValidation?: boolean;
  /** Approximate minimum input token count used to make balance deltas measurable. */
  measurementInputTokens?: number;
  /** Normalized balance delta required to consider an upstream charge observable. */
  balanceSettlementTolerance?: number;
  /** Consecutive equal balance reads required after a charge. */
  balanceSettlementReads?: number;
  upstreamCurrency?: string;
  localCurrency?: string;
  /** Divides the numeric balance extracted from the upstream response before calculating deltas. */
  upstreamBalanceDivisor?: number;
  /** Converts a normalized upstream balance unit to the local cost basis before distribution markup. */
  upstreamRateMultiplier?: number;
  /** Channels in the same non-empty probe group are calibrated serially. Empty clears the group. */
  probeGroup?: string;
  distributionMultiplier?: number;
  workflow: RelayChannelProbeWorkflowStepDto[];
  credentials?: Record<string, string>;
  /** Logical pooled channels provide credentials per hidden physical member. */
  memberCredentials?: Record<string, Record<string, string>>;
}

export interface CreateRelayChannelProbeRunRequest {
  /** Physical member to probe when the channel is a logical pool. */
  memberChannelId?: string;
  distributionMultiplier?: number;
  /** Continue only when cache-buster injection cannot be applied to the configured payload. */
  forceWithoutCacheBuster?: boolean;
}

export type RelayChannelProbeRunHistoryScope = "all" | "failed";

export interface ClearRelayChannelProbeRunHistoryResponse {
  deleted: number;
}

export interface RelayChannelProbeTargetDto {
  channelId: string;
  /** Required for an individual member of a logical pooled channel. */
  memberChannelId?: string;
}

/** Explicit channels whose latest probe state should be refreshed without reloading the full overview. */
export interface RelayChannelProbeLatestRunRequest {
  targets: RelayChannelProbeTargetDto[];
}

/** Latest state for one requested channel/member target. A missing run means no history remains for it. */
export interface RelayChannelProbeLatestRunDto extends RelayChannelProbeTargetDto {
  latestRun?: RelayChannelProbeRunDto;
}

/** Optional physical member filter for an operation scoped to one logical pool. */
export interface RelayChannelProbeMemberTargetDto {
  memberChannelId?: string;
}

/** Queues one probe per explicit channel/member target. Individual targets may be rejected without cancelling the batch. */
export interface CreateRelayChannelProbeRunsRequest {
  /** Legacy target list. A pooled channel expands to its active members. */
  channelIds?: string[];
  targets?: RelayChannelProbeTargetDto[];
  distributionMultiplier?: number;
  forceWithoutCacheBuster?: boolean;
}

export interface RelayChannelProbeCostBreakdownDto {
  pricingType: "token-based" | "per-request";
  fixedPrice?: number;
  inputRate: number;
  outputRate: number;
  billableInputTokens: number;
  cacheCreationMultiplier: number;
  cacheReadMultiplier: number;
  globalMultiplier: number;
  timeMultiplier: number;
  contextMultiplier: number;
  contextTokens: number;
  contextRuleName?: string;
  rawCost: number;
}

export interface CreateRelayChannelProbeRunsResponse {
  queued: RelayChannelProbeRunDto[];
  rejected: Array<{ channelId: string; memberChannelId?: string; reason: string }>;
}

/** Copies a saved probe profile, including its encrypted workflow credentials, to standalone channels. */
export interface CopyRelayChannelProbeProfileRequest {
  sourceChannelId: string;
  targetChannelIds: string[];
  /** Existing target profiles are preserved unless an operator explicitly enables replacement. */
  overwriteExisting?: boolean;
}

export interface CopyRelayChannelProbeProfileResponse {
  copied: RelayChannelProbeProfileDto[];
  rejected: Array<{ channelId: string; reason: string }>;
}

export interface RelayChannelProbeRunDto {
  id: string;
  relayChannelId: string;
  /** Physical account used by this run when relayChannelId is a logical pool. */
  probeMemberChannelId?: string;
  probeMemberChannelName?: string;
  profileId?: string;
  status: RelayChannelProbeRunStatus;
  queuedAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  distributionMultiplier: number;
  probeEndpoint: RelayChannelProbeEndpoint;
  cacheMode: RelayChannelProbeCacheMode;
  sampleCount: number;
  strictCalibrationValidation: boolean;
  measurementInputTokens: number;
  balanceSettlementTolerance: number;
  balanceSettlementReads: number;
  sampleSucceededCount: number;
  sampleAcceptedCount: number;
  sampleDiscardedCount: number;
  warmupRequestCount: number;
  warmupCacheCreationTokens?: number;
  warmupCacheReadTokens?: number;
  warmupUsage?: Record<string, unknown>;
  samples?: RelayChannelProbeSampleDto[];
  upstreamBalanceBefore?: number;
  upstreamBalanceAfter?: number;
  upstreamBalanceDelta?: number;
  upstreamRateMultiplier: number;
  localBalanceBefore?: number;
  localBalanceAfter?: number;
  localBalanceDelta?: number;
  baseLocalCost?: number;
  requestTokens?: number;
  responseTokens?: number;
  totalTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  cacheBustingEnabled: boolean;
  forceWithoutCacheBuster: boolean;
  calibrationStatus: RelayChannelProbeCalibrationStatus;
  pricingFingerprint?: string;
  pricingSnapshot?: Record<string, unknown>;
  balanceSnapshots?: Array<{ phase: "before" | "after"; balance: number; observedAt: string }>;
  cacheBusterId?: string;
  upstreamUsage?: Record<string, unknown>;
  costBreakdown?: RelayChannelProbeCostBreakdownDto;
  suggestedMultiplier?: number;
  sourceChannelMultiplier?: number;
  appliedMultiplier?: number;
  appliedAt?: Date;
  errorMessage?: string;
  requestedByUserId: string;
  createTime: Date;
  updateTime: Date;
}

export interface RelayChannelProbeSampleDto {
  index: number;
  status: "succeeded" | "failed" | "discarded" | "low_signal" | "balance_unstable" | "settlement_timeout";
  accepted: boolean;
  cacheBusterId?: string;
  upstreamBalanceBefore?: number;
  upstreamBalanceAfter?: number;
  upstreamBalanceDelta?: number;
  baseLocalCost?: number;
  requestTokens?: number;
  responseTokens?: number;
  totalTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  /** The unmodified usage object returned by the upstream measurement request. */
  upstreamUsage?: Record<string, unknown>;
  suggestedMultiplier?: number;
  cacheHitVerified?: boolean;
  measurementInputInjected?: boolean;
  balanceSnapshots?: Array<{ phase: "before" | "after"; balance: number; observedAt: string }>;
  errorMessage?: string;
}

export interface RelayChannelProbeRunPageDto {
  items: RelayChannelProbeRunDto[];
  total: number;
  page: number;
  pageSize: number;
}

/** A routing entry that represents this standalone channel in customer-facing price notices. */
export interface RelayChannelProbeCustomerFacingTargetDto {
  channelId: string;
  channelName: string;
}

export interface RelayChannelProbeOverviewItemDto {
  channelId: string;
  channelName: string;
  channelType: RelayChannelType;
  enabled: boolean;
  /** Visibility of the standalone upstream channel itself. */
  visibilityMode: RelayChannelVisibilityMode;
  /**
   * Pooled entries that resolve to this standalone channel. When present,
   * customer notices must use these names instead of the upstream account name.
   */
  customerFacingTargets: RelayChannelProbeCustomerFacingTargetDto[];
  multiplier: number;
  /** Formats that can be used for the minimal AI request on this channel. */
  allowedProbeFormats: RelayConfiguredRequestFormat[];
  /** Explicit model allow-list for the channel. Empty means no channel-level model allow-list. */
  allowedProbeModels: string[];
  profile?: RelayChannelProbeProfileDto;
  latestRun?: RelayChannelProbeRunDto;
  targetConfig?: RelayChannelProbeTargetConfigDto;
  /** Physical accounts that can be independently probed from this logical pool. */
  members?: RelayChannelProbeMemberDto[];
}

export interface RelayChannelProbeMemberDto {
  channelId: string;
  channelName: string;
  enabled: boolean;
  hasCredentials: boolean;
  allowedProbeFormats: RelayConfiguredRequestFormat[];
  allowedProbeModels: string[];
  compatible: boolean;
  incompatibilityReason?: string;
  targetConfig?: RelayChannelProbeTargetConfigDto;
  latestRun?: RelayChannelProbeRunDto;
}

/** List projection: request templates, credentials and member details are loaded on demand. */
export interface RelayProbeOverviewSummaryDto
  extends Omit<RelayChannelProbeOverviewItemDto, "profile" | "members" | "targetConfig"> {
  profile?: Omit<RelayChannelProbeProfileDto, "workflow" | "probePayload" | "credentialNames">;
  targetConfig?: Omit<RelayChannelProbeTargetConfigDto, "probePayload">;
  memberCount: number;
  hasCredentials: boolean;
}
export interface RelayProbeOverviewPageDto {
  items: RelayProbeOverviewSummaryDto[];
  total: number;
  page: number;
  pageSize: number;
}
export interface RelayProbeMemberPageDto {
  items: RelayChannelProbeMemberDto[];
  total: number;
  page: number;
  pageSize: number;
}
export interface RelayProbeOverviewQueryDto {
  page?: number;
  pageSize?: number;
  search?: string;
  channelId?: string;
  profile?: "all" | "configured" | "unconfigured";
  enabled?: "all" | "enabled" | "disabled";
  runStatus?: "all" | "none" | RelayChannelProbeRunStatus;
  suggestion?: "all" | "applicable" | "not_applicable";
  group?: string;
}

export interface ApplyRelayChannelProbeRunsRequest {
  runIds: string[];
  /** Optional operator-confirmed values, used for rounding or a deliberate calibration adjustment. */
  overrides?: Array<{ runId: string; multiplier: number }>;
  /** Explicitly bypass the second stable probe requirement for large multiplier changes. */
  forceLargeChange?: boolean;
}

export interface ApplyRelayChannelProbeRunsResponse {
  applied: number;
  rejected: Array<{ runId: string; reason: string }>;
}

/** Login response and credentials are never exposed to clients. */
export interface RelayChannelProbeLoginDto {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
}
export type RelayProbeAccountExpiryMode = "seconds" | "iso" | "unixSeconds" | "unixMillis";
export interface RelayProbeAccountSessionFieldDto {
  name: string;
  source: "json" | "header" | "cookie";
  selector: string;
  required: boolean;
}
export type RelayProbeAccountCredentialSource = "login" | "static";

export interface SaveRelayProbeLoginAccountRequest {
  credentialSource?: "login";
  name: string;
  loginWorkflow: RelayChannelProbeLoginDto;
  tokenPath: string;
  expiresPath?: string;
  expiresMode?: RelayProbeAccountExpiryMode;
  fallbackTtlSeconds: number;
  minLoginIntervalSeconds: number;
  credentials?: Record<string, string>;
  /** Safe editor revision. Rejects writes after the encrypted configuration changes. */
  expectedRevision?: string;
  /** Paths in loginWorkflow whose saved values should be retained without disclosing them. */
  retainedFields?: string[][];
  /** Replaces only the named credentials; omitted credentials remain unchanged. */
  credentialUpdates?: Record<string, string>;
  sessionFields?: RelayProbeAccountSessionFieldDto[];
  /** Named session field used as the legacy accountToken alias. */
  tokenField?: string | null;
  refreshWorkflow?: RelayChannelProbeLoginDto | null;
  retainedRefreshFields?: string[][];
  refreshTtlSeconds?: number;
  /** Additional explicit HTTPS origins permitted to receive panel session values. */
  sessionAllowedOrigins?: string[];
}
export interface SaveRelayProbeStaticAccountRequest {
  credentialSource: "static";
  name: string;
  /** Write-only. Omit when updating a static account to keep its existing key. */
  staticAccessToken?: string;
  sessionAllowedOrigins: string[];
  expectedRevision?: string;
}
export type SaveRelayChannelProbeAccountRequest =
  | SaveRelayProbeLoginAccountRequest
  | SaveRelayProbeStaticAccountRequest;

export interface RelayChannelProbeAccountEditorDto {
  account: RelayChannelProbeAccountDto;
  revision: string;
  loginWorkflow?: RelayChannelProbeLoginDto;
  retainedFields: string[][];
  credentialNames: string[];
  requiredCredentialNames: string[];
  sessionFields?: RelayProbeAccountSessionFieldDto[];
  tokenField?: string;
  refreshWorkflow?: RelayChannelProbeLoginDto;
  retainedRefreshFields?: string[][];
  refreshTtlSeconds?: number;
  sessionAllowedOrigins?: string[];
}
export interface RelayChannelProbeAccountPageDto {
  items: RelayChannelProbeAccountDto[];
  total: number;
  page: number;
  pageSize: number;
}
export interface RelayChannelProbeAccountDto {
  id: string;
  name: string;
  credentialSource?: RelayProbeAccountCredentialSource;
  tokenPath?: string;
  expiresPath?: string;
  expiresMode?: RelayProbeAccountExpiryMode;
  fallbackTtlSeconds?: number;
  minLoginIntervalSeconds?: number;
  lastLoginAttemptAt?: Date;
  nextLoginAt?: Date;
  cached: boolean;
  hasCredentials: boolean;
}
export interface RelayChannelProbeTargetConfigDto {
  channelId: string;
  memberChannelId?: string;
  probeFormat?: RelayChannelProbeFormat;
  probeModel?: string;
  probePayload?: Record<string, unknown>;
  probeGroup?: string;
  accountId?: string;
  updateTime?: Date;
}
export interface SaveRelayProbeConfigurationRequest {
  profile: UpsertRelayChannelProbeProfileRequest;
  memberChannelId?: string;
  target?: Pick<RelayChannelProbeTargetConfigDto, "probeFormat" | "probeModel" | "probePayload" | "probeGroup">;
  /** Omit to retain the existing binding; null unbinds it. */
  accountId?: string | null;
  expectedProfileUpdatedAt: string | null;
  expectedTargetUpdatedAt: string | null;
}
export interface SaveRelayProbeConfigurationResponse {
  profile: RelayChannelProbeProfileDto;
  targetConfig?: RelayChannelProbeTargetConfigDto;
}
export interface ConfigureRelayChannelProbeTargetsRequest {
  sourceChannelId?: string;
  overwriteExisting?: boolean;
  targets: RelayChannelProbeTargetConfigDto[];
}
export interface ConfigureRelayChannelProbeTargetsResponse {
  configured: RelayChannelProbeTargetConfigDto[];
  rejected: Array<{ channelId: string; memberChannelId?: string; reason: string }>;
}
export interface BindRelayChannelProbeAccountsRequest {
  targets: Array<{ channelId: string; memberChannelId?: string; accountId: string | null }>;
}
