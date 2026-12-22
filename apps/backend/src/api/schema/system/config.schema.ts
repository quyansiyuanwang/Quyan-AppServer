import { z } from "zod";
import { AUTO_PROXY_POOL_CONFIG_POLICY } from "@/constant/auto-proxy-pool-policy";
import { SERVER_CONFIG_SECRET_PLACEHOLDER, normalizeRelayRequestHeaderPolicy } from "@quyan/shared";
import type { MessageKey } from "@/locales";
import { ALL_NOTIFICATION_EVENTS, THRESHOLD_EVENTS } from "@/constant/notification-event";
import { TICKET_PRIORITIES, TICKET_TYPES } from "@/constant/ticket";

const validHostnameRegex = /^[a-zA-Z0-9.-]+$/;
const maxFourDecimalPlaces = (value: number) => Number.isInteger(value * 10000);

export const setConfigBodySchema = z.object({
  configs: z.record(z.string(), z.string()),
});

export const setBillingConfigBodySchema = z.object({
  rechargeRatio: z.coerce.number().positive().max(1000000).refine(maxFourDecimalPlaces, {
    message: "充值比例最多支持 4 位小数",
  }),
  giftCodeEnabled: z.coerce.boolean(),
  directTransferEnabled: z.coerce.boolean(),
  giftCodeFeePercent: z.coerce.number().min(0).max(100).refine(maxFourDecimalPlaces),
  directTransferFeePercent: z.coerce.number().min(0).max(100).refine(maxFourDecimalPlaces),
  giftCodeCancelFeeRefundPercent: z.coerce.number().min(0).max(100).refine(maxFourDecimalPlaces),
});

export const setHeartbeatConfigBodySchema = z.object({
  intervalSeconds: z.coerce.number().int().min(5).max(3600),
  timeoutSeconds: z.coerce.number().int().min(10).max(86400),
});

export const setRemoteTerminalUnbindConfigBodySchema = z.object({
  maxCount: z.coerce.number().int().min(0).max(1000),
  windowHours: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 365),
  rebindCooldownMinutes: z.coerce
    .number()
    .int()
    .min(0)
    .max(60 * 24 * 365),
});

export const captchaProviderSchema = z.enum(["none", "recaptcha", "turnstile"]);

const callbackPathSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.startsWith("/") && !value.startsWith("//"), {
    message: "回调路径必须以单个 / 开头",
  });

const urlOrEmptySchema = z.string().max(500).url().or(z.literal(""));
const managedUrlSchema = urlOrEmptySchema.or(z.literal(SERVER_CONFIG_SECRET_PLACEHOLDER));

export const setCaptchaConfigBodySchema = z
  .object({
    provider: captchaProviderSchema,
    fallbackProvider: captchaProviderSchema,
    minScore: z.coerce.number().min(0).max(1),
    trustWindowMinutes: z.coerce.number().int().min(0).max(1440),
  })
  .refine((data) => data.provider !== "none" || data.fallbackProvider === "none", {
    message: "provider 为 none 时 fallbackProvider 必须为 none",
    path: ["fallbackProvider"],
  })
  .refine((data) => data.provider === "none" || data.fallbackProvider !== data.provider, {
    message: "备用提供方不能与主提供方相同",
    path: ["fallbackProvider"],
  });

const socialAuthGithubSchema = z.object({
  enabled: z.coerce.boolean(),
  clientId: z.string().max(200),
  clientSecret: z.string().max(500),
  authorizeUrl: managedUrlSchema,
  tokenUrl: managedUrlSchema,
  userUrl: managedUrlSchema,
  emailUrl: managedUrlSchema,
  scope: z.string().max(500),
  callbackPath: callbackPathSchema,
});

const socialAuthWechatSchema = z.object({
  enabled: z.coerce.boolean(),
  appId: z.string().max(200),
  appSecret: z.string().max(500),
  authorizeUrl: managedUrlSchema,
  tokenUrl: managedUrlSchema,
  userUrl: managedUrlSchema,
  scope: z.string().max(500),
  callbackPath: callbackPathSchema,
});

export const setSocialAuthConfigBodySchema = z
  .object({
    frontendBaseUrl: managedUrlSchema,
    androidAppLinkOrigin: managedUrlSchema,
    qrLoginEnabled: z.coerce.boolean(),
    stateTtlSeconds: z.coerce.number().int().min(60).max(3600),
    qrLoginTtlSeconds: z.coerce.number().int().min(60).max(1800),
    qrLoginPollIntervalSeconds: z.coerce.number().int().min(1).max(30),
    github: socialAuthGithubSchema,
    wechatOpen: socialAuthWechatSchema,
    wechatWeb: socialAuthWechatSchema,
  })
  .superRefine((data, ctx) => {
    const requireWhenEnabled = (enabled: boolean, value: string, path: (string | number)[], messageKey: MessageKey) => {
      // 携带描述符：否则统一校验模型只能回退到通用「无效值」，丢失「启用该提供方后必填」这一具体原因
      if (enabled && !value.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path, params: { messageKey } });
    };

    requireWhenEnabled(
      data.github.enabled,
      data.github.clientId,
      ["github", "clientId"],
      "system.socialAuthGithubClientIdRequired",
    );
    requireWhenEnabled(
      data.github.enabled,
      data.github.clientSecret,
      ["github", "clientSecret"],
      "system.socialAuthGithubClientSecretRequired",
    );
    requireWhenEnabled(
      data.github.enabled,
      data.github.authorizeUrl,
      ["github", "authorizeUrl"],
      "system.socialAuthGithubAuthorizeUrlRequired",
    );
    requireWhenEnabled(
      data.github.enabled,
      data.github.tokenUrl,
      ["github", "tokenUrl"],
      "system.socialAuthGithubTokenUrlRequired",
    );
    requireWhenEnabled(
      data.github.enabled,
      data.github.userUrl,
      ["github", "userUrl"],
      "system.socialAuthGithubUserUrlRequired",
    );
    requireWhenEnabled(
      data.github.enabled,
      data.github.emailUrl,
      ["github", "emailUrl"],
      "system.socialAuthGithubEmailUrlRequired",
    );
    requireWhenEnabled(
      data.github.enabled,
      data.github.scope,
      ["github", "scope"],
      "system.socialAuthGithubScopeRequired",
    );

    requireWhenEnabled(
      data.wechatOpen.enabled,
      data.wechatOpen.appId,
      ["wechatOpen", "appId"],
      "system.socialAuthWechatOpenAppIdRequired",
    );
    requireWhenEnabled(
      data.wechatOpen.enabled,
      data.wechatOpen.appSecret,
      ["wechatOpen", "appSecret"],
      "system.socialAuthWechatOpenAppSecretRequired",
    );
    requireWhenEnabled(
      data.wechatOpen.enabled,
      data.wechatOpen.authorizeUrl,
      ["wechatOpen", "authorizeUrl"],
      "system.socialAuthWechatOpenAuthorizeUrlRequired",
    );
    requireWhenEnabled(
      data.wechatOpen.enabled,
      data.wechatOpen.tokenUrl,
      ["wechatOpen", "tokenUrl"],
      "system.socialAuthWechatOpenTokenUrlRequired",
    );
    requireWhenEnabled(
      data.wechatOpen.enabled,
      data.wechatOpen.userUrl,
      ["wechatOpen", "userUrl"],
      "system.socialAuthWechatOpenUserUrlRequired",
    );
    requireWhenEnabled(
      data.wechatOpen.enabled,
      data.wechatOpen.scope,
      ["wechatOpen", "scope"],
      "system.socialAuthWechatOpenScopeRequired",
    );

    requireWhenEnabled(
      data.wechatWeb.enabled,
      data.wechatWeb.appId,
      ["wechatWeb", "appId"],
      "system.socialAuthWechatWebAppIdRequired",
    );
    requireWhenEnabled(
      data.wechatWeb.enabled,
      data.wechatWeb.appSecret,
      ["wechatWeb", "appSecret"],
      "system.socialAuthWechatWebAppSecretRequired",
    );
    requireWhenEnabled(
      data.wechatWeb.enabled,
      data.wechatWeb.authorizeUrl,
      ["wechatWeb", "authorizeUrl"],
      "system.socialAuthWechatWebAuthorizeUrlRequired",
    );
    requireWhenEnabled(
      data.wechatWeb.enabled,
      data.wechatWeb.tokenUrl,
      ["wechatWeb", "tokenUrl"],
      "system.socialAuthWechatWebTokenUrlRequired",
    );
    requireWhenEnabled(
      data.wechatWeb.enabled,
      data.wechatWeb.userUrl,
      ["wechatWeb", "userUrl"],
      "system.socialAuthWechatWebUserUrlRequired",
    );
    requireWhenEnabled(
      data.wechatWeb.enabled,
      data.wechatWeb.scope,
      ["wechatWeb", "scope"],
      "system.socialAuthWechatWebScopeRequired",
    );
  });

export const setRegistrationConfigBodySchema = z.object({
  enabled: z.coerce.boolean(),
  maxAccountsPerEmail: z.coerce.number().int().min(1).max(100),
  defaultGroupUsername: z.string().min(2).max(30),
  verificationCodeExpiry: z.coerce.number().int().min(60).max(86400),
});

export const setRelayConfigBodySchema = z.object({
  requestHeaderPolicy: z
    .unknown()
    .transform((value, ctx) => {
      const policy = normalizeRelayRequestHeaderPolicy(value);
      if (!policy) {
        ctx.addIssue({
          code: "custom",
          message: "Invalid system request-header policy",
          params: { messageKey: "relayChannel.forwardedRequestHeadersInvalid" },
        });
        return z.NEVER;
      }
      return policy;
    })
    .optional(),
  upstreamUrl: z.string().max(500),
  upstreamApiKey: z.string().max(500),
  allowedModels: z.string().max(2000),
  customKeyEnabled: z.coerce.boolean(),
  customKeyMaxTokensPerUser: z.coerce.number().int().min(0).max(1000),
  customKeyCreateLimitWindowMinutes: z.coerce.number().int().min(1).max(525600),
  customKeyCreateLimitMaxCount: z.coerce.number().int().min(0).max(100000),
});

export const setRelayProxyConfigBodySchema = z
  .object({
    enabled: z.coerce.boolean(),
    url: z
      .string()
      .trim()
      .max(500)
      .url()
      .or(z.literal(""))
      .or(z.literal(SERVER_CONFIG_SECRET_PLACEHOLDER))
      .refine(
        (value) =>
          value === SERVER_CONFIG_SECRET_PLACEHOLDER || !value || /^(https?|socks(?:4|5|5h)?):\/\//i.test(value),
        {
          message: "Proxy URL must use HTTP, HTTPS, SOCKS4, SOCKS5, or SOCKS5H",
        },
      ),
  })
  .refine((value) => !value.enabled || value.url.length > 0, {
    message: "Proxy URL is required when upstream proxy is enabled",
    path: ["url"],
  });

export const setSiteConfigBodySchema = z.object({
  backendPublicUrl: managedUrlSchema,
});

export const setSmtpConfigBodySchema = z.object({
  host: z.string().min(1).max(253).regex(validHostnameRegex),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.coerce.boolean(),
  user: z.string().max(200),
  password: z.string().max(200),
  senderName: z.string().max(100),
  senderEmail: z.string().email().max(200),
});

export const setNotificationConfigBodySchema = z.object({
  defaultSubscribedEvents: z
    .array(z.enum(ALL_NOTIFICATION_EVENTS as [string, ...string[]]))
    .max(ALL_NOTIFICATION_EVENTS.length),
  defaultThresholds: z.record(z.enum(THRESHOLD_EVENTS as unknown as [string, ...string[]]), z.coerce.number().min(0)),
  ticketAssignmentRules: z.array(
    z
      .object({
        type: z.enum(TICKET_TYPES).optional(),
        priority: z.enum(TICKET_PRIORITIES).optional(),
        assigneeUserIds: z.array(z.string().trim().min(1)).min(1).max(50),
      })
      .refine((data) => !!data.type || !!data.priority, {
        message: "至少指定 type 或 priority 之一",
      }),
  ),
});

export const setIpBanConfigBodySchema = z.object({
  enabled: z.coerce.boolean(),
  level1Threshold: z.coerce.number().int().min(0),
  level1Duration: z.coerce.number().int().min(-1),
  level2Threshold: z.coerce.number().int().min(0),
  level2Duration: z.coerce.number().int().min(-1),
  level3Threshold: z.coerce.number().int().min(0),
  level3Duration: z.coerce.number().int().min(-1),
});

export const setAutoProxyPoolConfigBodySchema = z
  .object({
    cacheHitRateMinSamples: z
      .number()
      .int()
      .min(AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateMinSamples.min)
      .max(AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateMinSamples.max),
    cacheHitRateWindowHours: z
      .number()
      .int()
      .min(AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateWindowHours.min)
      .max(AUTO_PROXY_POOL_CONFIG_POLICY.cacheHitRateWindowHours.max),
  })
  .strict();
