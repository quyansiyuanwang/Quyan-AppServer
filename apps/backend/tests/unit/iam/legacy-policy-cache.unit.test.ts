import { describe, expect, it } from "vitest";
import { Permission } from "@quyan/shared";
import { legacyPermissionsToPolicy, legacyPermissionsToPrincipalPolicy } from "@/iam/legacy-policy";
import { evaluatePolicies } from "@/iam/evaluator/policy-evaluator";

const decide = (document: NonNullable<ReturnType<typeof legacyPermissionsToPolicy>>, owner: string, user: string) =>
  evaluatePolicies([{ policyId: "fixture-cache", document }], {
    action: "quyan:relay:GetToken",
    resource: `acs:relay:*:${owner}:token/${user}/fixture_token`,
  }).decision;

describe("content-addressed legacy permission LRU", () => {
  it("isolates account, principal, projection kind and Allow/Deny effect", () => {
    const permissions = [Permission.RELAY_TOKEN_READ];
    const own = legacyPermissionsToPrincipalPolicy(permissions, "fixture_owner", "fixture_alice")!;
    expect(decide(own, "fixture_owner", "fixture_alice")).toBe("Allow");
    expect(decide(own, "fixture_owner", "fixture_bob")).toBe("ImplicitDeny");
    const bob = legacyPermissionsToPrincipalPolicy(permissions, "fixture_owner", "fixture_bob")!;
    expect(decide(bob, "fixture_owner", "fixture_alice")).toBe("ImplicitDeny");
    expect(decide(bob, "fixture_owner", "fixture_bob")).toBe("Allow");
    const foreign = legacyPermissionsToPrincipalPolicy(permissions, "fixture_foreign", "fixture_alice")!;
    expect(decide(foreign, "fixture_owner", "fixture_alice")).toBe("ImplicitDeny");
    expect(decide(foreign, "fixture_foreign", "fixture_alice")).toBe("Allow");
    const deny = legacyPermissionsToPrincipalPolicy(permissions, "fixture_owner", "fixture_alice", "Deny")!;
    expect(decide(deny, "fixture_owner", "fixture_alice")).toBe("ExplicitDeny");
    const account = legacyPermissionsToPolicy(permissions, "fixture_owner")!;
    expect(decide(account, "fixture_owner", "fixture_bob")).toBe("Allow");
  });
  it("does not reuse a removed or malformed permission list", () => {
    const permissions = [Permission.RELAY_TOKEN_READ];
    const first = legacyPermissionsToPrincipalPolicy(permissions, "fixture_revoke", "fixture_user")!;
    permissions.length = 0;
    expect(legacyPermissionsToPrincipalPolicy(permissions, "fixture_revoke", "fixture_user")).toBeUndefined();
    permissions.push(Permission.RELAY_TOKEN_UPDATE);
    const changed = legacyPermissionsToPrincipalPolicy(permissions, "fixture_revoke", "fixture_user")!;
    expect(decide(changed, "fixture_revoke", "fixture_user")).toBe("ImplicitDeny");
    expect(decide(first, "fixture_revoke", "fixture_user")).toBe("Allow");
    permissions.push("fixture:unknown" as Permission);
    expect(() => legacyPermissionsToPrincipalPolicy(permissions, "fixture_revoke", "fixture_user")).toThrow();
    expect(() => legacyPermissionsToPolicy(permissions, "fixture_revoke")).toThrow();
  });
  it("preserves string/array compatibility without sharing returned document mutations", () => {
    const permissions = [Permission.RELAY_TOKEN_READ];
    const first = legacyPermissionsToPrincipalPolicy(permissions, "fixture_clone", "fixture_user")!;
    const expected = structuredClone(first);
    first.Statement.length = 0;
    const hit = legacyPermissionsToPrincipalPolicy(JSON.stringify(permissions), "fixture_clone", "fixture_user")!;
    expect(hit).toEqual(expected);
    hit.Statement[0]!.Resource.length = 0;
    expect(legacyPermissionsToPrincipalPolicy(permissions, "fixture_clone", "fixture_user")).toEqual(expected);
  });
});
