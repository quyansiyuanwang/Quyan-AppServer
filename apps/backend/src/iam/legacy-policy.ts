import { IAM_POLICY_LIMITS } from "./parser/policy-schema";
import {
  ALL_PERMISSIONS,
  Permission,
  actionForPermission,
  getIamResourcePatternTypes,
  iamActionsForLegacyPermission,
  buildAcsResource,
  getIamActionDefinition,
  IAM_RESOURCE_TYPE_CATALOG,
  IAM_PLATFORM_ACCOUNT_ID,
} from "@quyan/shared";
import type { IamEffect, NormalizedIamPolicyDocument } from "@quyan/shared";
import { IamPolicyValidationError } from "./parser/policy-parser";
import { IAM_POLICY_CACHE_POLICY, IamPolicyDerivationCache } from "./policy-derivation-cache";
const knownPermissions = new Set<string>(ALL_PERMISSIONS);
const legacyPolicies = new IamPolicyDerivationCache<NormalizedIamPolicyDocument | undefined>(
  IAM_POLICY_CACHE_POLICY.legacy,
);
export function parseLegacyPermissions(input: unknown): Permission[] {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      throw new IamPolicyValidationError();
    }
  }
  if (!Array.isArray(input) || input.some((item) => typeof item !== "string" || !knownPermissions.has(item)))
    throw new IamPolicyValidationError();
  return [...new Set(input)] as Permission[];
}
/** Catalog growth must not produce oversized compatibility statements or skip type validation. */
function boundLegacyStatements(
  statements: NormalizedIamPolicyDocument["Statement"],
): NormalizedIamPolicyDocument["Statement"] {
  return statements.flatMap((statement) => {
    if (statement.Action.length <= IAM_POLICY_LIMITS.patterns) return [statement];
    const result: NormalizedIamPolicyDocument["Statement"] = [];
    for (let offset = 0; offset < statement.Action.length; offset += IAM_POLICY_LIMITS.patterns) {
      const Action = statement.Action.slice(offset, offset + IAM_POLICY_LIMITS.patterns);
      const types = new Set(Action.flatMap((action) => getIamActionDefinition(action)!.resourceTypes));
      const Resource = statement.Resource.filter(
        (resource) => resource === "*" || getIamResourcePatternTypes(resource).some((type) => types.has(type.id)),
      );
      result.push({
        ...statement,
        Action,
        Resource,
        ...(statement.Sid ? { Sid: statement.Sid + "_" + offset / IAM_POLICY_LIMITS.patterns } : {}),
      });
    }
    return result;
  });
}
export function legacyPermissionsToPolicy(
  input: unknown,
  accountOwnerId: string,
  effect: IamEffect = "Allow",
): NormalizedIamPolicyDocument | undefined {
  const permissions = parseLegacyPermissions(input);
  return legacyPolicies.getOrCreate(JSON.stringify(["permission", accountOwnerId, effect, permissions]), () =>
    deriveLegacyPolicy(permissions, accountOwnerId, effect),
  );
}
function deriveLegacyPolicy(
  permissions: Permission[],
  accountOwnerId: string,
  effect: IamEffect,
): NormalizedIamPolicyDocument | undefined {
  if (!permissions.length) return undefined;
  const account = buildAcsResource({ service: "quyan", region: "*", accountId: accountOwnerId, path: "account" });
  // This is the permission-level compatibility shape. Runtime projection additionally preserves historical service guards.
  // Never reinterpret an author-supplied IAM account ARN as a resource wildcard.
  const compatibleTypes = new Set(
    permissions
      .flatMap(iamActionsForLegacyPermission)
      .flatMap((action) => getIamActionDefinition(action)!.resourceTypes),
  );
  const resources = IAM_RESOURCE_TYPE_CATALOG.filter((type) => compatibleTypes.has(type.id)).map((type) =>
    type.arnTemplate
      .replace("{accountId}", type.accountScope === "platform" ? IAM_PLATFORM_ACCOUNT_ID : accountOwnerId)
      .replace(/\{[^}]+\}/g, "*"),
  );
  return {
    Version: "1",
    Statement: boundLegacyStatements([
      {
        Effect: effect,
        Action: permissions.flatMap(iamActionsForLegacyPermission),
        Resource: effect === "Deny" ? ["*"] : [...new Set([account, ...resources])],
      },
    ]),
  };
}

/** Preserve author-only edits/deletion and author-or-published listing without restricting native explicit grants. */
export function legacyPermissionsToPrincipalPolicy(
  input: unknown,
  accountOwnerId: string,
  principalUserId: string,
  effect: IamEffect = "Allow",
): NormalizedIamPolicyDocument | undefined {
  const permissions = parseLegacyPermissions(input);
  return legacyPolicies.getOrCreate(
    JSON.stringify(["principal", accountOwnerId, principalUserId, effect, permissions]),
    () => deriveLegacyPrincipalPolicy(permissions, accountOwnerId, principalUserId, effect),
  );
}
function deriveLegacyPrincipalPolicy(
  permissions: Permission[],
  accountOwnerId: string,
  principalUserId: string,
  effect: IamEffect,
): NormalizedIamPolicyDocument | undefined {
  const document = legacyPermissionsToPolicy(permissions, accountOwnerId, effect);
  if (!document || effect === "Deny") return document;
  const authorOnly = new Set([
    actionForPermission(Permission.ARTICLE_UPDATE),
    actionForPermission(Permission.ARTICLE_DELETE),
  ]);
  const nativeJsonOwnerActions = new Set([
    "quyan:json_endpoint:ListEndpoints",
    "quyan:json_endpoint:GetEndpoint",
    "quyan:json_endpoint:DeleteEndpoint",
    "quyan:json_endpoint:UpdateEndpoint",
  ]);
  const ownJsonAccess = !permissions.includes(Permission.JSON_ENDPOINT_MANAGE);
  const statements: NormalizedIamPolicyDocument["Statement"] = [];
  for (const statement of document.Statement) {
    const ojAccess = statement.Action.filter((action) =>
      [
        "quyan:oj:ListApiKeys",
        "quyan:oj:GetApiKey",
        "quyan:oj:GetApiKeyStats",
        "quyan:oj:RevealApiKey",
        "quyan:oj:DeleteApiKey",
      ].includes(action),
    );
    if (ojAccess.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyOjOwnKeys",
        Action: ojAccess,
        Resource: [
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "oj/api-key")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{parentId}", principalUserId)
            .replace("{resourceId}", "*"),
        ],
      });
    const limited = statement.Action.filter((action) => authorOnly.has(action));
    const list: string[] = statement.Action.filter((action) => action === "quyan:article:ListArticles");
    const jsonAccess = ownJsonAccess ? statement.Action.filter((action) => nativeJsonOwnerActions.has(action)) : [];
    if (jsonAccess.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyJsonEndpointOwnAccess",
        Action: jsonAccess,
        Resource: [
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "json-endpoint/endpoint")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{parentId}", principalUserId)
            .replace("{resourceId}", "*"),
        ],
      });
    const jsonCreate: string[] = ownJsonAccess
      ? statement.Action.filter((action) => action === "quyan:json_endpoint:CreateEndpoint")
      : [];
    if (jsonCreate.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyJsonEndpointOwnCreate",
        Action: jsonCreate,
        Resource: [
          buildAcsResource({
            service: "quyan",
            region: "*",
            accountId: accountOwnerId,
            path: "user/" + principalUserId,
          }),
        ],
      });
    const personalRelayAccess = statement.Action.filter((action) =>
      [
        "quyan:relay:ListTokens",
        "quyan:relay:GetToken",
        "quyan:relay:RevealToken",
        "quyan:relay:ExportTokens",
        "quyan:relay:DeleteToken",
        "quyan:relay:GetTokenUsage",
        "quyan:relay:GetTokenSwitchLogs",
        "quyan:relay:ListTokenCompositionCandidates",
        "quyan:relay:GetTokenAvailableModels",
        "quyan:relay:PreviewTokenComposition",
        "quyan:relay:PreviewTokenModelMapping",
        "quyan:relay:ListTokenModelMappingChannelOptions",
        "quyan:relay:SetTokenStatus",
        "quyan:relay:RefreshToken",
        "quyan:relay:UpdateTokenChannel",
        "quyan:relay:UpdateToken",
        "quyan:relay:CreateToken",
        "quyan:relay:ImportTokens",
        "quyan:relay:DuplicateToken",
        "quyan:relay:SetTokenCredential",
        "quyan:relay:ReferenceToken",
        "quyan:relay:BypassTokenCredentialLimits",
        "quyan:relay:SetTokenContentSafety",
      ].includes(action),
    );
    if (personalRelayAccess.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyRelayOwnAccess",
        Action: personalRelayAccess,
        Resource: [
          buildAcsResource({
            service: "quyan",
            region: "*",
            accountId: accountOwnerId,
            path: "user/" + principalUserId,
          }),
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "relay/token")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{parentId}", principalUserId)
            .replace("{resourceId}", "*"),
        ].filter((resource) =>
          getIamResourcePatternTypes(resource).some((type) =>
            personalRelayAccess.some((action) => getIamActionDefinition(action)!.resourceTypes.includes(type.id)),
          ),
        ),
      });
    const ownPricingApplications = statement.Action.filter((action) =>
      ["quyan:relay:CreateMyModelPricingApplication", "quyan:relay:ListMyModelPricingApplications"].includes(action),
    );
    if (ownPricingApplications.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyOwnModelPricingApplications",
        Action: ownPricingApplications,
        Resource: [
          buildAcsResource({ service: "quyan", region: "*", accountId: accountOwnerId, path: "account" }),
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "relay/model-pricing-application")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{submitterUserId}", principalUserId)
            .replace("{requestId}", "*"),
        ],
      });
    const ownChangeRequests: string[] = statement.Action.filter(
      (action) => action === "quyan:relay:ListMyChannelChangeRequests",
    );
    if (ownChangeRequests.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyRelayOwnChangeRequests",
        Action: ownChangeRequests,
        Resource: [
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "relay/channel-change-request")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{submitterUserId}", principalUserId)
            .replace("{requestId}", "*"),
        ],
      });
    const ownSubmissions: string[] = statement.Action.filter((action) =>
      [
        "quyan:relay:CreateMyChannelSubmission",
        "quyan:relay:ListMyChannelSubmissions",
        "quyan:relay:DeleteMyChannelSubmission",
        "quyan:relay:SetMyChannelSubmissionServiceStatus",
      ].includes(action),
    );
    if (ownSubmissions.length)
      statements.push({
        Effect: "Allow",
        Sid: "LegacyRelayOwnSubmissions",
        Action: ownSubmissions,
        Resource: [
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "relay/channel-submission")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{submitterUserId}", principalUserId)
            .replace("{channelId}", "*"),
        ],
      });
    if (ownSubmissions.includes("quyan:relay:CreateMyChannelSubmission"))
      statements.push({
        Effect: "Allow",
        Sid: "LegacyRelayOwnSubmissionProviders",
        Action: ["quyan:relay:CreateMyChannelSubmission"],
        Resource: [
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "relay/submission-provider")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{submitterUserId}", principalUserId)
            .replace("{channelId}", "*")
            .replace("{providerUserId}", "*"),
        ],
      });
    const upstreamModels: string[] = statement.Action.filter((action) => action === "quyan:relay:ListUpstreamModels");
    if (upstreamModels.length) {
      // SUBMIT never conveys platform management; all legacy callers retain their own preview/submission access.
      const platform = permissions.some((permission) =>
        [Permission.RELAY_CHANNEL_REVIEW, Permission.RELAY_CHANNEL_UPDATE].includes(permission),
      );
      statements.push({
        Effect: "Allow",
        Sid: "LegacyRelayUpstreamModels",
        Action: upstreamModels,
        Resource: [
          buildAcsResource({ service: "quyan", region: "*", accountId: accountOwnerId, path: "account" }),
          IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "relay/channel-submission")!
            .arnTemplate.replace("{accountId}", accountOwnerId)
            .replace("{submitterUserId}", principalUserId)
            .replace("{channelId}", "*"),
          ...(platform
            ? [
                IAM_RESOURCE_TYPE_CATALOG.find((type) => type.id === "platform/relay-channel")!
                  .arnTemplate.replace("{accountId}", IAM_PLATFORM_ACCOUNT_ID)
                  .replace(/\{[^}]+\}/g, "*"),
              ]
            : []),
        ],
      });
    }
    const other = statement.Action.filter(
      (action) =>
        !authorOnly.has(action) &&
        !list.includes(action) &&
        !jsonAccess.includes(action) &&
        !jsonCreate.includes(action) &&
        !ojAccess.includes(action) &&
        !personalRelayAccess.includes(action) &&
        !ownPricingApplications.includes(action) &&
        !ownChangeRequests.includes(action) &&
        !ownSubmissions.includes(action) &&
        !upstreamModels.includes(action),
    );
    if (list.length) {
      const article = statement.Resource.filter((resource) =>
        getIamResourcePatternTypes(resource).some((type) => type.id === "article/article"),
      );
      if (article.length) {
        statements.push({
          Effect: "Allow",
          Sid: "LegacyArticleListOwn",
          Action: list,
          Resource: article,
          Condition: { StringEquals: { "quyan:ResourceOwnerId": principalUserId } },
        });
        statements.push({
          Effect: "Allow",
          Sid: "LegacyArticleListPublished",
          Action: list,
          Resource: article,
          Condition: { StringEquals: { "quyan:ArticlePublishStatus": "published" } },
        });
      }
    }
    if (other.length)
      statements.push({
        ...statement,
        Action: other,
        Resource: statement.Resource.filter((resource) =>
          getIamResourcePatternTypes(resource).some((type) =>
            other.some((action) => getIamActionDefinition(action)!.resourceTypes.includes(type.id)),
          ),
        ),
      });
    if (!limited.length) continue;
    const article = statement.Resource.filter((resource) =>
      getIamResourcePatternTypes(resource).some((type) => type.id === "article/article"),
    );
    const rest = statement.Resource.filter(
      (resource) =>
        !article.includes(resource) &&
        getIamResourcePatternTypes(resource).some((type) =>
          limited.some((action) => getIamActionDefinition(action)!.resourceTypes.includes(type.id)),
        ),
    );
    if (rest.length) statements.push({ ...statement, Action: limited, Resource: rest });
    if (article.length)
      statements.push({
        Sid: "LegacyArticleAuthorOnly",
        Effect: "Allow",
        Action: limited,
        Resource: article,
        Condition: { StringEquals: { "quyan:ResourceOwnerId": principalUserId } },
      });
  }
  return { Version: "1", Statement: boundLegacyStatements(statements) };
}
