import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { Permission, type IamPrincipal } from "@quyan/shared";
import { prisma } from "@/config/database";
import { RamRoleRepository } from "@/store/users/ram-role.repository";
import { IamAuthorizationService } from "@/iam/iam-authorization.service";
import { PermissionService } from "@/services/users/permission.service";
const repository = RamRoleRepository.getInstance(),
  iam = IamAuthorizationService.getInstance();
let owner: string, foreign: string, actor: string, target: string, groupId: string, roleId: string;
const user = async (accountOwnerId?: string, groupId?: string) =>
  (
    await prisma.user.create({
      data: {
        username: "role-scope-" + randomUUID(),
        password: "fixture-only",
        userType: accountOwnerId ? "ram_user" : "root",
        accountOwnerId,
        parentUserId: accountOwnerId,
        groupId,
        permissionAdds: [],
        permissionRemoves: [],
      },
    })
  ).id;
const group = async (accountOwnerId?: string) =>
  (
    await prisma.group.create({
      data: { username: "role-scope-group-" + randomUUID(), accountOwnerId, permissions: [] },
    })
  ).id;
const role = async (accountOwnerId = owner) =>
  (await prisma.ramRole.create({ data: { accountOwnerId, name: "role-scope-role-" + randomUUID() } })).id;
const bind = (accountOwnerId = owner, id = roleId, userId = actor) =>
  prisma.ramUserRoleBinding.create({ data: { accountOwnerId, roleId: id, userId } });
const bindGroup = (accountOwnerId = owner, id = roleId, gid = groupId) =>
  prisma.ramGroupRoleBinding.create({ data: { accountOwnerId, roleId: id, groupId: gid } });
async function attach(
  policyOwner = owner,
  attachmentOwner = owner,
  id = roleId,
  permissions = [Permission.RAM_USER_READ],
) {
  const policy = await prisma.ramPolicy.create({
    data: { accountOwnerId: policyOwner, name: "role-scope-policy-" + randomUUID(), permissions },
  });
  return prisma.ramPolicyAttachment.create({
    data: { accountOwnerId: attachmentOwner, policyId: policy.id, targetType: "role", targetId: id },
  });
}
const principal = (): IamPrincipal => ({
  subjectUserId: actor,
  principalUserId: actor,
  accountOwnerId: owner,
  subjectType: "sub_user",
});
const authorize = () =>
  iam.authorize({
    principal: principal(),
    action: "quyan:ram:ReadUser",
    resource: "acs:quyan:*:" + owner + ":user/" + target,
  });
beforeEach(async () => {
  owner = await user();
  foreign = await user();
  groupId = await group();
  actor = await user(owner, groupId);
  target = await user(owner);
  roleId = await role();
});
describe("persisted account isolation for role grants and legacy projections", () => {
  it("reads valid user and shared-group roles without borrowing the other account's roles", async () => {
    const direct = await bind(),
      groupRole = await role();
    const grouped = await bindGroup(owner, groupRole);
    const otherRole = await role(foreign);
    await bindGroup(foreign, otherRole);
    await attach();
    await attach(owner, owner, groupRole, [Permission.RAM_USER_UPDATE]);
    await attach(foreign, foreign, otherRole, [Permission.RAM_USER_DELETE]);
    const bindings = await repository.listRoleBindingsForUser(actor, groupId);
    expect((await repository.listRoleIdsForUser(actor, groupId)).sort()).toEqual([roleId, groupRole].sort());
    expect(bindings.map((entry) => entry.id).sort()).toEqual([direct.id, grouped.id].sort());
    expect(bindings.flatMap((entry) => entry.permissions).sort()).toEqual(
      [Permission.RAM_USER_READ, Permission.RAM_USER_UPDATE].sort(),
    );
    expect((await authorize()).decision).toBe("Allow");
    const ui = await PermissionService.getInstance().getUserFullPermissions(actor);
    expect(ui?.effectivePermissions).toContain(Permission.RAM_USER_READ);
    expect(ui?.effectivePermissions).not.toContain(Permission.RAM_USER_DELETE);
  });
  it.each(["binding", "role"])(
    "excludes a foreign %s even when the other relation belongs to the local account",
    async (wrong) => {
      const id = wrong === "role" ? await role(foreign) : roleId;
      await bind(wrong === "binding" ? foreign : owner, id);
      await attach(owner, owner, id);
      expect(await repository.listRoleBindingsForUser(actor, groupId)).toEqual([]);
      expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([]);
      expect((await authorize()).decision).toBe("ImplicitDeny");
      expect((await PermissionService.getInstance().getUserFullPermissions(actor))?.effectivePermissions).not.toContain(
        Permission.RAM_USER_READ,
      );
    },
  );
  it.each(["binding", "role"])("excludes a foreign group %s", async (wrong) => {
    const id = wrong === "role" ? await role(foreign) : roleId;
    await bindGroup(wrong === "binding" ? foreign : owner, id);
    await attach(owner, owner, id);
    expect(await repository.listRoleBindingsForUser(actor, groupId)).toEqual([]);
    expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([]);
    expect((await authorize()).decision).toBe("ImplicitDeny");
  });
  it.each(["attachment", "policy"])("never projects a foreign %s as legacy role permissions", async (wrong) => {
    await bind();
    await attach(wrong === "policy" ? foreign : owner, wrong === "attachment" ? foreign : owner);
    const bindings = await repository.listRoleBindingsForUser(actor, groupId);
    expect(bindings).toHaveLength(1);
    expect(bindings[0]!.permissions).toEqual([]);
    expect((await PermissionService.getInstance().getUserFullPermissions(actor))?.effectivePermissions).not.toContain(
      Permission.RAM_USER_READ,
    );
    expect((await authorize()).decision).toBe("ImplicitDeny");
  });
  it("preserves valid private-group delegation projections with account filtering", async () => {
    const privateGroup = await group(owner);
    const valid = await bindGroup(owner, roleId, privateGroup);
    const otherRole = await role(foreign);
    await bindGroup(foreign, otherRole, privateGroup);
    const attachment = await attach();
    expect((await repository.listRoleBindingsForUser("", privateGroup)).map((entry) => entry.id)).toEqual([valid.id]);
    expect(await iam.loadGroupPolicies(owner, privateGroup)).toEqual(
      expect.arrayContaining([expect.objectContaining({ policyId: attachment.policyId })]),
    );
    expect(await repository.listRoleBindingsForUser("", groupId)).toEqual([]);
  });
  it("cannot supply another active group ID to inherit its role", async () => {
    const otherGroup = await group(owner);
    await bindGroup(owner, roleId, otherGroup);
    await attach();
    expect(await repository.listRoleBindingsForUser(actor, otherGroup)).toEqual([]);
    expect(await repository.listRoleIdsForUser(actor, otherGroup)).toEqual([]);
    expect((await authorize()).decision).toBe("ImplicitDeny");
  });
  it("does not inherit a foreign private group's roles through a corrupt user membership", async () => {
    const otherGroup = await group(foreign);
    await prisma.user.update({ where: { id: actor }, data: { groupId: otherGroup } });
    await bindGroup(owner, roleId, otherGroup);
    await attach();
    expect(await repository.listRoleBindingsForUser(actor, otherGroup)).toEqual([]);
    expect(await repository.listRoleIdsForUser(actor, otherGroup)).toEqual([]);
  });
  it.each([0, -1])("returns no roles for an inactive subject (%s)", async (status) => {
    await bind();
    await bindGroup();
    await attach();
    await prisma.user.update({ where: { id: actor }, data: { status } });
    expect(await repository.listRoleBindingsForUser(actor, groupId)).toEqual([]);
    expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([]);
  });
  it.each(["group", "role", "user-binding", "group-binding", "attachment", "policy"])(
    "excludes inactive %s grants",
    async (kind) => {
      const direct = await bind(),
        grouped = await bindGroup(),
        attachment = await attach();
      if (kind === "group") await prisma.group.update({ where: { id: groupId }, data: { status: 0 } });
      if (kind === "role") await prisma.ramRole.update({ where: { id: roleId }, data: { status: 0 } });
      if (kind === "user-binding")
        await prisma.ramUserRoleBinding.update({ where: { id: direct.id }, data: { status: 0 } });
      if (kind === "group-binding")
        await prisma.ramGroupRoleBinding.update({ where: { id: grouped.id }, data: { status: 0 } });
      if (kind === "attachment")
        await prisma.ramPolicyAttachment.update({ where: { id: attachment.id }, data: { status: 0 } });
      if (kind === "policy") await prisma.ramPolicy.update({ where: { id: attachment.policyId }, data: { status: 0 } });
      const bindings = await repository.listRoleBindingsForUser(actor, groupId);
      expect((await repository.listRoleIdsForUser(actor, groupId)).sort()).toEqual(
        [...new Set(bindings.map((binding) => binding.roleId))].sort(),
      );
      if (kind === "role") expect(bindings).toEqual([]);
      if (["group", "group-binding"].includes(kind)) expect(bindings.map((entry) => entry.source)).toEqual(["user"]);
      if (kind === "user-binding") expect(bindings.map((entry) => entry.source)).toEqual(["group"]);
      if (["attachment", "policy"].includes(kind)) expect(bindings.flatMap((entry) => entry.permissions)).toEqual([]);
    },
  );
});

describe("live joined role membership reads", () => {
  it("deduplicates direct/group roles and preserves roles without policy attachments", async () => {
    await bind();
    await bindGroup();
    expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([roleId]);
    expect(await repository.listRoleIdsForUser(actor)).toEqual([roleId]);
  });

  it.each(["user-binding", "group-binding", "role"])("sees %s revocation on the next read", async (kind) => {
    const direct = kind === "user-binding" ? await bind() : undefined;
    const grouped = kind === "group-binding" ? await bindGroup() : undefined;
    if (kind === "role") await bind();
    expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([roleId]);
    if (direct) await prisma.ramUserRoleBinding.delete({ where: { id: direct.id } });
    if (grouped) await prisma.ramGroupRoleBinding.delete({ where: { id: grouped.id } });
    if (kind === "role") await prisma.ramRole.update({ where: { id: roleId }, data: { status: 0 } });
    expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([]);
  });

  it("does not inherit a stale supplied group after persisted membership changes", async () => {
    await bind();
    const groupedRole = await role();
    await bindGroup(owner, groupedRole);
    expect((await repository.listRoleIdsForUser(actor, groupId)).sort()).toEqual([roleId, groupedRole].sort());
    await prisma.user.update({ where: { id: actor }, data: { groupId: null } });
    expect(await repository.listRoleIdsForUser(actor, groupId)).toEqual([roleId]);
  });

  it("derives root account scope from persisted identity", async () => {
    await bind(owner, roleId, owner);
    expect(await repository.listRoleIdsForUser(owner)).toEqual([roleId]);
    expect(await repository.listRoleIdsForUser(foreign)).toEqual([]);
  });

  it("rejects user/group case aliases and treats SQL metacharacters as values", async () => {
    await bindGroup();
    expect(await repository.listRoleIdsForUser(actor.toUpperCase(), groupId)).toEqual([]);
    expect(await repository.listRoleIdsForUser(actor, groupId.toUpperCase())).toEqual([]);
    expect(await repository.listRoleIdsForUser("' OR 1=1 --", groupId)).toEqual([]);
    expect(await repository.listRoleIdsForUser(actor, "' OR 1=1 --")).toEqual([]);
  });

  it("retains account-owned group-only projection without a fictitious user", async () => {
    const privateGroup = await group(owner);
    await bindGroup(owner, roleId, privateGroup);
    expect(await repository.listRoleIdsForUser("", privateGroup)).toEqual([roleId]);
    expect(await repository.listRoleIdsForUser("", groupId)).toEqual([]);
  });
});

describe("target-account managed group projections", () => {
  it("includes only target-account roles from a global group", async () => {
    const valid = await bindGroup();
    const otherRole = await role(foreign);
    await bindGroup(foreign, otherRole);
    const attachment = await attach();
    await attach(foreign, foreign, otherRole, [Permission.RAM_USER_DELETE]);
    expect(await repository.listRoleBindingsForUser("", groupId)).toEqual([]);
    expect(
      (await repository.listRoleBindingsForUser("", groupId, { groupAccountOwnerId: owner })).map((r) => r.id),
    ).toEqual([valid.id]);
    await expect(iam.loadGroupPolicies(owner, groupId)).rejects.toMatchObject({ statusCode: 403 });
    const projected = await iam.loadGroupPolicies(owner, groupId, { allowGlobalManaged: true });
    expect(projected.map((p) => p.policyId)).toContain(attachment.policyId);
    expect(projected.flatMap((p) => p.document.Statement).flatMap((s) => s.Action)).not.toContain(
      "quyan:ram:DeleteUser",
    );
  });
  it("retains global legacy group grants and scoped authorizations in the target namespace", async () => {
    await prisma.group.update({ where: { id: groupId }, data: { permissions: [Permission.RAM_USER_UPDATE] } });
    const policy = await prisma.ramPolicy.create({
      data: {
        accountOwnerId: owner,
        name: "managed-group-policy-" + randomUUID(),
        permissions: [Permission.RAM_USER_READ],
      },
    });
    const authorization = await prisma.ramAuthorization.create({
      data: {
        accountOwnerId: owner,
        principalType: "group",
        principalId: groupId,
        policyId: policy.id,
        scopeType: "resource",
        scopeArn: "acs:quyan:*:" + owner + ":user/" + target,
        scopeKey: "resource:acs:quyan:*:" + owner + ":user/" + target,
        createdBy: owner,
      },
    });
    const grants = await iam.loadGroupPolicies(owner, groupId, { allowGlobalManaged: true });
    expect(grants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ policyId: "legacy:group:" + groupId }),
        expect.objectContaining({
          policyId: policy.id,
          authorizationId: authorization.id,
          scope: { type: "resource", arn: authorization.scopeArn },
        }),
      ]),
    );
    expect(
      grants.every((p) => p.document.Statement.every((s) => s.Resource.every((r) => r.split(":")[3] === owner))),
    ).toBe(true);
    expect(await iam.loadGroupPolicies(foreign, groupId, { allowGlobalManaged: true })).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ policyId: policy.id })]),
    );
  });
  it("never allows projection options to replace a real user's account or group", async () => {
    await bindGroup();
    await attach();
    expect(await repository.listRoleBindingsForUser(actor, groupId, { groupAccountOwnerId: foreign })).toEqual([]);
    expect(await repository.listRoleBindingsForUser(actor, groupId, { groupAccountOwnerId: owner })).toEqual([]);
    expect(await repository.listRoleBindingsForUser("", groupId, { groupAccountOwnerId: "owner:*" })).toEqual([]);
  });
  it("cannot project a private group into another account or through a case alias", async () => {
    const privateGroup = await group(owner);
    await bindGroup(owner, roleId, privateGroup);
    expect(await repository.listRoleBindingsForUser("", privateGroup, { groupAccountOwnerId: foreign })).toEqual([]);
    expect(
      await repository.listRoleBindingsForUser("", privateGroup.toUpperCase(), { groupAccountOwnerId: owner }),
    ).toEqual([]);
    await expect(iam.loadGroupPolicies(foreign, privateGroup, { allowGlobalManaged: true })).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
