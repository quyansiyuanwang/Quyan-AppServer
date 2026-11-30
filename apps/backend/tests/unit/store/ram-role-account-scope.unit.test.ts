import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  user: { findFirst: vi.fn() },
  group: { findFirst: vi.fn() },
  ramUserRoleBinding: { findMany: vi.fn() },
  ramGroupRoleBinding: { findMany: vi.fn() },
  ramPolicyAttachment: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
vi.mock("@/config/database", () => ({ prisma: db }));
import { RamRoleRepository } from "@/store/users/ram-role.repository";
const repository = RamRoleRepository.getInstance();
beforeEach(() => {
  vi.resetAllMocks();
  db.user.findFirst.mockResolvedValue({
    id: "actor",
    accountOwnerId: "owner",
    groupId: "group",
    group: { id: "group", status: 1, accountOwnerId: null },
  });
  db.group.findFirst.mockResolvedValue({ id: "group", accountOwnerId: "owner" });
  db.ramUserRoleBinding.findMany.mockResolvedValue([
    { id: "binding", roleId: "role", userId: "actor", role: { name: "Role" } },
  ]);
  db.ramGroupRoleBinding.findMany.mockResolvedValue([]);
  db.ramPolicyAttachment.findMany.mockResolvedValue([]);
});
describe("rich role grant account scope", () => {
  const method = "listRoleBindingsForUser";
  it("scopes bindings, roles, attachments and policies to the persisted user account", async () => {
    await repository[method]("actor", "group");
    expect(db.user.findFirst.mock.calls[0]![0].where).toEqual({ id: "actor", status: 1 });
    expect(db.ramUserRoleBinding.findMany.mock.calls[0]![0].where).toEqual({
      userId: "actor",
      accountOwnerId: "owner",
      status: 1,
      role: { accountOwnerId: "owner", status: 1 },
    });
    expect(db.ramGroupRoleBinding.findMany.mock.calls[0]![0].where).toEqual({
      groupId: "group",
      accountOwnerId: "owner",
      status: 1,
      role: { accountOwnerId: "owner", status: 1 },
    });
    if (method === "listRoleBindingsForUser")
      expect(db.ramPolicyAttachment.findMany.mock.calls[0]![0].where).toEqual({
        accountOwnerId: "owner",
        targetType: "role",
        targetId: { in: ["role"] },
        status: 1,
        policy: { accountOwnerId: "owner", status: 1 },
      });
    else expect(db.ramPolicyAttachment.findMany).not.toHaveBeenCalled();
  });
  it("uses the user's own ID for a root account", async () => {
    db.user.findFirst.mockResolvedValue({ id: "owner", accountOwnerId: null, groupId: null });
    await repository[method]("owner");
    expect(db.ramUserRoleBinding.findMany.mock.calls[0]![0].where.accountOwnerId).toBe("owner");
  });
  it.each([
    {
      id: "actor",
      accountOwnerId: "owner",
      groupId: "different",
      group: { id: "different", status: 1, accountOwnerId: "owner" },
    },
    {
      id: "actor",
      accountOwnerId: "owner",
      groupId: "group",
      group: { id: "group", status: 0, accountOwnerId: "owner" },
    },
    {
      id: "actor",
      accountOwnerId: "owner",
      groupId: "group",
      group: { id: "group", status: 1, accountOwnerId: "foreign" },
    },
  ])("never uses a supplied, disabled or foreign group as the user's group", async (user) => {
    db.user.findFirst.mockResolvedValue(user);
    await repository[method]("actor", "group");
    expect(db.ramGroupRoleBinding.findMany).not.toHaveBeenCalled();
  });
  it("returns no grants for an absent or inactive user without querying bindings", async () => {
    db.user.findFirst.mockResolvedValue(null);
    expect(await repository[method]("actor", "group")).toEqual([]);
    expect(db.ramUserRoleBinding.findMany).not.toHaveBeenCalled();
    expect(db.ramGroupRoleBinding.findMany).not.toHaveBeenCalled();
  });
  it("supports the internal account-owned group delegation projection without a fictitious user", async () => {
    await repository[method]("", "group");
    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(db.ramUserRoleBinding.findMany).not.toHaveBeenCalled();
    expect(db.group.findFirst.mock.calls[0]![0].where).toEqual({
      id: "group",
      status: 1,
      accountOwnerId: { not: null },
    });
    expect(db.ramGroupRoleBinding.findMany.mock.calls[0]![0].where.accountOwnerId).toBe("owner");
    expect(db.ramPolicyAttachment.findMany).not.toHaveBeenCalled();
  });
  it("fails closed for unavailable account-owned group projections and query failures", async () => {
    db.group.findFirst.mockResolvedValue(null);
    expect(await repository[method]("", "group")).toEqual([]);
    db.user.findFirst.mockRejectedValue(new Error("fixture unavailable"));
    await expect(repository[method]("actor", "group")).rejects.toThrow("fixture unavailable");
  });
});

describe("role ID membership reads", () => {
  it("deduplicates joined direct and group roles without hydrating permissions or role metadata", async () => {
    db.$queryRaw.mockResolvedValue([
      { roleId: "direct" },
      { roleId: "shared" },
      { roleId: "shared" },
      { roleId: "group-role" },
    ]);
    expect(await repository.listRoleIdsForUser("actor", "group")).toEqual(["direct", "shared", "group-role"]);
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(db.ramUserRoleBinding.findMany).not.toHaveBeenCalled();
    expect(db.ramGroupRoleBinding.findMany).not.toHaveBeenCalled();
    expect(db.ramPolicyAttachment.findMany).not.toHaveBeenCalled();
  });

  it("fails closed when the joined membership read is unavailable", async () => {
    db.$queryRaw.mockRejectedValueOnce(new Error("fixture unavailable"));
    await expect(repository.listRoleIdsForUser("actor", "group")).rejects.toThrow("fixture unavailable");
    expect(db.ramPolicyAttachment.findMany).not.toHaveBeenCalled();
  });

  it("parameterizes identities and checks active persisted membership in both branches", async () => {
    db.$queryRaw.mockResolvedValue([]);
    const userId = "fixture' OR 1=1 --",
      groupId = "fixture' UNION SELECT --";
    await repository.listRoleIdsForUser(userId, groupId);
    const query = db.$queryRaw.mock.calls[0]![0];
    expect(query.sql).not.toContain(userId);
    expect(query.sql).not.toContain(groupId);
    expect(query.values).toContain(userId);
    expect(query.values).toContain(groupId);
    expect(query.sql).toContain("UNION ALL");
    expect(query.sql).toContain("BINARY u.groupId = BINARY ?");
    expect(query.sql.match(/u.status = \?/g)).toHaveLength(2);
    expect(query.sql.match(/b.status = \? AND r.status = \?/g)).toHaveLength(2);
    expect(query.sql.match(/BINARY r.accountOwnerId = BINARY b.accountOwnerId/g)).toHaveLength(2);
    expect(query.sql).not.toMatch(/password|trustPolicy|permissions|token|FOR UPDATE/i);
  });

  it("does not query group bindings when no group is supplied", async () => {
    db.$queryRaw.mockResolvedValue([]);
    await repository.listRoleIdsForUser("actor");
    expect(db.$queryRaw.mock.calls[0]![0].sql).not.toContain("ram_group_role_bindings");
  });

  it("retains the account-owned group-only delegation path", async () => {
    db.ramGroupRoleBinding.findMany.mockResolvedValue([{ roleId: "group-role" }]);
    expect(await repository.listRoleIdsForUser("", "group")).toEqual(["group-role"]);
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.group.findFirst).toHaveBeenCalledOnce();
    expect(db.ramGroupRoleBinding.findMany.mock.calls[0]![0].where.accountOwnerId).toBe("owner");
  });

  it("reads current membership on every call", async () => {
    db.$queryRaw.mockResolvedValueOnce([{ roleId: "role" }]).mockResolvedValueOnce([]);
    expect(await repository.listRoleIdsForUser("actor", "group")).toEqual(["role"]);
    expect(await repository.listRoleIdsForUser("actor", "group")).toEqual([]);
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
  });
});

describe("rich role binding compatibility", () => {
  it("retains role names and legacy permissions", async () => {
    db.ramPolicyAttachment.findMany.mockResolvedValue([
      { targetId: "role", policy: { permissions: ["fixture:read", "fixture:read", 1] } },
    ]);
    expect(await repository.listRoleBindingsForUser("actor", "group")).toEqual([
      {
        id: "binding",
        roleId: "role",
        roleName: "Role",
        permissions: ["fixture:read"],
        source: "user",
        principalId: "actor",
      },
    ]);
  });

  it("retains explicit global-group projection and refuses namespace overrides for a real user", async () => {
    db.group.findFirst.mockResolvedValue({ id: "group", accountOwnerId: null });
    db.ramGroupRoleBinding.findMany.mockResolvedValue([
      { id: "group-binding", roleId: "role", groupId: "group", role: { name: "Role" } },
    ]);
    expect(await repository.listRoleBindingsForUser("", "group", { groupAccountOwnerId: "owner" })).toHaveLength(1);
    expect(db.ramGroupRoleBinding.findMany.mock.calls[0]![0].where.accountOwnerId).toBe("owner");
    db.ramGroupRoleBinding.findMany.mockClear();
    expect(await repository.listRoleBindingsForUser("actor", "group", { groupAccountOwnerId: "foreign" })).toEqual([]);
    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(db.ramGroupRoleBinding.findMany).not.toHaveBeenCalled();
  });
});
