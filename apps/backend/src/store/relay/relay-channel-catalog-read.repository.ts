import { prisma } from "@/config/database";
import { isDeepStrictEqual as same } from "node:util";
import type { Prisma } from "@prisma/client";
import type { IamPrincipal } from "@quyan/shared";
import { IAM_AUTHORIZATION_LIMITS } from "@/iam/authorization-limits";
import { RELAY_CAPABILITY_RESOLUTION_LIMITS } from "@/constant/relay-capability";
import { RELAY_CHANNEL_STATUS } from "@/constant/relay-channel";
import { DEFAULT_RELAY_CONFIG } from "@/constant/relay-config";
import { relayChannelSelectionArn } from "@/iam/resources/relay-channel-selection-resources";
import { isRelayChannelVisible } from "@/util/relay/relay-channel-visibility.util";
import type { RelayPoolResolverContext } from "@/services/relay/relay-pool-resolver.service";
import { RelayPoolResolverService } from "@/services/relay/relay-pool-resolver.service";
import { RelayCatalogGraphCache } from "./relay-catalog-graph-cache";
import { readIamPersonalCollection } from "../users/iam-personal-collection-read";
import { assertIamAccountPrincipal, iamAccountDenied } from "../users/iam-account-principal";
import { relayChannelVisibilityPrincipal, relayChannelTargetVisibility } from "./relay-channel-visibility-principal";
import { metadataSelect, relayCatalogSourceSelect, type RelayCatalogSource } from "./relay-catalog-source";
export { relayCatalogSourceSelect, type RelayCatalogSource } from "./relay-catalog-source";
export type RelayCatalogSnapshot = {
  sources: readonly RelayCatalogSource[];
  context: RelayPoolResolverContext;
  poolVisibility: "anonymous-range" | "hidden";
};
export type RelayCatalogVisibilityTarget = {
  userId: string;
  /** Re-prove the actor's managed-user Action and deployment ceiling before target identity reads. */
  authorize: (tx: Prisma.TransactionClient) => Promise<void>;
};
/** Internal inspection scope, derived from admitted token drafts rather than public pagination. */
export type RelayCatalogReadScope = {
  rootIds: readonly string[];
  includeModelCatalog: boolean;
};
export class RelayChannelCatalogReadRepository {
  private static instance: RelayChannelCatalogReadRepository;
  static getInstance() {
    return (this.instance ??= new RelayChannelCatalogReadRepository());
  }
  async targetMetadata(principal: IamPrincipal, userId: string) {
    // Identifier/owner metadata selects the trusted authorization boundary; no label or credential is read.
    await assertIamAccountPrincipal(principal);
    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true, accountOwnerId: true },
    });
    if (!target || target.id !== userId || target.status !== 1) throw iamAccountDenied();
    return target;
  }
  async targetSnapshot(principal: IamPrincipal, userId: string, authorize: () => Promise<void>) {
    await authorize();
    return relayChannelTargetVisibility(principal, userId, prisma);
  }
  async read<T>(
    principal: IamPrincipal,
    decide: (resources: readonly string[]) => Promise<readonly string[]>,
    recheck: () => Promise<void>,
    project?: (snapshot: RelayCatalogSnapshot) => Promise<T>,
    target?: RelayCatalogVisibilityTarget,
    scope?: RelayCatalogReadScope,
  ): Promise<T | undefined> {
    return readIamPersonalCollection(principal, decide, recheck, async (tx, checkedDecide) => {
      const limit = IAM_AUTHORIZATION_LIMITS.resourcesPerRequest;
      // Only expand admitted pools. Both legacy members and strict children are needed;
      // the existing effective-member projection still owns override/enabled semantics.
      const scanRoots = async (authorize: boolean, admittedIds: readonly string[] = []) => {
        const admittedSet = new Set(admittedIds);
        const poolTypes = ["pooled", "automatic-proxy-pool"];
        const rows: Prisma.RelayChannelGetPayload<{ select: typeof metadataSelect }>[] = [],
          admitted: string[] = [],
          topology: Array<{ id: string; memberIds: string[] }> = [];
        const seen = new Set<string>();
        let frontier = [...new Set(scope!.rootIds)].sort();
        while (frontier.length) {
          if (seen.size + frontier.length > RELAY_CAPABILITY_RESOLUTION_LIMITS.channelNodes) throw iamAccountDenied();
          const next = new Set<string>();
          for (let offset = 0; offset < frontier.length; offset += limit) {
            await recheck();
            const ids = frontier.slice(offset, offset + limit);
            ids.forEach((id) => seen.add(id));
            const batch = await tx.relayChannel.findMany({
              // A scoped model-mapping inspection may contain a channel that was
              // removed from supply after the token was saved. Keep the active
              // record in the authorized snapshot so the old mapping can be
              // opened and repaired. Capability resolution still excludes it
              // from executable routes.
              where: { id: { in: ids }, status: RELAY_CHANNEL_STATUS.ENABLED },
              select: metadataSelect,
              orderBy: { id: "asc" },
            });
            const outcomes = authorize
              ? await checkedDecide(batch.map((row) => relayChannelSelectionArn(principal.accountOwnerId, row.id)))
              : batch.map((row) => (admittedSet.has(row.id) ? "Allow" : "ImplicitDeny"));
            const allowedRows = batch.filter((_, index) => outcomes[index] === "Allow");
            const allowed = allowedRows.map((row) => row.id);
            rows.push(...batch);
            admitted.push(...allowed);
            const poolIds = allowedRows.filter((row) => poolTypes.includes(row.channelType)).map((row) => row.id);
            if (!poolIds.length) continue;
            const pools = await tx.relayChannel.findMany({
              where: { id: { in: poolIds }, channelType: { in: poolTypes } },
              select: {
                id: true,
                poolMembers: {
                  select: { memberChannelId: true },
                  orderBy: { memberChannelId: "asc" },
                  take: RELAY_CAPABILITY_RESOLUTION_LIMITS.channelNodes + 1,
                },
                pooledChildren: {
                  select: { id: true },
                  orderBy: { id: "asc" },
                  take: RELAY_CAPABILITY_RESOLUTION_LIMITS.channelNodes + 1,
                },
              },
              orderBy: { id: "asc" },
            });
            for (const pool of pools) {
              const memberIds = [
                ...new Set([
                  ...pool.poolMembers.map((edge) => edge.memberChannelId),
                  ...pool.pooledChildren.map((child) => child.id),
                ]),
              ].sort();
              if (memberIds.length > RELAY_CAPABILITY_RESOLUTION_LIMITS.channelNodes) throw iamAccountDenied();
              topology.push({ id: pool.id, memberIds });
              memberIds.forEach((id) => {
                if (!seen.has(id)) next.add(id);
              });
            }
          }
          frontier = [...next].filter((id) => !seen.has(id)).sort();
        }
        return { rows: rows.sort((a, b) => a.id.localeCompare(b.id)), admitted, topology };
      };
      const scan = async (authorize: boolean) => {
        const rows: Prisma.RelayChannelGetPayload<{ select: typeof metadataSelect }>[] = [],
          admitted: string[] = [];
        let after: string | undefined;
        for (;;) {
          await recheck();
          const batch = await tx.relayChannel.findMany({
            where: {
              status: RELAY_CHANNEL_STATUS.ENABLED,
              providerServiceEnabled: true,
              ...(after ? { id: { gt: after } } : {}),
            },
            select: metadataSelect,
            orderBy: { id: "asc" },
            take: limit,
          });
          if (!batch.length) break;
          if (rows.length + batch.length > RELAY_CAPABILITY_RESOLUTION_LIMITS.channelNodes) throw iamAccountDenied();
          if (authorize) {
            const outcomes = await checkedDecide(
              batch.map((row) => relayChannelSelectionArn(principal.accountOwnerId, row.id)),
            );
            batch.forEach((row, i) => {
              if (outcomes[i] === "Allow") admitted.push(row.id);
            });
          }
          rows.push(...batch);
          after = batch[batch.length - 1]!.id;
          if (batch.length < limit) break;
        }
        return { rows, admitted };
      };
      const initial = scope ? await scanRoots(true) : await scan(true);
      const initialRows = new Map(initial.rows.map((row) => [row.id, row]));
      // Shadow observes admission only; it does not hydrate any labels, model graph, or prices.
      if (!project) return undefined;
      const readVisibility = async () => {
        const identity = await relayChannelVisibilityPrincipal(principal, tx);
        if (target) await target.authorize(tx);
        const targetIdentity = target ? await relayChannelTargetVisibility(principal, target.userId, tx) : undefined,
          rows: { id: string; visibilityMode: string; visibilityConfig: Prisma.JsonValue }[] = [];
        for (let offset = 0; offset < initial.admitted.length; offset += limit) {
          const ids = initial.admitted.slice(offset, offset + limit);
          const batch = await tx.relayChannel.findMany({
            where: { id: { in: ids } },
            select: { id: true, visibilityMode: true, visibilityConfig: true },
            orderBy: { id: "asc" },
          });
          if (batch.length !== ids.length) throw iamAccountDenied();
          rows.push(...batch);
        }
        const visibleTo = (row: (typeof rows)[number], subject: typeof identity) =>
          subject.managementBypass ||
          isRelayChannelVisible(row, { id: subject.user.id, groupId: subject.user.groupId, roleIds: subject.roleIds });
        return {
          identity,
          targetIdentity,
          rows,
          ids: rows
            .filter(
              (row) =>
                row.visibilityMode !== "hidden" &&
                visibleTo(row, identity) &&
                (!targetIdentity || visibleTo(row, targetIdentity.visibility)),
            )
            .map((row) => row.id),
        };
      };
      const visibility = await readVisibility();
      const readSources = async () => {
        const rows: RelayCatalogSource[] = [];
        for (let offset = 0; offset < visibility.ids.length; offset += limit) {
          await recheck();
          const ids = visibility.ids.slice(offset, offset + limit);
          const batch = await tx.relayChannel.findMany({
            where: { id: { in: ids } },
            select: relayCatalogSourceSelect,
            orderBy: { id: "asc" },
          });
          if (
            batch.length !== ids.length ||
            batch.some(
              (row) =>
                !same(initialRows.get(row.id), {
                  id: row.id,
                  status: row.status,
                  providerServiceEnabled: row.providerServiceEnabled,
                  updateTime: row.updateTime,
                  channelType: row.channelType,
                }),
            )
          )
            throw iamAccountDenied();
          rows.push(...batch);
        }
        return rows;
      };
      const sources = await readSources();
      if (sources.some((row) => row.poolMembers.length > RELAY_CAPABILITY_RESOLUTION_LIMITS.channelNodes))
        throw iamAccountDenied();
      const graph = await RelayCatalogGraphCache.getInstance().get(sources);
      if (
        [...graph.values()].reduce((count, row) => count + row.poolMembers.length, 0) >
        RELAY_CAPABILITY_RESOLUTION_LIMITS.traversalVisits
      )
        throw iamAccountDenied();
      const readModels = () =>
        tx.modelPricing.findMany({
          where: { status: 1 },
          select: { id: true, status: true, updateTime: true, model: true, provider: true, supportedFormats: true },
          orderBy: { id: "asc" },
        });
      const readConfig = () =>
        tx.relayConfig.findFirst({
          where: { status: 1 },
          orderBy: [{ updateTime: "desc" }, { id: "desc" }],
          select: { id: true, status: true, updateTime: true, apiCatalogPoolVisibility: true },
        });
      const includeCatalog = scope?.includeModelCatalog !== false;
      const models = sources.length && includeCatalog ? await readModels() : [],
        config = sources.length && includeCatalog ? await readConfig() : null;
      const poolVisibility = config?.apiCatalogPoolVisibility ?? DEFAULT_RELAY_CONFIG.apiCatalogPoolVisibility;
      if (poolVisibility !== "anonymous-range" && poolVisibility !== "hidden") throw iamAccountDenied();
      const result = await project({
        sources,
        context: {
          graph,
          modelCatalog: models,
          resolveCapabilityLeafCandidates: (roots) =>
            RelayCatalogGraphCache.getInstance().resolve(sources, graph, roots, (rootIds, currentGraph) =>
              RelayPoolResolverService.getInstance().resolveCapabilityLeafCandidates(rootIds, currentGraph),
            ),
        },
        poolVisibility,
      });
      if (
        !same(
          initial,
          scope ? await scanRoots(false, initial.admitted) : { ...(await scan(false)), admitted: initial.admitted },
        ) ||
        !same(visibility, await readVisibility()) ||
        !same(sources, await readSources()) ||
        (sources.length && includeCatalog && (!same(models, await readModels()) || !same(config, await readConfig())))
      )
        throw iamAccountDenied();
      return result;
    });
  }
}
