import { PlatformConfigurationIamService } from "./platform-configuration-iam.service";
import { getIamPrincipal } from "@/iam/request/principal-context";
import { PermissionService } from "@/services/users/permission.service";
import {
  Permission,
  DEFAULT_USER_GROUP_USERNAME,
  isSensitiveServerConfigValue,
  SERVER_CONFIG_SECRET_PLACEHOLDER,
  writableServerConfigs,
  normalizeRelayRequestHeaderPolicy,
  RELAY_DEFAULT_REQUEST_HEADER_POLICY,
  type RelayRequestHeaderPolicy,
} from "@quyan/shared";
import { iamAccountDenied } from "@/store/users/iam-account-principal";
import type { TypedRequest } from "@/types/express";
import { getLogger, LogCategory } from "@/util/logger";
import { BadRequestError } from "@/util/errors";
import { AIResourceConfigService } from "@/services/infrastructure/ai-resource-config.service";
import { AI_RESOURCE_CONFIG_KEY } from "@/config/ai-resource-policy";
import { alipaySettingsSchema } from "@/services/billing/alipay-policy";
import BusinessLogService from "./businesslog.service";
import { OperationType, OperationCategory } from "@/constant/operation-type";
import { CONFIG_KEYS } from "@/constant/config-keys";
import { AUTO_PROXY_POOL_CONFIG_POLICY } from "@/constant/auto-proxy-pool-policy";
import {
  RELAY_CONFIGURATION_KEYS,
  RELAY_PROXY_CONFIGURATION_KEYS,
  AUTO_PROXY_POOL_CONFIGURATION_KEYS,
  IP_BAN_CONFIGURATION_KEYS,
  CAPTCHA_CONFIGURATION_KEYS,
  SOCIAL_AUTH_CONFIGURATION_KEYS,
} from "@/constant/config-keysets";
import { ALL_NOTIFICATION_EVENTS, NotificationEvent, THRESHOLD_EVENTS } from "@/constant/notification-event";
import { env } from "@/config/env";
import { ServerConfigRepository } from "@/store/system/server-config.repository";
import type { ServerConfigStore } from "@/store/system/server-config.store";
import type { Request } from "express";
import type { SetRelayConfigDto } from "@/api/dto/system/config.dto";
import { extractClientIp } from "@/util/ip-extractor";

const DEFAULT_RECHARGE_RATIO = 100;
const DEFAULT_GIFT_CODE_ENABLED = true;
const DEFAULT_DIRECT_TRANSFER_ENABLED = true;
const DEFAULT_TRANSFER_FEE_PERCENT = 0;
const DEFAULT_GIFT_CODE_CANCEL_FEE_REFUND_PERCENT = 0;
const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 30;
const DEFAULT_HEARTBEAT_TIMEOUT_SECONDS = 90;
const DEFAULT_REMOTE_TERMINAL_UNBIND_MAX_COUNT = 3;
const DEFAULT_REMOTE_TERMINAL_UNBIND_WINDOW_HOURS = 24;
const DEFAULT_REMOTE_TERMINAL_REBIND_COOLDOWN_MINUTES = 60;
const DEFAULT_NOTIFICATION_THRESHOLDS: Record<string, number> = {
  [NotificationEvent.BALANCE_LOW]: 10,
  [NotificationEvent.MONTHLY_PASS_QUOTA_LOW]: 20,
  [NotificationEvent.MONTHLY_PASS_DAILY_LIMIT]: 80,
  [NotificationEvent.RELAY_TOKEN_QUOTA_LOW]: 80,
};
const DEFAULT_SUBSCRIBED_NOTIFICATION_EVENTS = [...ALL_NOTIFICATION_EVENTS];
const DEFAULT_RELAY_CUSTOM_KEY_ENABLED = true;
const DEFAULT_RELAY_CUSTOM_KEY_MAX_TOKENS_PER_USER = 3;
const DEFAULT_RELAY_CUSTOM_KEY_CREATE_LIMIT_WINDOW_MINUTES = 10;
const DEFAULT_RELAY_CUSTOM_KEY_CREATE_LIMIT_MAX_COUNT = 5;
const DEFAULT_SOCIAL_AUTH_QR_LOGIN_ENABLED = true;

export interface RegistrationConfig {
  enabled: boolean;
  maxAccountsPerEmail: number;
  defaultGroupUsername: string;
  verificationCodeExpiry: number;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  senderName: string;
  senderEmail: string;
}

export interface IpBanConfig {
  enabled: boolean;
  level1Threshold: number;
  level1Duration: number;
  level2Threshold: number;
  level2Duration: number;
  level3Threshold: number;
  level3Duration: number;
}

export interface ErrorDecayConfig {
  enabled: boolean;
  decayRate: number;
  minThreshold: number;
  interval: number;
}

export interface ErrorWeights {
  statusCodeWeights: Record<string, number>;
  customCodeWeights: Record<string, number>;
}

export interface ModelConfig {
  allowedModels: string;
}

export interface RelayCustomKeyConfig {
  enabled: boolean;
  maxTokensPerUser: number;
  createLimitWindowMinutes: number;
  createLimitMaxCount: number;
}

export type RelayConfig = SetRelayConfigDto;

export interface RelayProxyConfig {
  enabled: boolean;
  url: string;
}

export interface BillingConfig {
  rechargeRatio: number;
  giftCodeEnabled: boolean;
  directTransferEnabled: boolean;
  giftCodeFeePercent: number;
  directTransferFeePercent: number;
  giftCodeCancelFeeRefundPercent: number;
}

export interface SiteConfig {
  backendPublicUrl: string;
}

export interface HeartbeatConfig {
  intervalSeconds: number;
  timeoutSeconds: number;
}

export interface RemoteTerminalUnbindConfig {
  maxCount: number;
  windowHours: number;
  rebindCooldownMinutes: number;
}

export interface AutoProxyPoolConfig {
  cacheHitRateMinSamples: number;
  cacheHitRateWindowHours: number;
}

export type CaptchaProvider = "none" | "recaptcha" | "turnstile";

export interface CaptchaConfig {
  enabled: boolean;
  provider: CaptchaProvider;
  fallbackProvider: CaptchaProvider;
  minScore: number;
  trustWindowMinutes: number;
}

export interface NotificationConfig {
  defaultSubscribedEvents: string[];
  defaultThresholds: Record<string, number>;
  ticketAssignmentRules: TicketAssignmentRule[];
}

export interface SocialAuthGithubConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  userUrl: string;
  emailUrl: string;
  scope: string;
  callbackPath: string;
}

export interface SocialAuthWechatConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  userUrl: string;
  scope: string;
  callbackPath: string;
}

export interface SocialAuthConfig {
  frontendBaseUrl: string;
  androidAppLinkOrigin: string;
  qrLoginEnabled: boolean;
  stateTtlSeconds: number;
  qrLoginTtlSeconds: number;
  qrLoginPollIntervalSeconds: number;
  github: SocialAuthGithubConfig;
  wechatOpen: SocialAuthWechatConfig;
  wechatWeb: SocialAuthWechatConfig;
}

export interface PublicSocialAuthConfig {
  githubEnabled: boolean;
  wechatOpenEnabled: boolean;
  wechatWebEnabled: boolean;
  qrLoginEnabled: boolean;
}

export interface TicketAssignmentRule {
  type?: string;
  priority?: string;
  assigneeUserIds: string[];
}

export interface TicketAssignmentConfig {
  rules: TicketAssignmentRule[];
}

function sanitizeInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value || "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function sanitizeBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value === "true";
}

export class ConfigService {
  private static instance: ConfigService;
  private errorWeightsCache: ErrorWeights | null = null;
  private errorWeightsCacheTime: number = 0;
  private readonly CACHE_TTL = 60000; // 1 minute

  private constructor(
    private readonly businessLogService: BusinessLogService = BusinessLogService.getInstance(),
    private readonly serverConfigRepository: ServerConfigStore = ServerConfigRepository.getInstance(),
    private readonly configurationIam = PlatformConfigurationIamService.getInstance(),
    private readonly configurationPermissions = PermissionService.getInstance(),
  ) {}

  static getInstance(): ConfigService {
    if (!ConfigService.instance) ConfigService.instance = new ConfigService();

    return ConfigService.instance;
  }

  private getClientIP(req?: Request): string {
    if (!req) return "unknown";
    return extractClientIp(req);
  }

  async get(key: string): Promise<string | null> {
    const config = await this.serverConfigRepository.findByKey(key);
    return config?.value ?? null;
  }

  async set(key: string, value: string, actorUserId?: string, request?: Request): Promise<void> {
    this.validateRequestHeaderPolicySetting(key, value);
    const resourceSettings =
      key === AI_RESOURCE_CONFIG_KEY ? AIResourceConfigService.getInstance().parse(value) : undefined;
    const row = await this.serverConfigRepository.upsert(key, value);
    if (resourceSettings) AIResourceConfigService.getInstance().apply(resourceSettings, row.updateTime.toISOString());

    if (actorUserId)
      await this.businessLogService.logOperation({
        operationType: OperationType.SYSTEM_CONFIG_UPDATE,
        operationCategory: OperationCategory.SYSTEM,
        actorUserId,
        targetResourceType: "SERVER_CONFIG",
        description: `配置项 '${key}' 已更新`,
        changes: { key, value: isSensitiveServerConfigValue(key, value) ? "***" : value },
        success: true,
        ipAddress: this.getClientIP(request),
        userAgent: request?.headers["user-agent"],
        requestId: request?.headers["x-request-id"] as string | undefined,
      });
  }

  async getMultiple(keys: readonly string[]): Promise<Record<string, string>> {
    const configs = await this.serverConfigRepository.findByKeys([...keys]);
    const result: Record<string, string> = {};
    for (const config of configs) result[config.key] = config.value;

    return result;
  }

  async setMultiple(configs: Record<string, string>, actorUserId?: string, request?: Request): Promise<void> {
    for (const [key, value] of Object.entries(configs)) this.validateRequestHeaderPolicySetting(key, value);
    if (configs[AI_RESOURCE_CONFIG_KEY] !== undefined)
      AIResourceConfigService.getInstance().parse(configs[AI_RESOURCE_CONFIG_KEY]);
    for (const [key, value] of Object.entries(configs)) await this.set(key, value, actorUserId, request);
  }

  private async assertConfigurationPermission(request: TypedRequest, userId?: string) {
    const principal = getIamPrincipal(request);
    if (
      !principal ||
      principal.subjectUserId !== principal.principalUserId ||
      (userId !== undefined && principal.subjectUserId !== userId) ||
      !(
        await this.configurationPermissions.checkUserPermissions(principal.subjectUserId, [Permission.SYSTEM_CONFIG], {
          assumedRoleSessionId: principal.roleSessionId,
        })
      ).hasPermission
    )
      throw iamAccountDenied();
  }

  async getManagedConfigs(request: TypedRequest) {
    if (env.security.iamAuthorizationMode === "enforce") return this.configurationIam.list(request);
    await this.assertConfigurationPermission(request);
    if (env.security.iamAuthorizationMode === "shadow") {
      try {
        await this.configurationIam.list(request, false);
      } catch {
        getLogger("PlatformConfigurationBridge", LogCategory.SECURITY).warn("Configuration shadow evaluation failed", {
          reason: "iam-evaluation-denied-or-unavailable",
        });
      }
    }
    return { configs: await this.getAllConfigs(), aiResourcesAllowed: true };
  }

  private maskManagedConfiguration<T>(value: T): T {
    if (Array.isArray(value)) return value.map((item) => this.maskManagedConfiguration(item)) as T;
    if (!value || typeof value !== "object" || value instanceof Date) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        typeof item === "string" && item && isSensitiveServerConfigValue(key, item)
          ? SERVER_CONFIG_SECRET_PLACEHOLDER
          : this.maskManagedConfiguration(item),
      ]),
    ) as T;
  }

  async getManagedConfiguration<T>(keys: readonly string[], request: TypedRequest, read: () => Promise<T>): Promise<T> {
    if (env.security.iamAuthorizationMode === "enforce") {
      const guard = await this.configurationIam.prepareRead(keys, request);
      if (!guard) throw iamAccountDenied();
      const result = this.maskManagedConfiguration(await read());
      await this.configurationIam.recheck(guard);
      return result;
    }
    await this.assertConfigurationPermission(request);
    if (env.security.iamAuthorizationMode === "shadow") {
      try {
        await this.configurationIam.prepareRead(keys, request);
      } catch {
        getLogger("PlatformConfigurationBridge", LogCategory.SECURITY).warn(
          "Configuration read shadow evaluation failed",
          { reason: "iam-evaluation-denied-or-unavailable" },
        );
      }
    }
    return read();
  }

  async setManagedConfiguration(configs: Record<string, string>, userId: string, request: TypedRequest) {
    return this.setManagedConfigs(writableServerConfigs(configs), userId, request);
  }

  async setManagedConfigs(configs: Record<string, string>, userId: string, request: TypedRequest) {
    for (const [key, value] of Object.entries(configs ?? {})) this.validateRequestHeaderPolicySetting(key, value);
    if (env.security.iamAuthorizationMode !== "enforce") {
      await this.assertConfigurationPermission(request, userId);
      if (env.security.iamAuthorizationMode === "shadow") {
        try {
          await this.configurationIam.prepareUpdate(Object.keys(configs), userId, request);
        } catch {
          getLogger("PlatformConfigurationBridge", LogCategory.SECURITY).warn(
            "Configuration mutation shadow evaluation failed",
            { reason: "iam-evaluation-denied-or-unavailable" },
          );
        }
      }
      return this.setMultiple(configs, userId, request);
    }
    if (
      !configs ||
      typeof configs !== "object" ||
      Array.isArray(configs) ||
      Object.entries(configs).some(
        ([, value]) => typeof value !== "string" || value === SERVER_CONFIG_SECRET_PLACEHOLDER,
      )
    )
      throw new BadRequestError("Invalid configuration values", undefined, { messageKey: "errors.badRequest" });
    const guard = await this.configurationIam.prepareUpdate(Object.keys(configs), userId, request);
    if (!guard) throw iamAccountDenied();
    // The dedicated support endpoint encrypts new credentials. Generic writes may clear, but never store plaintext.
    if (configs[CONFIG_KEYS.SUPPORT_AI.API_KEY])
      throw new BadRequestError("Use the support credential endpoint", undefined, { messageKey: "errors.badRequest" });
    const resourceSettings =
      configs[AI_RESOURCE_CONFIG_KEY] === undefined
        ? undefined
        : AIResourceConfigService.getInstance().parse(configs[AI_RESOURCE_CONFIG_KEY]);
    const rows = await this.configurationIam.update(configs, guard);
    if (resourceSettings) {
      const row = rows.find((row) => row.key === AI_RESOURCE_CONFIG_KEY);
      if (!row) throw iamAccountDenied();
      AIResourceConfigService.getInstance().apply(resourceSettings, row.updateTime.toISOString());
    }
    await this.businessLogService.logOperation({
      operationType: OperationType.SYSTEM_CONFIG_UPDATE,
      operationCategory: OperationCategory.SYSTEM,
      actorUserId: userId,
      targetResourceType: "SERVER_CONFIG",
      description: "Authorized server configuration updated",
      changes: { keys: Object.keys(configs) },
      success: true,
      ipAddress: this.getClientIP(request),
      userAgent: request.headers["user-agent"],
    });
  }

  async getAllConfigs(): Promise<Record<string, string>> {
    const configs = await this.serverConfigRepository.findAll();
    const result: Record<string, string> = {};
    for (const config of configs) result[config.key] = config.value;

    return result;
  }

  async getRegistrationConfig(): Promise<RegistrationConfig> {
    const keys = Object.values(CONFIG_KEYS.REGISTRATION);
    const configs = await this.getMultiple(keys);
    return {
      enabled: configs[CONFIG_KEYS.REGISTRATION.ENABLED] === "true",
      maxAccountsPerEmail: parseInt(configs[CONFIG_KEYS.REGISTRATION.MAX_ACCOUNTS_PER_EMAIL] || "3", 10),
      defaultGroupUsername: configs[CONFIG_KEYS.REGISTRATION.DEFAULT_GROUP_USERNAME] || DEFAULT_USER_GROUP_USERNAME,
      verificationCodeExpiry: parseInt(configs[CONFIG_KEYS.REGISTRATION.VERIFICATION_CODE_EXPIRY] || "300", 10),
    };
  }

  async getBillingConfig(): Promise<BillingConfig> {
    const keys = Object.values(CONFIG_KEYS.BILLING);
    const configs = await this.getMultiple(keys);
    const rechargeRatio = configs[CONFIG_KEYS.BILLING.RECHARGE_RATIO];
    const parsed = rechargeRatio ? parseFloat(rechargeRatio) : DEFAULT_RECHARGE_RATIO;
    const parsePercent = (key: string, fallback: number): number => {
      const value = parseFloat(configs[key] || "");
      return Number.isFinite(value) && value >= 0 && value <= 100 ? value : fallback;
    };

    return {
      rechargeRatio: Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RECHARGE_RATIO,
      giftCodeEnabled: configs[CONFIG_KEYS.BILLING.GIFT_CODE_ENABLED] !== "false" ? DEFAULT_GIFT_CODE_ENABLED : false,
      directTransferEnabled:
        configs[CONFIG_KEYS.BILLING.DIRECT_TRANSFER_ENABLED] !== "false" ? DEFAULT_DIRECT_TRANSFER_ENABLED : false,
      giftCodeFeePercent: parsePercent(CONFIG_KEYS.BILLING.GIFT_CODE_FEE_PERCENT, DEFAULT_TRANSFER_FEE_PERCENT),
      directTransferFeePercent: parsePercent(
        CONFIG_KEYS.BILLING.DIRECT_TRANSFER_FEE_PERCENT,
        DEFAULT_TRANSFER_FEE_PERCENT,
      ),
      giftCodeCancelFeeRefundPercent: parsePercent(
        CONFIG_KEYS.BILLING.GIFT_CODE_CANCEL_FEE_REFUND_PERCENT,
        DEFAULT_GIFT_CODE_CANCEL_FEE_REFUND_PERCENT,
      ),
    };
  }

  async getHeartbeatConfig(): Promise<HeartbeatConfig> {
    const keys = [CONFIG_KEYS.HEARTBEAT.INTERVAL_SECONDS, CONFIG_KEYS.HEARTBEAT.TIMEOUT_SECONDS];
    const configs = await this.getMultiple(keys);
    const intervalSeconds = sanitizeInt(
      configs[CONFIG_KEYS.HEARTBEAT.INTERVAL_SECONDS],
      DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
      5,
      3600,
    );
    const timeoutSeconds = sanitizeInt(
      configs[CONFIG_KEYS.HEARTBEAT.TIMEOUT_SECONDS],
      DEFAULT_HEARTBEAT_TIMEOUT_SECONDS,
      10,
      86400,
    );

    return {
      intervalSeconds,
      timeoutSeconds: Math.max(timeoutSeconds, intervalSeconds + 5),
    };
  }

  async getRemoteTerminalUnbindConfig(): Promise<RemoteTerminalUnbindConfig> {
    const keys = Object.values(CONFIG_KEYS.REMOTE_TERMINAL);
    const configs = await this.getMultiple(keys);

    return {
      maxCount: sanitizeInt(
        configs[CONFIG_KEYS.REMOTE_TERMINAL.UNBIND_MAX_COUNT],
        DEFAULT_REMOTE_TERMINAL_UNBIND_MAX_COUNT,
        0,
        1000,
      ),
      windowHours: sanitizeInt(
        configs[CONFIG_KEYS.REMOTE_TERMINAL.UNBIND_WINDOW_HOURS],
        DEFAULT_REMOTE_TERMINAL_UNBIND_WINDOW_HOURS,
        1,
        24 * 365,
      ),
      rebindCooldownMinutes: sanitizeInt(
        configs[CONFIG_KEYS.REMOTE_TERMINAL.REBIND_COOLDOWN_MINUTES],
        DEFAULT_REMOTE_TERMINAL_REBIND_COOLDOWN_MINUTES,
        0,
        60 * 24 * 365,
      ),
    };
  }

  async getAutoProxyPoolConfig(): Promise<AutoProxyPoolConfig> {
    const keys = AUTO_PROXY_POOL_CONFIGURATION_KEYS;
    const configs = await this.getMultiple(keys);

    return {
      cacheHitRateMinSamples: sanitizeInt(
        configs[CONFIG_KEYS.RELAY.AUTO_PROXY_POOL_CACHE_HIT_RATE_MIN_SAMPLES],
        AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateMinSamples.default,
        AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateMinSamples.min,
        AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateMinSamples.max,
      ),
      cacheHitRateWindowHours: sanitizeInt(
        configs[CONFIG_KEYS.RELAY.AUTO_PROXY_POOL_CACHE_HIT_RATE_WINDOW_HOURS],
        AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateWindowHours.default,
        AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateWindowHours.min,
        AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateWindowHours.max,
      ),
    };
  }

  async setAutoProxyPoolConfig(config: AutoProxyPoolConfig, actorUserId?: string, request?: Request): Promise<void> {
    await this.setMultiple(
      {
        [CONFIG_KEYS.RELAY.AUTO_PROXY_POOL_CACHE_HIT_RATE_MIN_SAMPLES]: String(config.cacheHitRateMinSamples),
        [CONFIG_KEYS.RELAY.AUTO_PROXY_POOL_CACHE_HIT_RATE_WINDOW_HOURS]: String(config.cacheHitRateWindowHours),
      },
      actorUserId,
      request,
    );
  }

  async getCaptchaConfig(): Promise<CaptchaConfig> {
    const keys = CAPTCHA_CONFIGURATION_KEYS;
    const configs = await this.getMultiple(keys);
    const envEnabled = env.auth.recaptcha.enabled;
    const provider = this.parseCaptchaProvider(
      configs[CONFIG_KEYS.CAPTCHA.PROVIDER] || (envEnabled ? "recaptcha" : "none"),
    );
    const fallbackProvider = this.parseCaptchaProvider(configs[CONFIG_KEYS.CAPTCHA.FALLBACK_PROVIDER] || "none");
    const parsedMinScore = parseFloat(configs[CONFIG_KEYS.CAPTCHA.MIN_SCORE] || String(env.auth.recaptcha.minScore));
    const parsedTrustWindowMinutes = parseInt(
      configs[CONFIG_KEYS.CAPTCHA.TRUST_WINDOW_MINUTES] || String(env.security.captchaTrust.windowMinutes),
      10,
    );

    return {
      enabled: provider !== "none",
      provider,
      fallbackProvider,
      minScore: Number.isFinite(parsedMinScore) ? parsedMinScore : env.auth.recaptcha.minScore,
      trustWindowMinutes: Number.isFinite(parsedTrustWindowMinutes)
        ? Math.min(1440, Math.max(0, parsedTrustWindowMinutes))
        : env.security.captchaTrust.windowMinutes,
    };
  }

  async getRechargeRatio(): Promise<number> {
    const config = await this.getBillingConfig();
    return config.rechargeRatio;
  }

  async getSiteConfig(): Promise<SiteConfig> {
    const url = await this.get(CONFIG_KEYS.SITE.BACKEND_PUBLIC_URL);
    return { backendPublicUrl: url || "" };
  }

  async getSocialAuthConfig(): Promise<SocialAuthConfig> {
    const envConfig = env.auth.social;
    const keys = SOCIAL_AUTH_CONFIGURATION_KEYS;
    const configs = await this.getMultiple(keys);

    return {
      frontendBaseUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.FRONTEND_BASE_URL] ?? envConfig.frontendBaseUrl,
      androidAppLinkOrigin:
        configs[CONFIG_KEYS.SOCIAL_AUTH.ANDROID_APP_LINK_ORIGIN] || envConfig.androidAppLinkOrigin,
      qrLoginEnabled: sanitizeBoolean(
        configs[CONFIG_KEYS.SOCIAL_AUTH.QR_LOGIN_ENABLED],
        DEFAULT_SOCIAL_AUTH_QR_LOGIN_ENABLED,
      ),
      stateTtlSeconds: sanitizeInt(
        configs[CONFIG_KEYS.SOCIAL_AUTH.STATE_TTL_SECONDS],
        envConfig.stateTtlSeconds,
        60,
        3600,
      ),
      qrLoginTtlSeconds: sanitizeInt(
        configs[CONFIG_KEYS.SOCIAL_AUTH.QR_LOGIN_TTL_SECONDS],
        envConfig.qrLoginTtlSeconds,
        60,
        1800,
      ),
      qrLoginPollIntervalSeconds: sanitizeInt(
        configs[CONFIG_KEYS.SOCIAL_AUTH.QR_LOGIN_POLL_INTERVAL_SECONDS],
        envConfig.qrLoginPollIntervalSeconds,
        1,
        30,
      ),
      github: {
        enabled: sanitizeBoolean(configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.ENABLED], envConfig.github.enabled),
        clientId: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.CLIENT_ID] ?? envConfig.github.clientId,
        clientSecret: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.CLIENT_SECRET] ?? envConfig.github.clientSecret,
        authorizeUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.AUTHORIZE_URL] ?? envConfig.github.authorizeUrl,
        tokenUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.TOKEN_URL] ?? envConfig.github.tokenUrl,
        userUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.USER_URL] ?? envConfig.github.userUrl,
        emailUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.EMAIL_URL] ?? envConfig.github.emailUrl,
        scope: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.SCOPE] ?? envConfig.github.scope,
        callbackPath: configs[CONFIG_KEYS.SOCIAL_AUTH.GITHUB.CALLBACK_PATH] ?? envConfig.github.callbackPath,
      },
      wechatOpen: {
        enabled: sanitizeBoolean(configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.ENABLED], envConfig.wechatOpen.enabled),
        appId: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.APP_ID] ?? envConfig.wechatOpen.appId,
        appSecret: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.APP_SECRET] ?? envConfig.wechatOpen.appSecret,
        authorizeUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.AUTHORIZE_URL] ?? envConfig.wechatOpen.authorizeUrl,
        tokenUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.TOKEN_URL] ?? envConfig.wechatOpen.tokenUrl,
        userUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.USER_URL] ?? envConfig.wechatOpen.userUrl,
        scope: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.SCOPE] ?? envConfig.wechatOpen.scope,
        callbackPath: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_OPEN.CALLBACK_PATH] ?? envConfig.wechatOpen.callbackPath,
      },
      wechatWeb: {
        enabled: sanitizeBoolean(configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.ENABLED], envConfig.wechatWeb.enabled),
        appId: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.APP_ID] ?? envConfig.wechatWeb.appId,
        appSecret: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.APP_SECRET] ?? envConfig.wechatWeb.appSecret,
        authorizeUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.AUTHORIZE_URL] ?? envConfig.wechatWeb.authorizeUrl,
        tokenUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.TOKEN_URL] ?? envConfig.wechatWeb.tokenUrl,
        userUrl: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.USER_URL] ?? envConfig.wechatWeb.userUrl,
        scope: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.SCOPE] ?? envConfig.wechatWeb.scope,
        callbackPath: configs[CONFIG_KEYS.SOCIAL_AUTH.WECHAT_WEB.CALLBACK_PATH] ?? envConfig.wechatWeb.callbackPath,
      },
    };
  }

  async getPublicSocialAuthConfig(): Promise<PublicSocialAuthConfig> {
    const config = await this.getSocialAuthConfig();
    return {
      githubEnabled: config.github.enabled,
      wechatOpenEnabled: config.wechatOpen.enabled,
      wechatWebEnabled: config.wechatWeb.enabled,
      qrLoginEnabled: config.qrLoginEnabled,
    };
  }

  async getSmtpConfig(): Promise<SmtpConfig> {
    const keys = Object.values(CONFIG_KEYS.SMTP);
    const configs = await this.getMultiple(keys);
    return {
      host: configs[CONFIG_KEYS.SMTP.HOST] || "",
      port: parseInt(configs[CONFIG_KEYS.SMTP.PORT] || "465", 10),
      secure: configs[CONFIG_KEYS.SMTP.SECURE] !== "false",
      user: configs[CONFIG_KEYS.SMTP.USER] || "",
      password: configs[CONFIG_KEYS.SMTP.PASSWORD] || "",
      senderName: configs[CONFIG_KEYS.SMTP.SENDER_NAME] || "AppSystem",
      senderEmail: configs[CONFIG_KEYS.SMTP.SENDER_EMAIL] || "",
    };
  }

  async getNotificationConfig(): Promise<NotificationConfig> {
    const configs = await this.getMultiple(Object.values(CONFIG_KEYS.NOTIFICATION));

    try {
      const rawEvents = configs[CONFIG_KEYS.NOTIFICATION.DEFAULT_SUBSCRIBED_EVENTS];
      const parsedEvents = rawEvents ? JSON.parse(rawEvents) : [];
      const rawThresholds = configs[CONFIG_KEYS.NOTIFICATION.DEFAULT_THRESHOLDS];
      const parsedThresholds = rawThresholds ? JSON.parse(rawThresholds) : {};
      const normalizedThresholds =
        parsedThresholds && typeof parsedThresholds === "object"
          ? Object.fromEntries(
              THRESHOLD_EVENTS.map((key) => {
                const value = (parsedThresholds as Record<string, unknown>)[key];
                const normalizedValue =
                  typeof value === "number" && Number.isFinite(value) && value >= 0
                    ? value
                    : DEFAULT_NOTIFICATION_THRESHOLDS[key];
                return [key, normalizedValue];
              }),
            )
          : DEFAULT_NOTIFICATION_THRESHOLDS;

      return {
        defaultSubscribedEvents: Array.isArray(parsedEvents)
          ? parsedEvents.filter((item): item is string => typeof item === "string")
          : DEFAULT_SUBSCRIBED_NOTIFICATION_EVENTS,
        defaultThresholds: normalizedThresholds,
        ticketAssignmentRules: (await this.getTicketAssignmentConfig()).rules,
      };
    } catch {
      return {
        defaultSubscribedEvents: DEFAULT_SUBSCRIBED_NOTIFICATION_EVENTS,
        defaultThresholds: DEFAULT_NOTIFICATION_THRESHOLDS,
        ticketAssignmentRules: (await this.getTicketAssignmentConfig()).rules,
      };
    }
  }

  async getTicketAssignmentConfig(): Promise<TicketAssignmentConfig> {
    const raw = await this.get(CONFIG_KEYS.NOTIFICATION.TICKET_ASSIGNMENT_RULES);
    if (!raw) return { rules: [] };

    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return { rules: [] };

      const rules = parsed
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .map((item) => ({
          type: typeof item.type === "string" && item.type.trim() ? item.type.trim() : undefined,
          priority: typeof item.priority === "string" && item.priority.trim() ? item.priority.trim() : undefined,
          assigneeUserIds: Array.isArray(item.assigneeUserIds)
            ? item.assigneeUserIds.filter(
                (value): value is string => typeof value === "string" && value.trim().length > 0,
              )
            : [],
        }))
        .filter((item) => item.assigneeUserIds.length > 0);

      return { rules };
    } catch {
      return { rules: [] };
    }
  }

  async setTicketAssignmentConfig(
    config: TicketAssignmentConfig,
    actorUserId?: string,
    request?: Request,
  ): Promise<void> {
    await this.set(
      CONFIG_KEYS.NOTIFICATION.TICKET_ASSIGNMENT_RULES,
      JSON.stringify(config.rules),
      actorUserId,
      request,
    );
  }

  async getIpBanConfig(): Promise<IpBanConfig> {
    const keys = IP_BAN_CONFIGURATION_KEYS;
    const configs = await this.getMultiple(keys);
    return {
      enabled: configs[CONFIG_KEYS.IP_BAN.ENABLED] === "true",
      level1Threshold: parseInt(configs[CONFIG_KEYS.IP_BAN.LEVEL_1_THRESHOLD] || "10", 10),
      level1Duration: parseInt(configs[CONFIG_KEYS.IP_BAN.LEVEL_1_DURATION] || "3600", 10),
      level2Threshold: parseInt(configs[CONFIG_KEYS.IP_BAN.LEVEL_2_THRESHOLD] || "20", 10),
      level2Duration: parseInt(configs[CONFIG_KEYS.IP_BAN.LEVEL_2_DURATION] || "86400", 10),
      level3Threshold: parseInt(configs[CONFIG_KEYS.IP_BAN.LEVEL_3_THRESHOLD] || "50", 10),
      level3Duration: parseInt(configs[CONFIG_KEYS.IP_BAN.LEVEL_3_DURATION] || "-1", 10),
    };
  }

  async getModelConfig(): Promise<ModelConfig> {
    const allowedModels = await this.get(CONFIG_KEYS.RELAY.ALLOWED_MODELS);
    return {
      allowedModels: allowedModels || "",
    };
  }

  async getErrorWeights(): Promise<ErrorWeights> {
    const now = Date.now();
    if (this.errorWeightsCache && now - this.errorWeightsCacheTime < this.CACHE_TTL) return this.errorWeightsCache;

    const weightsJson = await this.get(CONFIG_KEYS.IP_BAN.ERROR_WEIGHTS);
    const defaultWeights: ErrorWeights = {
      statusCodeWeights: { "400": 1, "401": 0, "403": 2, "404": 0.3, "422": 1, "429": 0, "500": 3 },
      customCodeWeights: { "1012": 5, "1013": 0, "1014": 2, "1046": 0 },
    };

    if (!weightsJson) {
      this.errorWeightsCache = defaultWeights;
      this.errorWeightsCacheTime = now;
      return defaultWeights;
    }

    try {
      const parsed = JSON.parse(weightsJson);
      this.errorWeightsCache = {
        statusCodeWeights: parsed.statusCodeWeights || defaultWeights.statusCodeWeights,
        customCodeWeights: parsed.customCodeWeights || defaultWeights.customCodeWeights,
      };
      this.errorWeightsCacheTime = now;
      return this.errorWeightsCache;
    } catch {
      this.errorWeightsCache = defaultWeights;
      this.errorWeightsCacheTime = now;
      return defaultWeights;
    }
  }

  private parseRequestHeaderPolicy(value: string | undefined | null): RelayRequestHeaderPolicy {
    if (value === undefined || value === null) return structuredClone(RELAY_DEFAULT_REQUEST_HEADER_POLICY);
    try {
      const policy = normalizeRelayRequestHeaderPolicy(JSON.parse(value));
      if (policy) return policy;
    } catch {
      /* Fail closed for malformed stored configuration. */
    }
    throw new BadRequestError("Invalid system request-header policy", undefined, {
      messageKey: "relayChannel.requestHeaderPolicyInvalid",
    });
  }

  private validateRequestHeaderPolicySetting(key: string, value: string): void {
    if (key === CONFIG_KEYS.ALIPAY.SETTINGS) {
      try {
        alipaySettingsSchema.parse(JSON.parse(value));
      } catch {
        throw new BadRequestError("Invalid payment configuration", undefined, {
          messageKey: "payment.invalidOperation",
        });
      }
    }
    if (key === CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY) this.parseRequestHeaderPolicy(value);
  }

  async getRelayRequestHeaderPolicy(): Promise<RelayRequestHeaderPolicy> {
    return this.parseRequestHeaderPolicy(await this.get(CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY));
  }

  async getRelayConfig(): Promise<RelayConfig> {
    const configs = await this.getMultiple(RELAY_CONFIGURATION_KEYS);
    return {
      requestHeaderPolicy: this.parseRequestHeaderPolicy(configs[CONFIG_KEYS.RELAY.REQUEST_HEADER_POLICY]),
      upstreamUrl: configs[CONFIG_KEYS.RELAY.UPSTREAM_URL] || "",
      upstreamApiKey: configs[CONFIG_KEYS.RELAY.UPSTREAM_API_KEY] || "",
      allowedModels: configs[CONFIG_KEYS.RELAY.ALLOWED_MODELS] || "",
      customKeyEnabled:
        (configs[CONFIG_KEYS.RELAY.CUSTOM_KEY_ENABLED] || String(DEFAULT_RELAY_CUSTOM_KEY_ENABLED)) === "true",
      customKeyMaxTokensPerUser: sanitizeInt(
        configs[CONFIG_KEYS.RELAY.CUSTOM_KEY_MAX_TOKENS_PER_USER],
        DEFAULT_RELAY_CUSTOM_KEY_MAX_TOKENS_PER_USER,
        0,
        1000,
      ),
      customKeyCreateLimitWindowMinutes: sanitizeInt(
        configs[CONFIG_KEYS.RELAY.CUSTOM_KEY_CREATE_LIMIT_WINDOW_MINUTES],
        DEFAULT_RELAY_CUSTOM_KEY_CREATE_LIMIT_WINDOW_MINUTES,
        1,
        525600,
      ),
      customKeyCreateLimitMaxCount: sanitizeInt(
        configs[CONFIG_KEYS.RELAY.CUSTOM_KEY_CREATE_LIMIT_MAX_COUNT],
        DEFAULT_RELAY_CUSTOM_KEY_CREATE_LIMIT_MAX_COUNT,
        0,
        100000,
      ),
    };
  }

  async getRelayCustomKeyConfig(): Promise<RelayCustomKeyConfig> {
    const relayConfig = await this.getRelayConfig();
    return {
      enabled: relayConfig.customKeyEnabled,
      maxTokensPerUser: relayConfig.customKeyMaxTokensPerUser,
      createLimitWindowMinutes: relayConfig.customKeyCreateLimitWindowMinutes,
      createLimitMaxCount: relayConfig.customKeyCreateLimitMaxCount,
    };
  }

  async getRelayProxyConfig(): Promise<RelayProxyConfig> {
    const configs = await this.getMultiple(RELAY_PROXY_CONFIGURATION_KEYS);
    const url = configs[CONFIG_KEYS.RELAY.UPSTREAM_PROXY_URL] || "";
    return {
      enabled: configs[CONFIG_KEYS.RELAY.UPSTREAM_PROXY_ENABLED] === "true" && Boolean(url),
      url,
    };
  }

  async getOpenAIConfig(): Promise<{ upstreamUrl: string; upstreamApiKey: string } | null> {
    const url = await this.get(CONFIG_KEYS.RELAY.OPENAI_UPSTREAM_URL);
    const key = await this.get(CONFIG_KEYS.RELAY.OPENAI_UPSTREAM_API_KEY);
    if (!url || !key) return null;
    return { upstreamUrl: url, upstreamApiKey: key };
  }

  async getAnthropicConfig(): Promise<{ upstreamUrl: string; upstreamApiKey: string } | null> {
    const url = await this.get(CONFIG_KEYS.RELAY.ANTHROPIC_UPSTREAM_URL);
    const key = await this.get(CONFIG_KEYS.RELAY.ANTHROPIC_UPSTREAM_API_KEY);
    if (!url || !key) return null;
    return { upstreamUrl: url, upstreamApiKey: key };
  }

  async getErrorDecayConfig(): Promise<ErrorDecayConfig> {
    const keys = [
      CONFIG_KEYS.IP_BAN.ERROR_DECAY_ENABLED,
      CONFIG_KEYS.IP_BAN.ERROR_DECAY_RATE,
      CONFIG_KEYS.IP_BAN.ERROR_DECAY_MIN_THRESHOLD,
      CONFIG_KEYS.IP_BAN.ERROR_DECAY_INTERVAL,
    ];
    const configs = await this.getMultiple(keys);
    return {
      enabled: configs[CONFIG_KEYS.IP_BAN.ERROR_DECAY_ENABLED] === "true",
      decayRate: parseFloat(configs[CONFIG_KEYS.IP_BAN.ERROR_DECAY_RATE] || "5"),
      minThreshold: parseFloat(configs[CONFIG_KEYS.IP_BAN.ERROR_DECAY_MIN_THRESHOLD] || "0.1"),
      interval: parseInt(configs[CONFIG_KEYS.IP_BAN.ERROR_DECAY_INTERVAL] || "1", 10),
    };
  }

  async getModelRates(): Promise<Record<string, any> | null> {
    const ratesJson = await this.get(CONFIG_KEYS.RELAY.MODEL_RATES);
    if (!ratesJson) return null;
    return JSON.parse(ratesJson);
  }

  async getGlobalMultiplier(): Promise<number> {
    const multiplier = await this.get(CONFIG_KEYS.RELAY.GLOBAL_MULTIPLIER);
    return multiplier ? parseFloat(multiplier) : 1;
  }

  private parseCaptchaProvider(value: string): CaptchaProvider {
    if (value === "none" || value === "recaptcha" || value === "turnstile") return value;
    return "none";
  }
}
