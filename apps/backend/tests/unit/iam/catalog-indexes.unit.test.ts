import { describe, expect, it } from "vitest";
import {
  ALL_PERMISSIONS,
  IAM_ACTION_DEFINITIONS,
  IAM_PLATFORM_ACCOUNT_ID,
  IAM_RESOURCE_TYPE_CATALOG,
  Permission,
  actionForPermission,
  getIamResourcePatternTypes,
  getIamResourceType,
  iamActionsForLegacyPermission,
  matchIamPattern,
} from "@quyan/shared";

/** Full-scan reference for valid patterns: indexing must not change matching semantics. */
function scanPattern(pattern: string) {
  if (pattern === "*") return IAM_RESOURCE_TYPE_CATALOG;
  const [, service, , accountId, path] = pattern.split(":");
  const [type, ...ids] = path!.split("/");
  return IAM_RESOURCE_TYPE_CATALOG.filter(
    (definition) =>
      matchIamPattern(service!, definition.service) &&
      matchIamPattern(type!, definition.type) &&
      (definition.accountScope !== "platform" || matchIamPattern(accountId!, IAM_PLATFORM_ACCOUNT_ID)) &&
      ids.length <= definition.identifierSegments &&
      (ids.length === definition.identifierSegments || (ids[ids.length - 1] ?? type!).includes("*")),
  );
}

describe("static IAM catalog indexes", () => {
  it.each(ALL_PERMISSIONS)("preserves the ordered compatibility actions for %s", (permission) => {
    const expected = [
      actionForPermission(permission),
      ...IAM_ACTION_DEFINITIONS.filter(
        (definition) =>
          definition.legacyPermission === permission || definition.legacyPermissions?.includes(permission),
      ).map((definition) => definition.action),
    ];
    expect(iamActionsForLegacyPermission(permission)).toEqual(expected);
    // Public arrays remain independently mutable without poisoning subsequent lookups.
    const first = iamActionsForLegacyPermission(permission);
    first.splice(0, first.length, "fixture:unregistered:action");
    expect(iamActionsForLegacyPermission(permission)).toEqual(expected);
  });

  it("still rejects unregistered legacy permissions", () => {
    expect(() => iamActionsForLegacyPermission("fixture:unknown" as Permission)).toThrow("Unmapped legacy permission");
  });

  it.each(IAM_RESOURCE_TYPE_CATALOG)("preserves concrete and wildcard resolution for $id", (definition) => {
    const concrete = definition.arnTemplate
      .replace("{accountId}", definition.accountScope === "platform" ? IAM_PLATFORM_ACCOUNT_ID : "fixture_owner")
      .replace(/\{[^}]+\}/g, "fixture_id");
    expect(getIamResourceType(concrete)).toBe(definition);
    const [, service, region, , path] = concrete.split(":");
    const [type, ...ids] = path!.split("/");
    const patterns = [concrete, "*", "acs:*:*:*:*", `acs:${service}:${region}:*:*`];
    for (const account of ["fixture_owner", IAM_PLATFORM_ACCOUNT_ID, "*", "plat*"])
      for (const servicePattern of [service, "*", service!.slice(0, 1) + "*"])
        for (const typePattern of [type, "*", type!.slice(0, 1) + "*"])
          patterns.push(`acs:${servicePattern}:${region}:${account}:${[typePattern, ...ids.map(() => "*")].join("/")}`);
    for (const pattern of patterns) expect(getIamResourcePatternTypes(pattern)).toEqual(scanPattern(pattern));
    const exact = getIamResourcePatternTypes(concrete);
    (exact as unknown[]).splice(0);
    expect(getIamResourcePatternTypes(concrete)).toEqual(scanPattern(concrete));
    // A type name shared by services must never bypass service, depth or platform-account checks.
    expect(getIamResourceType(concrete.replace(`acs:${service}:`, "acs:fixture:"))).toBeUndefined();
    expect(getIamResourceType(concrete + "/extra")).toBeUndefined();
    if (definition.accountScope === "platform")
      expect(getIamResourceType(concrete.replace(`:${IAM_PLATFORM_ACCOUNT_ID}:`, ":fixture_owner:"))).toBeUndefined();
  });

  it.each([
    "",
    "acs:quyan:*:owner:unknown/*",
    "acs:quyan:*:owner:user/",
    "acs:quyan:*:owner:user//id",
    "acs:quyan:*:owner:user/../id",
    "acs:quyan:*:owner:user/a?",
    "acs:quyan:*:owner:user/" + "a".repeat(512),
  ])("does not admit invalid or unregistered patterns %s", (pattern) => {
    expect(getIamResourcePatternTypes(pattern)).toEqual([]);
    expect(getIamResourceType(pattern)).toBeUndefined();
  });
});
