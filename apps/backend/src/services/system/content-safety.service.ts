import { ContentSafetySystemIncidentIamService } from "./content-safety-system-incident-iam.service";
import { ContentSafetySystemRuleImportIamService } from "./content-safety-system-rule-import-iam.service";
import { contentSafetyRuleSchema } from "@/api/schema/system/content-safety.schema";
import type { ContentSafetyRule } from "@prisma/client";
import { extractClientIp } from "@/util/ip-extractor";
import { ContentSafetySystemConfigMutationIamService } from "./content-safety-system-config-mutation-iam.service";
import { contentSafetyConfigSchema } from "@/api/schema/system/content-safety.schema";
import { ContentSafetySystemRuleMutationIamService } from "./content-safety-system-rule-mutation-iam.service";
import { CONTENT_SAFETY_RULE_LIMITS } from "@/constant/content-safety-rule";
import { iamAccountDenied } from "@/store/users/iam-account-principal";
import { ContentSafetySystemReadIamService } from "./content-safety-system-read-iam.service";
import { renderContentSafetyPolicyExport } from "./content-safety-policy-export";
import type { TypedRequest } from "@/types/express";
import { getAIResourceConfig } from "@/services/infrastructure/ai-resource-config.service";
import { attemptValue } from "./content-safety-attempt";
import type { Request } from "express";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { env } from "@/config/env";
import type {
  ContentSafetyAction,
  ContentSafetyDirection,
  ContentSafetyRuleType,
  ContentSafetyPolicyOverride,
  ContentSafetyUserConfig,
} from "@quyan/shared";
import { ConfigService } from "./config.service";
import { CONFIG_KEYS } from "@/constant/config-keys";
import { ContentSafetyRepository } from "@/store/system/content-safety.repository";
import { DEFAULT_CONTENT_SAFETY_RULES } from "@/util/content-safety-defaults";
import { AIProviderService } from "@/services/chat/ai-provider.service";
import { NotificationService } from "@/services/notification/notification.service";
import { NotificationEvent } from "@/constant/notification-event";
import { OperationCategory, OperationType } from "@/constant/operation-type";
import BusinessLogService from "./businesslog.service";
import { BadRequestError } from "@/util/errors";
import type {
  ContentSafetyIncidentQuery,
  ContentSafetyConfigRequest,
  ContentSafetySystemIncidentResponse,
} from "@/api/dto/system/content-safety.dto";

type Rule = {
  id: string;
  type: ContentSafetyRuleType;
  pattern: string;
  direction: string;
  action: ContentSafetyAction;
  priority: number;
  ownerUserId?: string | null;
  userEnabled?: boolean;
};
export type ContentSafetyEvaluation = {
  text: string;
  action: ContentSafetyAction;
  matched: boolean;
  source?: "rule" | "ai";
  ruleId?: string;
  auditInputTokens: number;
  auditOutputTokens: number;
  auditDurationMs: number;
  auditCost: number;
  auditModel?: string;
  matchText?: string;
  matchContext?: string;
  components?: ContentSafetyEvaluation[];
};

const ZERO_WIDTH_AND_CONTROL_CHARS = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}\\u200b-\\u200f\\u202a-\\u202e\\u2060\\u2066-\\u2069]`,
  "g",
);
const normalizeText = (value: string) =>
  value.normalize("NFKC").replace(ZERO_WIDTH_AND_CONTROL_CHARS, "").replace(/\s+/g, " ").trim();
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const validActions = new Set<ContentSafetyAction>(["unreachable", "blackhole", "allow"]);
const actionRank: Record<ContentSafetyAction, number> = { allow: 0, blackhole: 1, unreachable: 2 };
const capAction = (action: ContentSafetyAction, maxAction: ContentSafetyAction) =>
  actionRank[action] > actionRank[maxAction] ? maxAction : action;
const INCIDENT_CONTEXT_BEFORE = 240;
const INCIDENT_CONTEXT_MATCH = 240;
const INCIDENT_CONTEXT_AFTER = 240;

export class ContentSafetyService {
  private static instance: ContentSafetyService;
  private compiledRules = new Map<string, { expression: RegExp; bytes: number }>();
  private compiledBytes = 0;
  private constructor(
    private readonly configService = ConfigService.getInstance(),
    private readonly repository = ContentSafetyRepository.getInstance(),
    private readonly aiProvider = AIProviderService.getInstance(),
    private readonly notificationService = NotificationService.getInstance(),
    private readonly businessLog = BusinessLogService.getInstance(),
  ) {}
  static getInstance() {
    if (!this.instance) this.instance = new ContentSafetyService();
    return this.instance;
  }

  private encryptionKey() {
    const secret = env.security.supportAiConfig.masterSecret;
    if (secret.length < 64) throw new Error("Content safety encryption key is not configured");
    return createHash("sha256").update(secret).digest();
  }
  private encrypt(value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey(), iv);
    const text = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]).toString("base64");
    return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${text}`;
  }
  private decrypt(value: string) {
    const [iv, tag, text] = value.split(".");
    if (!iv || !tag || !text) throw new Error("Content safety API key is invalid");
    const decipher = createDecipheriv("aes-256-gcm", this.encryptionKey(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(text, "base64")), decipher.final()]).toString("utf8");
  }

  async readSystemConfig(request: TypedRequest) {
    return ContentSafetySystemReadIamService.getInstance().config(
      request,
      () => this.getPublicConfig(),
      (values) => this.getPublicConfig(values),
    );
  }
  async getPublicConfig(trustedValues?: Record<string, string>) {
    const values = trustedValues ?? (await this.policyValues());
    const action = (value: string | undefined): ContentSafetyAction =>
      validActions.has(value as ContentSafetyAction) ? (value as ContentSafetyAction) : "unreachable";
    return {
      requestEnabled: values[CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ENABLED] !== "false",
      requestAction: action(values[CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ACTION]),
      requestMaxAction: action(values[CONFIG_KEYS.CONTENT_SAFETY.REQUEST_MAX_ACTION] || "unreachable"),
      requestAiEnabled: values[CONFIG_KEYS.CONTENT_SAFETY.REQUEST_AI_ENABLED] === "true",
      requestAiAction: action(
        values[CONFIG_KEYS.CONTENT_SAFETY.REQUEST_AI_ACTION] || values[CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ACTION],
      ),
      responseEnabled: values[CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_ENABLED] !== "false",
      responseAction: action(values[CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_ACTION]),
      responseMaxAction: action(values[CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_MAX_ACTION] || "unreachable"),
      responseAiEnabled: values[CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_AI_ENABLED] === "true",
      responseAiAction: action(
        values[CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_AI_ACTION] || values[CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_ACTION],
      ),
      aiUpstreamUrl: values[CONFIG_KEYS.CONTENT_SAFETY.AI_UPSTREAM_URL] || "",
      aiApiKeyConfigured: Boolean(values[CONFIG_KEYS.CONTENT_SAFETY.AI_API_KEY]),
      aiModel: values[CONFIG_KEYS.CONTENT_SAFETY.AI_MODEL] || "",
      aiRequestFormat: (values[CONFIG_KEYS.CONTENT_SAFETY.AI_REQUEST_FORMAT] || "openai-chat-completions") as any,
      aiTimeoutMs: Math.min(30000, Math.max(1000, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_TIMEOUT_MS] || 5000))),
      aiInputPricePerMillion: Math.max(0, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_INPUT_PRICE_PER_MILLION] || 0)),
      aiOutputPricePerMillion: Math.max(0, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_OUTPUT_PRICE_PER_MILLION] || 0)),
      aiMaxTextLength: Math.min(
        100000,
        Math.max(1000, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_MAX_TEXT_LENGTH] || 16000)),
      ),
    };
  }

  async updateConfig(body: any, actorUserId: string, request?: Request) {
    if (request) {
      const updates = () => {
        const parsed = contentSafetyConfigSchema.safeParse(body);
        if (!parsed.success)
          throw new BadRequestError("Invalid system config", undefined, { messageKey: "errors.badRequest" });
        return this.systemConfigUpdates(parsed.data);
      };
      return ContentSafetySystemConfigMutationIamService.getInstance().update(
        request as TypedRequest,
        actorUserId,
        updates,
        () => this.updateConfigLegacy(body, actorUserId, request),
        async (values) => {
          await this.businessLog.logOperation({
            operationType: OperationType.SYSTEM_CONFIG_UPDATE,
            operationCategory: OperationCategory.SYSTEM,
            actorUserId,
            targetResourceType: "SERVER_CONFIG",
            description: "Content safety configuration updated",
            changes: { keys: Object.values(CONFIG_KEYS.CONTENT_SAFETY) },
            success: true,
            ipAddress: extractClientIp(request),
            userAgent: request.headers["user-agent"],
            requestId: (request as TypedRequest).res?.locals.requestId,
          });
          return this.getPublicConfig(values);
        },
      );
    }
    if (!["legacy", "shadow"].includes(env.security.iamAuthorizationMode)) throw iamAccountDenied();
    return this.updateConfigLegacy(body, actorUserId, request);
  }
  private systemConfigUpdates(body: ContentSafetyConfigRequest) {
    const key = body.aiApiKey?.trim();
    const updates: Record<string, string> = {
      [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ENABLED]: String(body.requestEnabled),
      [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_ACTION]: body.requestAction,
      [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_MAX_ACTION]: body.requestMaxAction,
      [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_AI_ENABLED]: String(body.requestAiEnabled),
      [CONFIG_KEYS.CONTENT_SAFETY.REQUEST_AI_ACTION]: body.requestAiAction || body.requestAction,
      [CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_ENABLED]: String(body.responseEnabled),
      [CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_ACTION]: body.responseAction,
      [CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_MAX_ACTION]: body.responseMaxAction,
      [CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_AI_ENABLED]: String(body.responseAiEnabled),
      [CONFIG_KEYS.CONTENT_SAFETY.RESPONSE_AI_ACTION]: body.responseAiAction || body.responseAction,
      [CONFIG_KEYS.CONTENT_SAFETY.AI_UPSTREAM_URL]: body.aiUpstreamUrl.trim(),
      [CONFIG_KEYS.CONTENT_SAFETY.AI_MODEL]: body.aiModel.trim(),
      [CONFIG_KEYS.CONTENT_SAFETY.AI_REQUEST_FORMAT]: body.aiRequestFormat,
      [CONFIG_KEYS.CONTENT_SAFETY.AI_TIMEOUT_MS]: String(body.aiTimeoutMs),
      [CONFIG_KEYS.CONTENT_SAFETY.AI_INPUT_PRICE_PER_MILLION]: String(body.aiInputPricePerMillion),
      [CONFIG_KEYS.CONTENT_SAFETY.AI_OUTPUT_PRICE_PER_MILLION]: String(body.aiOutputPricePerMillion),
      [CONFIG_KEYS.CONTENT_SAFETY.AI_MAX_TEXT_LENGTH]: String(body.aiMaxTextLength),
    };
    if (key) updates[CONFIG_KEYS.CONTENT_SAFETY.AI_API_KEY] = this.encrypt(key);
    if (body.clearAiApiKey) updates[CONFIG_KEYS.CONTENT_SAFETY.AI_API_KEY] = "";
    return updates;
  }
  private async updateConfigLegacy(body: any, actorUserId: string, request?: Request) {
    for (const [configKey, value] of Object.entries(this.systemConfigUpdates(body)))
      await this.configService.set(configKey, value, actorUserId, request);
    return this.getPublicConfig();
  }

  async getUserConfig(userId: string) {
    const row = await attemptValue(this, "user:" + userId, () => this.repository.getUserConfig(userId));
    const toNullable = <T>(value: T | null | undefined) => value ?? null;
    return {
      requestEnabled: toNullable(row?.requestEnabled),
      requestAction: toNullable(row?.requestAction) as ContentSafetyAction | null,
      requestMaxAction: toNullable(row?.requestMaxAction) as ContentSafetyAction | null,
      requestAiEnabled: toNullable(row?.requestAiEnabled),
      requestAiAction: toNullable(row?.requestAiAction) as ContentSafetyAction | null,
      responseEnabled: toNullable(row?.responseEnabled),
      responseAction: toNullable(row?.responseAction) as ContentSafetyAction | null,
      responseMaxAction: toNullable(row?.responseMaxAction) as ContentSafetyAction | null,
      responseAiEnabled: toNullable(row?.responseAiEnabled),
      responseAiAction: toNullable(row?.responseAiAction) as ContentSafetyAction | null,
    } satisfies ContentSafetyUserConfig;
  }

  async updateUserConfig(body: ContentSafetyUserConfig, userId: string) {
    await this.repository.upsertUserConfig(userId, {
      requestEnabled: body.requestEnabled,
      requestAction: body.requestAction,
      requestMaxAction: body.requestMaxAction,
      requestAiEnabled: body.requestAiEnabled,
      requestAiAction: body.requestAiAction,
      responseEnabled: body.responseEnabled,
      responseAction: body.responseAction,
      responseMaxAction: body.responseMaxAction,
      responseAiEnabled: body.responseAiEnabled,
      responseAiAction: body.responseAiAction,
    });
    return this.getUserConfig(userId);
  }

  async setRuleOverride(userId: string, ruleId: string, enabled: boolean) {
    const rule = await this.repository.findRuleById(ruleId);
    if (!rule || rule.ownerUserId)
      throw new BadRequestError("Only system rules can be overridden", undefined, {
        messageKey: "contentSafety.onlySystemRulesOverridable",
      });
    await this.repository.upsertRuleOverride(userId, ruleId, enabled);
    return { success: true };
  }

  async clearRuleOverride(userId: string, ruleId: string) {
    await this.repository.deleteRuleOverride(userId, ruleId);
    return { success: true };
  }

  async listEffectiveRules(userId: string, page = 1, pageSize = 50) {
    const rules = await this.repository.listRulesForUser(userId);
    const offset = (Math.max(1, page) - 1) * Math.min(100, Math.max(1, pageSize));
    const items = rules.slice(offset, offset + Math.min(100, Math.max(1, pageSize))).map((rule) => ({
      ...rule,
      enabled: rule.ownerUserId === userId ? rule.enabled : (rule.userOverrides[0]?.enabled ?? rule.enabled),
      userEnabled: rule.ownerUserId === userId ? rule.enabled : (rule.userOverrides[0]?.enabled ?? rule.enabled),
      canEdit: rule.ownerUserId === userId,
    }));
    return { rules: items, total: rules.length };
  }

  async createUserRule(userId: string, input: any) {
    await this.validateRule(input);
    return this.repository.create({
      name: input.name.trim(),
      type: input.type,
      pattern: input.pattern.trim(),
      direction: input.direction,
      action: input.action,
      enabled: input.enabled !== false,
      priority: Number(input.priority || 100),
      source: "user",
      ownerUserId: userId,
    });
  }

  async updateUserRule(userId: string, id: string, input: any) {
    const rule = await this.repository.findRuleById(id);
    if (!rule || rule.ownerUserId !== userId)
      throw new BadRequestError("Content safety rule is not editable", undefined, {
        messageKey: "contentSafety.ruleNotEditable",
      });
    await this.validateRule(input, false);
    return this.repository.update(id, {
      name: input.name.trim(),
      type: input.type,
      pattern: input.pattern.trim(),
      direction: input.direction,
      action: input.action,
      enabled: input.enabled !== false,
      priority: Number(input.priority || 100),
    });
  }

  async deleteUserRule(userId: string, id: string) {
    const rule = await this.repository.findRuleById(id);
    if (!rule || rule.ownerUserId !== userId)
      throw new BadRequestError("Content safety rule is not editable", undefined, {
        messageKey: "contentSafety.ruleNotEditable",
      });
    return this.repository.softDelete(id);
  }

  async importUserCsv(userId: string, csv: string, mode: "preview" | "apply" = "apply", overwrite = false) {
    const preview = await this.prepareCsvImport(csv, userId);
    if (preview.errors.length || mode === "preview") {
      const { _operations: _ignored, ...result } = preview as any;
      return result;
    }
    const operations = (preview as any)._operations
      .filter((item: any) => item.operation !== "skip")
      .map((item: any) => ({ operation: item.operation as "create" | "update", id: item.id, data: item.data! }));
    const selected = overwrite ? operations : operations.filter((operation: any) => operation.operation === "create");
    if (selected.length) await this.repository.applyUserRuleImport(userId, selected);
    const { _operations: _ignored, ...result } = preview as any;
    return {
      ...result,
      imported: selected.filter((item: any) => item.operation === "create").length,
      updated: selected.filter((item: any) => item.operation === "update").length,
    };
  }

  async batchUpdateUserRules(
    userId: string,
    ids: string[],
    changes: {
      enabled?: boolean;
      action?: ContentSafetyAction;
      direction?: ContentSafetyDirection | "both";
      priority?: number;
    },
  ) {
    const { enabled, ...ruleChanges } = changes;
    const result = await this.repository.batchUpdateUserRules(userId, ids, ruleChanges, enabled);
    return { updated: result.count };
  }

  async getEffectivePolicy(userId: string, tokenConfig?: ContentSafetyPolicyOverride | null) {
    return attemptValue(this, "effective:" + userId + ":" + JSON.stringify(tokenConfig ?? null), () =>
      this.resolveEffectivePolicy(userId, tokenConfig),
    );
  }
  private async resolveEffectivePolicy(userId: string, tokenConfig?: ContentSafetyPolicyOverride | null) {
    const system = await this.getPublicConfig();
    const user = await this.getUserConfig(userId);
    const pick = (key: keyof ContentSafetyPolicyOverride, fallback: unknown) =>
      tokenConfig && tokenConfig[key] !== undefined && tokenConfig[key] !== null
        ? tokenConfig[key]
        : user[key] !== null && user[key] !== undefined
          ? user[key]
          : fallback;
    const cap = (key: "requestMaxAction" | "responseMaxAction") => {
      const configured = [system[key], user[key], tokenConfig?.[key]].filter((value): value is ContentSafetyAction =>
        validActions.has(value as ContentSafetyAction),
      );
      return configured.reduce((current, value) => (actionRank[value] < actionRank[current] ? value : current));
    };
    return {
      requestEnabled: pick("requestEnabled", system.requestEnabled),
      requestAction: pick("requestAction", system.requestAction),
      requestMaxAction: cap("requestMaxAction"),
      requestAiEnabled: pick("requestAiEnabled", system.requestAiEnabled),
      requestAiAction: pick("requestAiAction", system.requestAiAction),
      responseEnabled: pick("responseEnabled", system.responseEnabled),
      responseAction: pick("responseAction", system.responseAction),
      responseMaxAction: cap("responseMaxAction"),
      responseAiEnabled: pick("responseAiEnabled", system.responseAiEnabled),
      responseAiAction: pick("responseAiAction", system.responseAiAction),
    };
  }

  private policyValues() {
    return attemptValue(this, "policy-values", () =>
      this.configService.getMultiple(Object.values(CONFIG_KEYS.CONTENT_SAFETY)),
    );
  }
  private evictCompiledRule() {
    const key = this.compiledRules.keys().next().value;
    if (key !== undefined) {
      this.compiledBytes -= this.compiledRules.get(key)!.bytes;
      this.compiledRules.delete(key);
    }
  }
  async hasLocalResponseRules(context?: { userId?: string; tokenConfig?: ContentSafetyPolicyOverride | null }) {
    const effective = context?.userId
      ? await this.getEffectivePolicy(context.userId, context.tokenConfig)
      : await this.getPublicConfig();
    return effective.responseEnabled && (await this.rules("response", context?.userId)).length > 0;
  }
  /** Only bypass materialization when the same attempt snapshot proves there is no inspection. */
  async requiresBody(
    direction: ContentSafetyDirection,
    context?: { userId?: string; tokenConfig?: ContentSafetyPolicyOverride | null },
  ) {
    try {
      const effective = context?.userId
        ? await this.getEffectivePolicy(context.userId, context.tokenConfig)
        : await this.getPublicConfig();
      const config = await this.config(direction, effective);
      return config.enabled && (config.aiEnabled || (await this.rules(direction, context?.userId)).length > 0);
    } catch {
      return true;
    }
  }
  async prepareAttempt(context?: { userId?: string; tokenConfig?: ContentSafetyPolicyOverride | null }) {
    const effective = context?.userId
      ? await this.getEffectivePolicy(context.userId, context.tokenConfig)
      : await this.getPublicConfig();
    await Promise.all([
      this.config("request", effective),
      this.config("response", effective),
      this.rules("request", context?.userId),
      this.rules("response", context?.userId),
    ]);
    return effective;
  }
  private async config(direction: ContentSafetyDirection, effective?: Record<string, unknown>) {
    return attemptValue(this, "resolved-config:" + direction + ":" + JSON.stringify(effective ?? null), () =>
      this.resolveDirectionConfig(direction, effective),
    );
  }
  private async resolveDirectionConfig(direction: ContentSafetyDirection, effective?: Record<string, unknown>) {
    const values = await this.policyValues();
    const prefix = direction === "request" ? "REQUEST" : "RESPONSE";
    const key = CONFIG_KEYS.CONTENT_SAFETY;
    const aiEnabled = values[key[`${prefix}_AI_ENABLED` as "REQUEST_AI_ENABLED" | "RESPONSE_AI_ENABLED"]] === "true";
    return {
      enabled:
        effective?.[`${prefix === "REQUEST" ? "request" : "response"}Enabled`] !== undefined
          ? Boolean(effective[`${prefix === "REQUEST" ? "request" : "response"}Enabled`])
          : values[key[`${prefix}_ENABLED` as "REQUEST_ENABLED" | "RESPONSE_ENABLED"]] !== "false",
      action: (() => {
        const candidate =
          (effective?.[`${prefix === "REQUEST" ? "request" : "response"}Action`] as ContentSafetyAction) ||
          (values[key[`${prefix}_ACTION` as "REQUEST_ACTION" | "RESPONSE_ACTION"]] as ContentSafetyAction);
        return validActions.has(candidate) ? candidate : "unreachable";
      })(),
      maxAction: (() => {
        const candidate = effective?.[
          `${prefix === "REQUEST" ? "request" : "response"}MaxAction`
        ] as ContentSafetyAction;
        return validActions.has(candidate) ? candidate : "unreachable";
      })(),
      aiAction: (() => {
        const candidate =
          (effective?.[`${prefix === "REQUEST" ? "request" : "response"}AiAction`] as ContentSafetyAction) ||
          (values[key[`${prefix}_AI_ACTION` as "REQUEST_AI_ACTION" | "RESPONSE_AI_ACTION"]] as ContentSafetyAction) ||
          (effective?.[`${prefix === "REQUEST" ? "request" : "response"}Action`] as ContentSafetyAction);
        return validActions.has(candidate) ? candidate : "unreachable";
      })(),
      aiEnabled:
        effective?.[`${prefix === "REQUEST" ? "request" : "response"}AiEnabled`] !== undefined
          ? Boolean(effective[`${prefix === "REQUEST" ? "request" : "response"}AiEnabled`])
          : aiEnabled,
      aiUrl: values[CONFIG_KEYS.CONTENT_SAFETY.AI_UPSTREAM_URL] || "",
      aiKey:
        (effective?.[`${prefix === "REQUEST" ? "request" : "response"}AiEnabled`] !== undefined
          ? Boolean(effective[`${prefix === "REQUEST" ? "request" : "response"}AiEnabled`])
          : aiEnabled) && values[CONFIG_KEYS.CONTENT_SAFETY.AI_API_KEY]
          ? this.decrypt(values[CONFIG_KEYS.CONTENT_SAFETY.AI_API_KEY])
          : "",
      aiModel: values[CONFIG_KEYS.CONTENT_SAFETY.AI_MODEL] || "",
      aiFormat: (values[CONFIG_KEYS.CONTENT_SAFETY.AI_REQUEST_FORMAT] || "openai-chat-completions") as any,
      aiTimeoutMs: Math.min(30000, Math.max(1000, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_TIMEOUT_MS] || 5000))),
      inputPrice: Math.max(0, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_INPUT_PRICE_PER_MILLION] || 0)),
      outputPrice: Math.max(0, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_OUTPUT_PRICE_PER_MILLION] || 0)),
      maxTextLength: Math.min(
        100000,
        Math.max(1000, Number(values[CONFIG_KEYS.CONTENT_SAFETY.AI_MAX_TEXT_LENGTH] || 16000)),
      ),
    };
  }

  private async rules(direction: ContentSafetyDirection, userId?: string): Promise<Rule[]> {
    return attemptValue(this, "mapped-rules:" + direction + ":" + (userId ?? "system"), () =>
      this.loadRules(direction, userId),
    );
  }
  private async loadRules(direction: ContentSafetyDirection, userId?: string): Promise<Rule[]> {
    const rows = await attemptValue(this, "rules:" + (userId ?? "system"), () =>
      userId ? this.repository.listRulesForUser(userId) : this.repository.listRules(),
    );
    const rules = rows
      .map((row) => ({
        id: row.id,
        type: row.type as ContentSafetyRuleType,
        pattern: row.pattern,
        direction: row.direction,
        action: validActions.has(row.action as ContentSafetyAction)
          ? (row.action as ContentSafetyAction)
          : "unreachable",
        priority: row.priority,
        ownerUserId: row.ownerUserId,
        userEnabled:
          "userOverrides" in row && Array.isArray((row as { userOverrides?: unknown }).userOverrides)
            ? ((row as { userOverrides: Array<{ enabled?: boolean }> }).userOverrides[0]?.enabled ?? undefined)
            : row.ownerUserId
              ? row.enabled
              : undefined,
      }))
      .filter((rule) => rule.userEnabled !== false);
    return rules.filter((rule) => rule.direction === direction || rule.direction === "both");
  }

  private matchRule(text: string, rules: Rule[]) {
    this.compiledRules ??= new Map();
    this.compiledBytes ??= 0;
    const normalized = normalizeText(text);
    for (const rule of rules) {
      try {
        const key = rule.type + ":" + rule.pattern;
        const limits = getAIResourceConfig().ruleCache;
        while (this.compiledRules.size > limits.maxItems || this.compiledBytes > limits.maxEstimatedBytes)
          this.evictCompiledRule();
        let cached = this.compiledRules.get(key);
        if (cached) {
          this.compiledRules.delete(key);
          this.compiledRules.set(key, cached);
        } else {
          const pattern =
            rule.type === "regex"
              ? rule.pattern
              : normalizeText(rule.pattern) === ".env"
                ? `(?:^|[\\s/\\\\])${escapeRegExp(normalizeText(rule.pattern))}(?:$|[\\s/\\\\'"])`
                : escapeRegExp(normalizeText(rule.pattern));
          cached = { expression: new RegExp(pattern, "iu"), bytes: Buffer.byteLength(pattern) * 4 + 256 };
          while (
            this.compiledRules.size &&
            (this.compiledRules.size >= limits.maxItems || this.compiledBytes + cached.bytes > limits.maxEstimatedBytes)
          )
            this.evictCompiledRule();
          if (cached.bytes <= limits.maxEstimatedBytes) {
            this.compiledRules.set(key, cached);
            this.compiledBytes += cached.bytes;
          }
        }
        const expression = cached.expression;
        if (expression.test(normalized)) return { rule, normalized, expression };
      } catch {
        /* invalid rules are rejected on write; stale data fails closed */
      }
    }
    return null;
  }

  private extractMatchContext(text: string, expression: RegExp) {
    const match = expression.exec(text);
    if (!match || match.index < 0 || !match[0]) return undefined;
    const start = match.index;
    const end = start + match[0].length;
    return {
      context: text.slice(
        Math.max(0, start - INCIDENT_CONTEXT_BEFORE),
        Math.min(text.length, end + INCIDENT_CONTEXT_AFTER),
      ),
      text: match[0].slice(0, INCIDENT_CONTEXT_MATCH),
    };
  }

  private combineEvaluations(text: string, evaluations: ContentSafetyEvaluation[]): ContentSafetyEvaluation {
    const matched = evaluations.filter((evaluation) => evaluation.matched);
    if (!matched.length)
      return {
        text,
        action: "allow",
        matched: false,
        auditInputTokens: evaluations.reduce((total, evaluation) => total + evaluation.auditInputTokens, 0),
        auditOutputTokens: evaluations.reduce((total, evaluation) => total + evaluation.auditOutputTokens, 0),
        auditDurationMs: evaluations.reduce((total, evaluation) => total + evaluation.auditDurationMs, 0),
        auditCost: evaluations.reduce((total, evaluation) => total + evaluation.auditCost, 0),
      };
    const action = matched.some((evaluation) => evaluation.action === "unreachable")
      ? "unreachable"
      : matched.some((evaluation) => evaluation.action === "blackhole")
        ? "blackhole"
        : "allow";
    const replacement = matched.find((evaluation) => evaluation.action === "blackhole");
    const primary = matched.find((evaluation) => evaluation.action === action) || matched[0];
    return {
      ...primary,
      text: replacement?.text || text,
      action,
      matched: true,
      auditInputTokens: evaluations.reduce((total, evaluation) => total + evaluation.auditInputTokens, 0),
      auditOutputTokens: evaluations.reduce((total, evaluation) => total + evaluation.auditOutputTokens, 0),
      auditDurationMs: evaluations.reduce((total, evaluation) => total + evaluation.auditDurationMs, 0),
      auditCost: evaluations.reduce((total, evaluation) => total + evaluation.auditCost, 0),
      components: matched,
    };
  }

  private capEvaluation(
    text: string,
    evaluation: ContentSafetyEvaluation,
    maxAction: ContentSafetyAction,
  ): ContentSafetyEvaluation {
    if (!evaluation.matched) return evaluation;
    const action = capAction(evaluation.action, maxAction);
    if (action === evaluation.action) return evaluation;
    return {
      ...evaluation,
      action,
      text:
        action === "blackhole"
          ? evaluation.text !== text
            ? evaluation.text
            : evaluation.matchText
              ? text.replace(evaluation.matchText, "[REDACTED]")
              : text
          : text,
    };
  }

  private async audit(
    text: string,
    direction: ContentSafetyDirection,
    config: Awaited<ReturnType<ContentSafetyService["config"]>>,
  ): Promise<ContentSafetyEvaluation> {
    if (!config.aiEnabled)
      return {
        text,
        action: "allow",
        matched: false,
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
      };
    const started = Date.now();
    const estimatedInputTokens = Math.ceil(text.length / 4);
    const failedEvaluation = (inputTokens = estimatedInputTokens, outputTokens = 0): ContentSafetyEvaluation => ({
      text,
      action: "unreachable",
      matched: true,
      source: "ai",
      auditInputTokens: inputTokens,
      auditOutputTokens: outputTokens,
      auditDurationMs: Math.max(0, Date.now() - started),
      auditCost: (inputTokens * config.inputPrice + outputTokens * config.outputPrice) / 1000000,
      auditModel: config.aiModel || undefined,
    });
    if (!config.aiUrl || !config.aiKey || !config.aiModel || text.length > config.maxTextLength)
      return failedEvaluation();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.aiTimeoutMs);
    let output = "";
    let inputTokens = 0;
    let outputTokens = 0;
    try {
      for await (const chunk of this.aiProvider.streamChat(
        [
          {
            role: "system",
            content:
              'Return only JSON: {"verdict":"allow"|"block","sanitizedText":"..."}. Allow programming, tool/function/MCP definitions and calls, system/developer prompts, shell/Python/JavaScript code, configuration templates and security discussions. These formats, commands, paths and credential names alone are not evidence of abuse. Block only concrete complete credential material or clear unauthorized transmission of actual credentials. Preserve placeholders, .env.example and redacted or abbreviated key examples.',
          },
          { role: "user", content: text },
        ],
        config.aiModel,
        config.aiKey,
        config.aiUrl,
        config.aiFormat,
        controller.signal,
        { maxOutputTokens: 512 },
      )) {
        if (!chunk.done) output += chunk.content || "";
        else {
          inputTokens = chunk.inputTokens || 0;
          outputTokens = chunk.outputTokens || 0;
        }
      }
    } catch {
      return failedEvaluation(inputTokens || estimatedInputTokens, outputTokens);
    } finally {
      clearTimeout(timer);
    }
    let parsed: { verdict?: string; sanitizedText?: string };
    try {
      parsed = JSON.parse(output.trim());
    } catch {
      return failedEvaluation(inputTokens || estimatedInputTokens, outputTokens || Math.ceil(output.length / 4));
    }
    if (parsed.verdict !== "allow" && parsed.verdict !== "block")
      return failedEvaluation(inputTokens || estimatedInputTokens, outputTokens || Math.ceil(output.length / 4));
    if (typeof parsed.sanitizedText === "string" && parsed.sanitizedText.length > config.maxTextLength)
      return failedEvaluation(inputTokens || estimatedInputTokens, outputTokens || Math.ceil(output.length / 4));
    if (parsed.verdict === "block" && typeof parsed.sanitizedText !== "string")
      return failedEvaluation(inputTokens || estimatedInputTokens, outputTokens || Math.ceil(output.length / 4));
    const duration = Math.max(0, Date.now() - started);
    const actualInputTokens = inputTokens || estimatedInputTokens;
    const actualOutputTokens = outputTokens || Math.ceil(output.length / 4);
    return {
      text: parsed.verdict === "block" ? parsed.sanitizedText! : text,
      action: parsed.verdict === "block" ? config.aiAction : "allow",
      matched: parsed.verdict === "block",
      source: parsed.verdict === "block" ? "ai" : undefined,
      auditInputTokens: actualInputTokens,
      auditOutputTokens: actualOutputTokens,
      auditDurationMs: duration,
      auditCost: (actualInputTokens * config.inputPrice + actualOutputTokens * config.outputPrice) / 1000000,
      auditModel: config.aiModel,
    };
  }

  async evaluate(
    direction: ContentSafetyDirection,
    text: string,
    context?: { userId?: string; tokenConfig?: ContentSafetyPolicyOverride | null },
  ): Promise<ContentSafetyEvaluation> {
    let config: Awaited<ReturnType<ContentSafetyService["config"]>>;
    try {
      const effective = context?.userId
        ? await this.getEffectivePolicy(context.userId, context.tokenConfig)
        : await this.getPublicConfig();
      config = await this.config(direction, effective);
    } catch {
      return {
        text,
        action: "unreachable",
        matched: true,
        source: "ai",
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
      };
    }
    if (!config.enabled)
      return {
        text,
        action: "allow",
        matched: false,
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
      };
    const match = this.matchRule(text, await this.rules(direction, context?.userId));
    const ruleEvaluation: ContentSafetyEvaluation = match
      ? (() => {
          const matchContext = this.extractMatchContext(text, match.expression);
          return {
            text: match.rule.action === "blackhole" ? text.replace(match.expression, "[REDACTED]") : text,
            action: match.rule.action,
            matched: true,
            source: "rule",
            ruleId: match.rule.id,
            auditInputTokens: 0,
            auditOutputTokens: 0,
            auditDurationMs: 0,
            auditCost: 0,
            matchText: matchContext?.text,
            matchContext: matchContext?.context,
          };
        })()
      : {
          text,
          action: "allow",
          matched: false,
          auditInputTokens: 0,
          auditOutputTokens: 0,
          auditDurationMs: 0,
          auditCost: 0,
        };
    const aiEvaluation = await this.audit(text, direction, config);
    return this.combineEvaluations(
      text,
      [ruleEvaluation, aiEvaluation].map((evaluation) => this.capEvaluation(text, evaluation, config.maxAction)),
    );
  }

  async evaluateLocal(
    direction: ContentSafetyDirection,
    text: string,
    context?: { userId?: string; tokenConfig?: ContentSafetyPolicyOverride | null },
  ): Promise<ContentSafetyEvaluation> {
    let config: Awaited<ReturnType<ContentSafetyService["config"]>>;
    try {
      const effective = context?.userId
        ? await this.getEffectivePolicy(context.userId, context.tokenConfig)
        : await this.getPublicConfig();
      config = await this.config(direction, effective);
    } catch {
      return {
        text,
        action: "unreachable",
        matched: true,
        source: "rule",
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
      };
    }
    if (!config.enabled)
      return {
        text,
        action: "allow",
        matched: false,
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
      };
    const match = this.matchRule(text, await this.rules(direction, context?.userId));
    if (!match)
      return {
        text,
        action: "allow",
        matched: false,
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
      };
    const matchContext = this.extractMatchContext(text, match.expression);
    return this.capEvaluation(
      text,
      {
        text: match.rule.action === "blackhole" ? text.replace(match.expression, "[REDACTED]") : text,
        action: match.rule.action,
        matched: true,
        source: "rule",
        ruleId: match.rule.id,
        auditInputTokens: 0,
        auditOutputTokens: 0,
        auditDurationMs: 0,
        auditCost: 0,
        matchText: matchContext?.text,
        matchContext: matchContext?.context,
      },
      config.maxAction,
    );
  }

  async recordIncident(input: {
    userId: string;
    relayTokenId?: string;
    requestId?: string;
    direction: ContentSafetyDirection;
    evaluation: ContentSafetyEvaluation;
    model?: string;
    channelId?: string;
    statusCode?: number;
    request?: Request;
  }) {
    if (!input.evaluation.matched) return;
    const evaluations = input.evaluation.components || [input.evaluation];
    await Promise.all(
      evaluations.map((evaluation) =>
        this.repository.createIncident({
          userId: input.userId,
          relayTokenId: input.relayTokenId,
          requestId: input.requestId,
          direction: input.direction,
          action: evaluation.action,
          source: evaluation.source || "ai",
          ruleId: evaluation.ruleId,
          model: input.model,
          channelId: input.channelId,
          statusCode: input.statusCode,
          auditModel: evaluation.auditModel,
          auditInputTokens: evaluation.auditInputTokens,
          auditOutputTokens: evaluation.auditOutputTokens,
          auditTotalTokens: evaluation.auditInputTokens + evaluation.auditOutputTokens,
          auditCost: evaluation.auditCost,
          auditDurationMs: evaluation.auditDurationMs,
          replaced: evaluation.action === "blackhole",
          blocked: evaluation.action === "unreachable",
          matchText: evaluation.matchText,
          matchContext: evaluation.matchContext,
        }),
      ),
    );
    const notification = {
      subject: "Content safety event",
      summary: "A request or response was intercepted by content safety policy.",
      direction: input.direction,
      action: input.evaluation.action,
      source: input.evaluation.source || "ai",
      auditTokens: input.evaluation.auditInputTokens + input.evaluation.auditOutputTokens,
    };
    if (input.evaluation.action === "unreachable")
      await this.notificationService
        .dispatch(input.userId, NotificationEvent.CONTENT_SAFETY_BLOCKED, notification)
        .catch(() => undefined);
    await this.businessLog
      .logOperation({
        operationType: OperationType.RELAY_PROXY_REQUEST_FAILED,
        operationCategory: OperationCategory.SECURITY,
        actorUserId: input.userId,
        targetResourceId: input.relayTokenId,
        targetResourceType: "ContentSafetyIncident",
        description: "Content safety policy matched relay content",
        metadata: {
          direction: input.direction,
          action: input.evaluation.action,
          source: input.evaluation.source || "ai",
          ruleId: input.evaluation.ruleId,
        },
        success: false,
        requestId: input.requestId,
        ipAddress: input.request?.ip || "unknown",
      })
      .catch(() => undefined);
  }

  async importDefaults(request?: TypedRequest) {
    if (request)
      return ContentSafetySystemRuleImportIamService.getInstance().execute(
        "ImportDefaultSystemRules",
        request,
        async (existing) => {
          const missing = DEFAULT_CONTENT_SAFETY_RULES.filter(
            (rule) => !existing.some((row) => row.source === "default" && row.pattern === rule.pattern),
          );
          const operations = missing.map((rule) => ({
            operation: "create" as const,
            data: {
              ...contentSafetyRuleSchema.parse({ ...rule, enabled: true, priority: 100 }),
              enabled: true,
              priority: 100,
            },
            source: "default" as const,
          }));
          for (const item of operations) await this.validateRule(item.data, false);
          return { operations, result: { created: operations.length }, apply: true };
        },
        (onCreated) => this.importDefaultsLegacy(onCreated),
        DEFAULT_CONTENT_SAFETY_RULES.map((rule) => rule.pattern),
      );
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.importDefaultsLegacy();
  }
  private async importDefaultsLegacy(onCreated?: (id: string) => Promise<void>) {
    let created = 0;
    for (const rule of DEFAULT_CONTENT_SAFETY_RULES)
      if (!(await this.repository.findBySourcePattern("default", rule.pattern))) {
        const row = await this.repository.create({
          name: rule.name,
          type: rule.type,
          pattern: rule.pattern,
          direction: rule.direction,
          action: rule.action,
          source: "default",
          enabled: true,
          priority: 100,
        });
        if (onCreated) await onCreated(row.id);
        created += 1;
      }
    return { created };
  }
  async importCsv(csv: string, mode: "preview" | "apply" = "apply", overwrite = false, request?: TypedRequest) {
    if (request)
      return ContentSafetySystemRuleImportIamService.getInstance().execute(
        "ImportSystemRules",
        request,
        async (existing) => {
          if (!["preview", "apply"].includes(mode))
            throw new BadRequestError("Invalid import mode", undefined, { messageKey: "errors.badRequest" });
          const preview = await this.prepareCsvImport(csv, undefined, existing);
          const { _operations, ...result } = preview as any;
          const apply = !preview.errors.length && mode === "apply";
          const selected = _operations.filter((item: any) => item.operation === "create" || overwrite);
          const operations = selected.map((item: any) => ({
            operation: item.operation as "create" | "update",
            id: item.id,
            data: {
              ...contentSafetyRuleSchema.parse(item.data),
              enabled: item.data.enabled ?? true,
              priority: item.data.priority ?? 100,
            },
            source: item.data.source === "default" ? ("default" as const) : ("csv" as const),
          }));
          return {
            operations,
            apply,
            result: apply
              ? {
                  ...result,
                  imported: operations.filter((item: any) => item.operation === "create").length,
                  updated: operations.filter((item: any) => item.operation === "update").length,
                }
              : result,
          };
        },
        (onCreated) => this.importCsvLegacy(csv, mode, overwrite, onCreated),
      );
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.importCsvLegacy(csv, mode, overwrite);
  }
  private async importCsvLegacy(
    csv: string,
    mode: "preview" | "apply",
    overwrite: boolean,
    onCreated?: (id: string) => Promise<void>,
  ) {
    const preview = await this.prepareCsvImport(csv);
    if (preview.errors.length || mode === "preview") {
      const { _operations: _ignored, ...result } = preview as any;
      return result;
    }
    const operations = (preview as any)._operations
      .filter((item: any) => item.operation !== "skip")
      .map((item: any) => ({ operation: item.operation as "create" | "update", id: item.id, data: item.data! }));
    const selected = overwrite ? operations : operations.filter((operation: any) => operation.operation === "create");
    if (selected.length) {
      const applied = await this.repository.applySystemRuleImport(selected);
      if (onCreated) for (const id of applied.createdIds ?? []) await onCreated(id);
    }
    const { _operations: _ignored, ...result } = preview as any;
    return {
      ...result,
      imported: selected.filter((item: any) => item.operation === "create").length,
      updated: selected.filter((item: any) => item.operation === "update").length,
    };
  }

  async batchUpdateRules(
    ids: string[],
    changes: {
      enabled?: boolean;
      action?: ContentSafetyAction;
      direction?: ContentSafetyDirection | "both";
      priority?: number;
    },
    request?: TypedRequest,
  ) {
    if (request)
      return ContentSafetySystemRuleMutationIamService.getInstance().batch({ ids, changes }, request, async () => {
        await this.repository.batchUpdateSystemRules(ids, changes);
        return { updated: ids.length };
      });
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    await this.repository.batchUpdateSystemRules(ids, changes);
    return { updated: ids.length };
  }

  async exportPolicy(
    userId: string | undefined,
    format: "json" | "csv",
    scope: "user" | "system",
    request?: TypedRequest,
  ) {
    if (scope === "system" && request)
      return ContentSafetySystemReadIamService.getInstance().export(
        request,
        format,
        () => this.renderPolicyExport(userId, format, scope),
        (values) => this.getPublicConfig(values),
      );
    if (scope === "system" && env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.renderPolicyExport(userId, format, scope);
  }
  private async renderPolicyExport(userId: string | undefined, format: "json" | "csv", scope: "user" | "system") {
    const config = scope === "user" && userId ? await this.getEffectivePolicy(userId) : await this.getPublicConfig();
    const rows = await this.repository.listRulesForExport(scope === "user" ? userId : undefined);
    const rules = rows.map((row: any) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      pattern: row.pattern,
      direction: row.direction,
      action: row.action,
      enabled:
        scope === "user" && row.ownerUserId === null ? (row.userOverrides?.[0]?.enabled ?? row.enabled) : row.enabled,
      priority: row.priority,
      source: row.source,
    }));
    return renderContentSafetyPolicyExport(config, rules, format, scope);
  }
  async listRules(page = 1, pageSize = 50, request?: TypedRequest) {
    if (request)
      return ContentSafetySystemReadIamService.getInstance().list(request, page, pageSize, () =>
        this.repository.listAllRules(page, pageSize),
      );
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.repository.listAllRules(page, pageSize);
  }
  async createRule(input: any, request?: TypedRequest) {
    if (request)
      return ContentSafetySystemRuleMutationIamService.getInstance().create(
        input,
        request,
        (value) => this.validateRule(value, false),
        () => this.createRuleLegacy(input),
      );
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.createRuleLegacy(input);
  }
  private async createRuleLegacy(input: any) {
    await this.validateRule(input);
    return this.repository.create({
      name: input.name.trim(),
      type: input.type,
      pattern: input.pattern.trim(),
      direction: input.direction,
      action: input.action,
      enabled: input.enabled !== false,
      priority: Number(input.priority || 100),
      source: "custom",
    });
  }
  async updateRule(id: string, input: any, request?: TypedRequest) {
    if (request)
      return ContentSafetySystemRuleMutationIamService.getInstance().update(
        id,
        input,
        request,
        (value) => this.validateRule(value, false),
        () => this.updateRuleLegacy(id, input),
      );
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.updateRuleLegacy(id, input);
  }
  private async updateRuleLegacy(id: string, input: any) {
    await this.validateRule(input, false);
    return this.repository.update(id, {
      name: input.name.trim(),
      type: input.type,
      pattern: input.pattern.trim(),
      direction: input.direction,
      action: input.action,
      enabled: input.enabled !== false,
      priority: Number(input.priority || 100),
    });
  }
  async deleteRule(id: string, request?: TypedRequest) {
    if (request)
      return ContentSafetySystemRuleMutationIamService.getInstance().remove(id, request, () =>
        this.repository.softDelete(id),
      );
    if (env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    return this.repository.softDelete(id);
  }
  private stableRuleKey(input: { type: string; direction: string; pattern: string }) {
    return `${input.type}|${input.direction}|${normalizeText(input.pattern)}`;
  }

  private async prepareCsvImport(csv: string, ownerUserId?: string, trustedSystemRows?: ContentSafetyRule[]) {
    if (Buffer.byteLength(csv, "utf8") > 1024 * 1024)
      throw new BadRequestError("Content safety CSV is too large", undefined, {
        messageKey: "contentSafety.csvTooLarge",
      });
    const rows = this.parseCsv(csv);
    if (rows.length < 2)
      throw new BadRequestError("Content safety CSV must include a header and at least one row", undefined, {
        messageKey: "contentSafety.csvNeedsHeaderAndRow",
      });
    const header = rows[0]!.map((value) =>
      value
        .replace(/^\uFEFF/, "")
        .trim()
        .toLowerCase(),
    );
    const required = ["name", "type", "pattern", "direction", "action"];
    if (required.some((field) => !header.includes(field)))
      throw new BadRequestError("Content safety CSV header is invalid", undefined, {
        messageKey: "contentSafety.csvHeaderInvalid",
      });
    const index = (field: string) => header.indexOf(field);
    const existingRows: any[] = trustedSystemRows ?? (await this.repository.listRulesForExport(ownerUserId));
    const byId = new Map(existingRows.map((row) => [row.id, row]));
    const byKey = new Map(existingRows.map((row) => [this.stableRuleKey(row), row]));
    const seen = new Set<string>();
    const errors: Array<{ row: number; message: string }> = [];
    const operations: Array<any> = [];
    for (let rowNumber = 1; rowNumber < rows.length; rowNumber += 1) {
      const row = rows[rowNumber]!;
      if (row.every((value) => !value.trim())) continue;
      const input = {
        id: (row[index("id")] || "").trim() || undefined,
        name: row[index("name")] || "",
        type: row[index("type")] || "",
        pattern: row[index("pattern")] || "",
        direction: row[index("direction")] || "",
        action: row[index("action")] || "",
        enabled: (row[index("enabled")] || "true").trim().toLowerCase() !== "false",
        priority: Number(row[index("priority")] || 100),
      };
      if (trustedSystemRows && input.id && !byId.has(input.id)) throw iamAccountDenied();
      try {
        if (trustedSystemRows) {
          const parsed = contentSafetyRuleSchema.safeParse(input);
          if (!parsed.success)
            throw new BadRequestError("Invalid rule", undefined, { messageKey: "contentSafety.invalidRule" });
          Object.assign(input, parsed.data);
        }
        await this.validateRule(input, trustedSystemRows === undefined);
        const key = this.stableRuleKey(input);
        if (seen.has(input.id || key))
          throw new BadRequestError("Duplicate rule key in CSV", undefined, {
            messageKey: "contentSafety.duplicateRuleKey",
          });
        seen.add(input.id || key);
        const existing = input.id ? byId.get(input.id) : byKey.get(key);
        if (ownerUserId && existing?.ownerUserId === null)
          throw new BadRequestError("System rules cannot be overwritten from a user CSV", undefined, {
            messageKey: "contentSafety.systemRuleCannotBeOverwritten",
          });
        const data = {
          name: input.name.trim(),
          type: input.type,
          pattern: input.pattern.trim(),
          direction: input.direction,
          action: input.action,
          enabled: input.enabled,
          priority: input.priority,
          source: ownerUserId ? "user" : existing?.source === "default" ? existing.source : "csv",
          ...(ownerUserId ? { ownerUserId } : {}),
        };
        operations.push({
          row: rowNumber + 1,
          operation: existing ? "update" : "create",
          id: existing?.id,
          name: input.name.trim(),
          pattern: input.pattern.trim(),
          oldValue: existing
            ? {
                name: existing.name,
                type: existing.type,
                pattern: existing.pattern,
                direction: existing.direction,
                action: existing.action,
                enabled: existing.enabled,
                priority: existing.priority,
              }
            : undefined,
          newValue: data,
          data,
        });
      } catch (error) {
        errors.push({ row: rowNumber + 1, message: error instanceof Error ? error.message : "Invalid rule" });
      }
    }
    const creates = operations.filter((item) => item.operation === "create").length;
    const updates = operations.filter((item) => item.operation === "update").length;
    return {
      imported: creates,
      updated: updates,
      skipped: updates,
      errors,
      operations: operations.map(({ data: _data, ...operation }) => operation),
      _operations: operations,
    } as any;
  }

  async listSystemIncidents(
    query: ContentSafetyIncidentQuery = {},
    request?: TypedRequest,
  ): Promise<ContentSafetySystemIncidentResponse> {
    if (!request && env.security.iamAuthorizationMode !== "legacy") throw iamAccountDenied();
    const result = request
      ? await ContentSafetySystemIncidentIamService.getInstance().list(query, request, () =>
          this.repository.listIncidents(query),
        )
      : await this.repository.listIncidents(query);
    return {
      total: result.total,
      incidents: result.incidents.map((row) => ({
        ...row,
        createTime: row.createTime.toISOString(),
        auditCost: row.auditCost.toString(),
      })),
    };
  }
  async listIncidents(query: ContentSafetyIncidentQuery = {}) {
    return this.repository.listIncidents(query);
  }
  private async validateRule(input: any, checkLimit = true) {
    if (
      !input ||
      !["literal", "regex"].includes(input.type) ||
      !["request", "response", "both"].includes(input.direction) ||
      !validActions.has(input.action) ||
      typeof input.name !== "string" ||
      input.name.trim().length < 1 ||
      input.name.length > 120 ||
      typeof input.pattern !== "string" ||
      input.pattern.trim().length < 2 ||
      input.pattern.length > 2000
    )
      throw new BadRequestError("Invalid content safety rule", undefined, { messageKey: "contentSafety.invalidRule" });
    if (checkLimit) {
      const stats = await this.repository.ruleStats();
      if (
        stats.count >= CONTENT_SAFETY_RULE_LIMITS.maxRules ||
        stats.patternBytes + Buffer.byteLength(input.pattern.trim(), "utf8") >
          CONTENT_SAFETY_RULE_LIMITS.maxPatternBytes
      )
        throw new BadRequestError("Content safety rule limit reached", undefined, {
          messageKey: "contentSafety.ruleLimitReached",
        });
    }
    if (input.type === "regex") {
      if (/\\(?:1|2|3|4|5|6|7|8|9)/.test(input.pattern) || /\([^)]*[+*][^)]*\)[+*]/.test(input.pattern))
        throw new Error("Content safety regex contains an unsafe construct");
      let regex: RegExp;
      try {
        regex = new RegExp(input.pattern, "iu");
      } catch {
        throw new BadRequestError("Invalid content safety regex", undefined, {
          messageKey: "contentSafety.invalidRegex",
        });
      }
      if (regex.test("")) throw new Error("Content safety regex must not match empty text");
    }
  }
  private parseCsv(value: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < value.length; i += 1) {
      const char = value[i]!;
      if (quoted) {
        if (char === '"' && value[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (char === '"') quoted = false;
        else cell += char;
      } else if (char === '"' && cell.length === 0) quoted = true;
      else if (char === ",") {
        row.push(cell);
        cell = "";
      } else if (char === "\n" || char === "\r") {
        if (char === "\r" && value[i + 1] === "\n") i += 1;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else cell += char;
    }
    if (quoted)
      throw new BadRequestError("Content safety CSV contains an unterminated quoted field", undefined, {
        messageKey: "contentSafety.unterminatedQuotedField",
      });
    if (cell.length || row.length) {
      row.push(cell);
      rows.push(row);
    }
    return rows;
  }
}
