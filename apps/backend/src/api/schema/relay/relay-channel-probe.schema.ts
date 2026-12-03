import { RELAY_PROBE_APPLY_POLICY, RELAY_PROBE_BATCH_POLICY } from "@/constant/relay-probe";
import { z } from "zod";
import { RELAY_PROBE_FORMATS } from "@quyan/shared";

const variablePathSchema = z.string().trim().min(1).max(200);
const credentialMapSchema = z.record(z.string().trim().min(1).max(80), z.string().min(1).max(2000));
const memberCredentialMapSchema = z
  .record(z.string().trim().min(1).max(100), credentialMapSchema)
  .refine((value) => Object.keys(value).length <= 200, "Too many member credential entries");
const probeTargetSchema = z.object({
  channelId: z.string().trim().min(1),
  memberChannelId: z.string().trim().min(1).optional(),
});
const probeEndpointSchema = z.enum([
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
  "gemini-generate-content",
]);
const probeCacheModeSchema = z.enum(["cache-bust", "allow-cache", "warm-and-read"]);
const hasPersistedBalanceTolerancePrecision = (value: number): boolean => {
  const scaled = value * 1_000_000;
  return Math.abs(Math.round(scaled) - scaled) < 1e-8;
};

const workflowStepSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,49}$/),
  method: z.enum(["GET", "POST"]),
  url: z.string().trim().url().max(1000),
  headers: z.record(z.string().trim().min(1).max(100), z.string().max(4000)).optional(),
  query: z.record(z.string().trim().min(1).max(100), z.string().max(4000)).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
  extract: z
    .record(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z][A-Za-z0-9_]{0,49}$/),
      variablePathSchema,
    )
    .optional(),
  balancePath: variablePathSchema.optional(),
});

export const relayChannelProbeChannelParamsSchema = z.object({ channelId: z.string().trim().min(1) });
export const relayChannelProbeRunParamsSchema = z.object({ runId: z.string().trim().min(1) });
export const relayChannelProbeRunsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  memberChannelId: z.string().trim().min(1).optional(),
});
export const relayProbeOverviewQuerySchema = relayChannelProbeRunsQuerySchema.omit({ memberChannelId: true }).extend({
  search: z.string().trim().max(200).optional(),
  channelId: z.string().trim().min(1).optional(),
  profile: z.enum(["all", "configured", "unconfigured"]).optional(),
  enabled: z.enum(["all", "enabled", "disabled"]).optional(),
  runStatus: z.enum(["all", "none", "queued", "running", "succeeded", "failed", "timed_out", "cancelled"]).optional(),
  suggestion: z.enum(["all", "applicable", "not_applicable"]).optional(),
  group: z.string().trim().max(100).optional(),
});
export const clearRelayChannelProbeRunHistoryQuerySchema = z.object({
  scope: z.enum(["all", "failed"]),
  memberChannelId: z.string().trim().min(1).optional(),
});
export const relayChannelProbeMemberBodySchema = z.object({
  memberChannelId: z.string().trim().min(1).optional(),
});
export const upsertRelayChannelProbeProfileBodySchema = z
  .object({
    enabled: z.boolean(),
    probeFormat: z.enum(RELAY_PROBE_FORMATS),
    probeEndpoint: probeEndpointSchema.optional(),
    probeModel: z.string().trim().min(1).max(200),
    probePayload: z.record(z.string(), z.unknown()),
    preventCache: z.boolean().optional(),
    cacheMode: probeCacheModeSchema.optional(),
    sampleCount: z.coerce.number().int().min(1).max(10).optional(),
    strictCalibrationValidation: z.boolean().optional(),
    measurementInputTokens: z.coerce.number().int().min(0).max(32_768).optional(),
    balanceSettlementTolerance: z.coerce
      .number()
      .finite()
      .min(0.000001)
      .max(1_000_000)
      .refine(hasPersistedBalanceTolerancePrecision, "balanceSettlementTolerance must have at most 6 decimal places")
      .optional(),
    balanceSettlementReads: z.coerce.number().int().min(2).max(5).optional(),
    upstreamCurrency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3,12}$/)
      .optional(),
    localCurrency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3,12}$/)
      .optional(),
    upstreamBalanceDivisor: z.coerce.number().finite().min(0.000001).max(1_000_000_000).optional(),
    upstreamRateMultiplier: z.coerce.number().finite().min(0.000001).max(1000).optional(),
    probeGroup: z.string().trim().max(80).optional(),
    distributionMultiplier: z.coerce.number().min(0.000001).max(1000).optional(),
    workflow: z.array(workflowStepSchema).min(1).max(3),
    credentials: credentialMapSchema.optional(),
    memberCredentials: memberCredentialMapSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.workflow.filter((step) => step.balancePath).length !== 1)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["workflow"],
        message: "Exactly one balancePath is required",
        params: { messageKey: "relayChannelProbe.exactlyOneBalancePath" },
      });
    const endpoint = value.probeEndpoint;
    if (
      endpoint &&
      ((endpoint === "openai-chat-completions" && !["openai", "openai-chat-completions"].includes(value.probeFormat)) ||
        (endpoint === "openai-responses" && value.probeFormat !== "openai-responses") ||
        (endpoint === "anthropic-messages" && value.probeFormat !== "anthropic") ||
        (endpoint === "gemini-generate-content" && value.probeFormat !== "gemini"))
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["probeEndpoint"],
        message: "Probe endpoint is incompatible with probe format",
        params: { messageKey: "relayChannelProbe.apiFormatIncompatible" },
      });
  });
export const createRelayChannelProbeRunBodySchema = z.object({
  memberChannelId: z.string().trim().min(1).optional(),
  distributionMultiplier: z.coerce.number().min(0.000001).max(1000).optional(),
  forceWithoutCacheBuster: z.boolean().optional(),
});
export const relayChannelProbeLatestRunsBodySchema = z.object({
  targets: z
    .array(probeTargetSchema)
    .min(1)
    .max(200)
    .refine(
      (targets) =>
        new Set(targets.map((target) => `${target.channelId}:${target.memberChannelId || ""}`)).size === targets.length,
      "Duplicate probe targets are not allowed",
    ),
});
export const createRelayChannelProbeRunsBodySchema = z
  .object({
    channelIds: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(RELAY_PROBE_BATCH_POLICY.channels)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
    targets: z
      .array(probeTargetSchema)
      .min(1)
      .max(RELAY_PROBE_BATCH_POLICY.targets)
      .refine(
        (targets) =>
          new Set(targets.map((target) => `${target.channelId}:${target.memberChannelId || ""}`)).size ===
          targets.length,
      )
      .optional(),
    distributionMultiplier: z.coerce.number().min(0.000001).max(1000).optional(),
    forceWithoutCacheBuster: z.boolean().optional(),
  })
  .refine((value) => Boolean(value.channelIds?.length || value.targets?.length), {
    message: "At least one channelId or target is required",
  });
export const copyRelayChannelProbeProfileBodySchema = z
  .object({
    sourceChannelId: z.string().trim().min(1),
    targetChannelIds: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
    overwriteExisting: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.targetChannelIds.includes(value.sourceChannelId))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetChannelIds"],
        message: "Source channel cannot also be a target",
        params: { messageKey: "relayChannelProbe.sourceCannotBeTarget" },
      });
  });
export const applyRelayChannelProbeRunsBodySchema = z
  .object({
    runIds: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
    overrides: z
      .array(
        z.object({
          runId: z.string().trim().min(1),
          multiplier: z.coerce
            .number()
            .finite()
            .min(RELAY_PROBE_APPLY_POLICY.minimumMultiplier)
            .max(RELAY_PROBE_APPLY_POLICY.maximumMultiplier),
        }),
      )
      .max(100)
      .optional(),
    forceLargeChange: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const [index, override] of (value.overrides || []).entries()) {
      if (!value.runIds.includes(override.runId))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["overrides", index, "runId"],
          message: "Unknown runId",
          params: { messageKey: "relayChannelProbe.unknownRunId" },
        });
      if (seen.has(override.runId))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["overrides", index, "runId"],
          message: "Duplicate runId",
          params: { messageKey: "relayChannelProbe.duplicateRunId" },
        });
      seen.add(override.runId);
    }
  });

const targetConfigurationSchema = probeTargetSchema.extend({
  probeFormat: z.enum(RELAY_PROBE_FORMATS).optional(),
  probeModel: z.string().trim().min(1).max(200).optional(),
  probePayload: z.record(z.string(), z.unknown()).optional(),
  probeGroup: z.string().trim().max(80).optional(),
});
export const configureRelayChannelProbeTargetsBodySchema = z
  .object({
    sourceChannelId: z.string().trim().min(1).optional(),
    overwriteExisting: z.boolean().optional(),
    targets: z.array(targetConfigurationSchema).min(1).max(100),
  })
  .refine(
    (value) =>
      new Set(value.targets.map((target) => `${target.channelId}:${target.memberChannelId ?? ""}`)).size ===
      value.targets.length,
    "Duplicate probe targets are not allowed",
  );
export const bindRelayChannelProbeAccountsBodySchema = z
  .object({
    targets: z
      .array(probeTargetSchema.extend({ accountId: z.string().trim().min(1).nullable() }))
      .min(1)
      .max(100),
  })
  .refine(
    (value) =>
      new Set(value.targets.map((target) => JSON.stringify([target.channelId, target.memberChannelId ?? null])))
        .size === value.targets.length,
    "Duplicate binding targets are not allowed",
  );
export const saveRelayProbeConfigurationSchema = z
  .object({
    profile: upsertRelayChannelProbeProfileBodySchema,
    memberChannelId: z.string().trim().min(1).max(191).optional(),
    target: targetConfigurationSchema.omit({ channelId: true, memberChannelId: true }).optional(),
    accountId: z.string().trim().min(1).max(191).nullable().optional(),
    expectedProfileUpdatedAt: z.string().datetime().nullable(),
    expectedTargetUpdatedAt: z.string().datetime().nullable(),
  })
  .strict();
const probeAccountNameSchema = z.string().trim().min(1).max(100);
const probeAccountRevisionSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional();
const probeAccountAllowedOriginsSchema = z
  .array(
    z
      .string()
      .url()
      .max(1000)
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.protocol === "https:" && url.origin === value;
        } catch {
          return false;
        }
      }),
  )
  .max(5);

export const probeAccountStaticAccessTokenSchema = z
  .string()
  .trim()
  .min(1)
  .max(8000)
  .regex(/^[^\r\n]+$/);
const saveRelayProbeLoginAccountSchema = z
  .object({
    credentialSource: z.literal("login").optional(),
    staticAccessToken: z.never().optional(),
    name: probeAccountNameSchema,
    loginWorkflow: workflowStepSchema.pick({ method: true, url: true, headers: true, query: true, body: true }).extend({
      url: z.string().trim().max(1000),
    }),
    tokenPath: variablePathSchema,
    expiresPath: variablePathSchema.optional(),
    expiresMode: z.enum(["seconds", "iso", "unixSeconds", "unixMillis"]).optional(),
    fallbackTtlSeconds: z.number().int().min(60).max(86400),
    minLoginIntervalSeconds: z.number().int().min(1).max(86400),
    credentials: credentialMapSchema.optional(),
    expectedRevision: probeAccountRevisionSchema,
    retainedFields: z
      .array(z.array(z.string().min(1).max(100)).min(1).max(20))
      .max(200)
      .optional(),
    credentialUpdates: credentialMapSchema.optional(),
    sessionFields: z
      .array(
        z.object({
          name: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,49}$/),
          source: z.enum(["json", "header", "cookie"]),
          selector: variablePathSchema,
          required: z.boolean(),
        }),
      )
      .max(12)
      .optional(),
    tokenField: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,49}$/)
      .nullable()
      .optional(),
    refreshWorkflow: workflowStepSchema
      .pick({ method: true, url: true, headers: true, query: true, body: true })
      .extend({ url: z.string().trim().max(1000) })
      .nullable()
      .optional(),
    retainedRefreshFields: z
      .array(z.array(z.string().min(1).max(100)).min(1).max(20))
      .max(200)
      .optional(),
    refreshTtlSeconds: z.number().int().min(60).max(86400).optional(),
    sessionAllowedOrigins: probeAccountAllowedOriginsSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const fields = value.sessionFields ?? [];
    const refreshUrlRetained = value.retainedRefreshFields?.some((path) => path.length === 1 && path[0] === "url");
    if (
      new Set(fields.map((field) => field.name)).size !== fields.length ||
      (value.tokenField && !fields.some((field) => field.name === value.tokenField)) ||
      (value.refreshWorkflow &&
        !refreshUrlRetained &&
        !z.string().url().safeParse(value.refreshWorkflow.url).success) ||
      (refreshUrlRetained && (!value.expectedRevision || value.refreshWorkflow?.url !== "")) ||
      (value.retainedRefreshFields?.length && !value.expectedRevision)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid session field configuration",
        params: { messageKey: "relayChannelProbe.accountSessionConfigurationInvalid" },
      });
    const retainedUrl = value.retainedFields?.some((path) => path.length === 1 && path[0] === "url");
    if (
      (!retainedUrl && !z.string().url().safeParse(value.loginWorkflow.url).success) ||
      (retainedUrl && value.loginWorkflow.url !== "") ||
      ((value.retainedFields?.length || value.credentialUpdates) && !value.expectedRevision) ||
      (value.credentials && value.credentialUpdates)
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid account edit configuration",
        params: { messageKey: "relayChannelProbe.accountEditConfigurationInvalid" },
      });
  })
  .refine(
    (value) => Boolean(value.expiresPath) === Boolean(value.expiresMode),
    "expiresPath and expiresMode must be configured together",
  );
const saveRelayProbeStaticAccountSchema = z
  .object({
    credentialSource: z.literal("static"),
    name: probeAccountNameSchema,
    expectedRevision: probeAccountRevisionSchema,
    staticAccessToken: probeAccountStaticAccessTokenSchema.optional(),
    sessionAllowedOrigins: probeAccountAllowedOriginsSchema.min(1),
  })
  .strict();
export const saveRelayChannelProbeAccountBodySchema = z.union([
  saveRelayProbeLoginAccountSchema,
  saveRelayProbeStaticAccountSchema,
]);
export const relayChannelProbeAccountParamsSchema = z.object({ accountId: z.string().trim().min(1) });
export const relayChannelProbeAccountsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  search: z.string().trim().max(100).optional(),
});
