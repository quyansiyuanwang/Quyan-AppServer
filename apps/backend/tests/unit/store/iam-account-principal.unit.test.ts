import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { IamPrincipal } from "@quyan/shared";

vi.mock("@/config/database", () => ({ prisma: {} }));
import { assertIamAccountPrincipal } from "@/store/users/iam-account-principal";

const tx = { user: { findFirst: vi.fn() }, ramRoleSession: { findFirst: vi.fn() } };
const client = tx as unknown as Prisma.TransactionClient;
const root: IamPrincipal = {
  subjectUserId: "owner",
  principalUserId: "owner",
  accountOwnerId: "owner",
  subjectType: "root",
};
const child: IamPrincipal = { ...root, subjectUserId: "child", principalUserId: "child", subjectType: "sub_user" };

beforeEach(() => {
  vi.resetAllMocks();
  tx.user.findFirst.mockImplementation(async ({ where }) => ({ id: where.id }));
  tx.ramRoleSession.findFirst.mockResolvedValue({ id: "session" });
});

describe("IAM persisted account principal proofs", () => {
  it("reuses one active account lookup when actor and owner are identical", async () => {
    await assertIamAccountPrincipal(root, client);
    expect(tx.user.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { id: "owner", status: 1, OR: [{ accountOwnerId: "owner" }, { id: "owner", accountOwnerId: null }] },
      select: { id: true },
    });
    expect(tx.ramRoleSession.findFirst).not.toHaveBeenCalled();
  });

  it("rejects an unavailable shared actor/owner without a second lookup", async () => {
    tx.user.findFirst.mockResolvedValue(null);
    await expect(assertIamAccountPrincipal(root, client)).rejects.toMatchObject({ statusCode: 403 });
    expect(tx.user.findFirst).toHaveBeenCalledOnce();
  });

  it("validates distinct actor and owner against the same active account boundary", async () => {
    await assertIamAccountPrincipal(child, client);
    expect(tx.user.findFirst).toHaveBeenCalledTimes(2);
    expect(tx.user.findFirst.mock.calls.map(([args]) => args.where)).toEqual([
      { id: "child", status: 1, OR: [{ accountOwnerId: "owner" }, { id: "owner", accountOwnerId: null }] },
      { id: "owner", status: 1, OR: [{ accountOwnerId: "owner" }, { id: "owner", accountOwnerId: null }] },
    ]);
  });

  it.each(["child", "owner"])("rejects a missing distinct %s proof", async (missingId) => {
    tx.user.findFirst.mockImplementation(async ({ where }) => (where.id === missingId ? null : { id: where.id }));
    await expect(assertIamAccountPrincipal(child, client)).rejects.toMatchObject({ statusCode: 403 });
    expect(tx.user.findFirst).toHaveBeenCalledTimes(2);
  });

  it.each([root, child])("still validates a live role session for $subjectUserId", async (identity) => {
    const principal: IamPrincipal = {
      ...identity,
      subjectType: "assumed_role",
      assumedRoleId: "role",
      roleSessionId: "session",
    };
    await assertIamAccountPrincipal(principal, client);
    expect(tx.user.findFirst).toHaveBeenCalledTimes(identity === root ? 1 : 2);
    expect(tx.ramRoleSession.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: "session",
        subjectUserId: identity.subjectUserId,
        accountOwnerId: "owner",
        roleId: "role",
        status: 1,
        revokedAt: null,
        expiresAt: { gt: expect.any(Date) },
        role: { accountOwnerId: "owner", status: 1 },
      },
      select: { id: true },
    });
    tx.ramRoleSession.findFirst.mockResolvedValue(null);
    await expect(assertIamAccountPrincipal(principal, client)).rejects.toMatchObject({ statusCode: 403 });
  });

  it.each([
    { ...root, subjectType: "assumed_role" as const },
    { ...root, assumedRoleId: "role", roleSessionId: "session" },
  ])("rejects incomplete or inconsistent role identity %#", async (principal) => {
    await expect(assertIamAccountPrincipal(principal, client)).rejects.toMatchObject({ statusCode: 403 });
    expect(tx.ramRoleSession.findFirst).not.toHaveBeenCalled();
  });

  it("rejects mismatched subjects before any persisted lookup", async () => {
    await expect(assertIamAccountPrincipal({ ...root, principalUserId: "other" }, client)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(tx.user.findFirst).not.toHaveBeenCalled();
  });
});
