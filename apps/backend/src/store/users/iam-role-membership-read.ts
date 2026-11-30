import { Prisma } from "@prisma/client";
import { prisma } from "@/config/database";
import { AccountStatus } from "@/util/auth/account-status";

/** Read only role IDs, never role documents, tokens or user credentials. Both branches
 * derive their account from the persisted active user, not the supplied group ID.
 * Keep this one live statement: no membership cache or cross-boundary proof reuse.
 */
export async function readIamUserRoleIds(userId: string, groupId?: string | null): Promise<string[]> {
  const active = AccountStatus.ACTIVE;
  const grouped = groupId
    ? Prisma.sql`
        UNION ALL
        SELECT b.roleId, 1 AS source
        FROM users u
        JOIN \`groups\` g ON g.id = u.groupId
        JOIN ram_group_role_bindings b ON b.groupId = g.id
        JOIN ram_roles r ON r.id = b.roleId
        WHERE u.id = ${userId} AND BINARY u.id = BINARY ${userId} AND u.status = ${active}
          AND BINARY u.groupId = BINARY ${groupId} AND g.status = ${active}
          AND (g.accountOwnerId IS NULL OR g.accountOwnerId = ''
            OR BINARY g.accountOwnerId = BINARY COALESCE(NULLIF(u.accountOwnerId, ''), u.id))
          AND BINARY b.accountOwnerId = BINARY COALESCE(NULLIF(u.accountOwnerId, ''), u.id)
          AND b.status = ${active} AND r.status = ${active}
          AND BINARY r.accountOwnerId = BINARY b.accountOwnerId`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<{ roleId: string }[]>(Prisma.sql`
    SELECT b.roleId, 0 AS source
    FROM users u
    JOIN ram_user_role_bindings b ON b.userId = u.id
    JOIN ram_roles r ON r.id = b.roleId
    WHERE u.id = ${userId} AND BINARY u.id = BINARY ${userId} AND u.status = ${active}
      AND BINARY b.accountOwnerId = BINARY COALESCE(NULLIF(u.accountOwnerId, ''), u.id)
      AND b.status = ${active} AND r.status = ${active}
      AND BINARY r.accountOwnerId = BINARY b.accountOwnerId
    ${grouped}
    ORDER BY source, roleId
  `);
  return [...new Set(rows.map((row) => row.roleId))];
}
