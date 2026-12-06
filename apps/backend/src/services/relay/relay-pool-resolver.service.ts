import { RELAY_CAPABILITY_RESOLUTION_LIMITS } from "@/constant/relay-capability";
import type { Prisma, RelayChannel } from "@prisma/client";
import {
  parseRelayModelNameConstraint,
  RELAY_REQUEST_FORMATS,
  RELAY_REQUEST_FORMAT_ORDER,
  resolveModelId,
  type RelayConfiguredRequestFormat,
} from "@quyan/shared";
import { RELAY_CHANNEL_STATUS } from "@/constant/relay-channel";
import { BadRequestError } from "@/util/errors";
import logger from "@/util/logger";
import { parseRelayRequestFormats } from "@/util/relay";
import { RelayChannelRepository } from "@/store/relay/relay-channel.repository";
import type { RelayChannelStore } from "@/store/relay/relay-channel.store";
import { resolveEffectiveRelayPoolMembers } from "./utils/relay-pool-members.util";

export interface RelayPoolMemberGraph {
  memberChannelId: string;
  priority: number;
  weight: Prisma.Decimal | number;
  enabled: boolean;
  memberChannel?: RelayChannel | null;
}

export interface RelayPoolMemberOrderContext {
  /** An automatic proxy pool is an ancestor, so every eligible leaf must remain reachable. */
  expandAllEligibleMembers: boolean;
}

export type RelayPoolMemberOrderer = (
  pool: RelayChannel,
  members: RelayPoolMemberGraph[],
  context: RelayPoolMemberOrderContext,
) => Promise<RelayPoolMemberGraph[]>;

/** Fields needed for model capability discovery; upstream credentials are deliberately absent. */
export type RelayCapabilityChannel = Pick<
  RelayChannel,
  | "id"
  | "name"
  | "status"
  | "providerServiceEnabled"
  | "channelType"
  | "allowedFormats"
  | "allowedModels"
  | "modelMapping"
  | "routingConfig"
>;
export interface RelayCapabilityGraphNode extends RelayCapabilityChannel {
  poolMembers: Array<Pick<RelayPoolMemberGraph, "memberChannelId" | "priority" | "weight" | "enabled">>;
}
export interface RelayChannelGraphNode extends RelayChannel {
  poolMembers: RelayPoolMemberGraph[];
}
export type RelayRoutingGraph = ReadonlyMap<string, RelayChannelGraphNode>;

interface EffectiveChannelConstraints {
  formats: Set<RelayConfiguredRequestFormat>;
  allowedModelNames: string[] | null;
  modelMapping: Record<string, string>;
}

export interface RelayModelCatalogEntry {
  model?: string | null;
  provider?: string | null;
  supportedFormats?: string | null;
}

export interface RelayPoolResolverContext<TModel extends RelayModelCatalogEntry = RelayModelCatalogEntry> {
  graph: ReadonlyMap<string, RelayCapabilityGraphNode>;
  modelCatalog: readonly TModel[];
  includeDisabled?: boolean;
  /** Only present on a freshly admitted catalog snapshot; never caches authorization. */
  resolveCapabilityLeafCandidates?: (roots: string[]) => Promise<RelayCapabilityLeafCandidate[]>;
}

export interface RelayCapabilityLeafCandidate {
  resolvedChannel: RelayCapabilityGraphNode;
  routingChannelIds: string[];
}

export interface RelayPoolResolverOptions {
  includeDisabled?: boolean;
}

export interface RelayChannelModelCapability {
  leafChannelId: string;
  catalogModelName: string;
  requestModelId: string;
  supportedRequestFormats: RelayConfiguredRequestFormat[];
  modelMapping: Record<string, string>;
}

/**
 * A resolved physical leaf paired with the logical channel selected by the
 * caller. Public history must use the display channel, never the leaf.
 */
export interface RelayResolvedChannelCandidate {
  resolvedChannel: RelayChannel;
  /** Logical route root, retained for internal diagnostics. */
  displayChannel: RelayChannel;
  /** User-facing billable channel. For automatic pools this is the direct pooled parent. */
  billingChannel?: RelayChannel;
  /** Internal root-to-leaf identity, including legacy pooled members; never exposed in DTOs. */
  routingChannelIds?: string[];
  /** Same root/leaf constraints share one attempt after path exclusions have been applied. */
  routingKey?: string;
}

interface ResolvedLeafPath<TChannel extends RelayCapabilityGraphNode = RelayChannelGraphNode> {
  channel: TChannel;
  constraints: EffectiveChannelConstraints;
  ancestorChannelIds: string[];
}

export class RelayPoolResolverService {
  private static instance: RelayPoolResolverService;

  private constructor(
    private readonly relayChannelRepository: RelayChannelStore = RelayChannelRepository.getInstance(),
  ) {}

  static getInstance(): RelayPoolResolverService {
    if (!this.instance) this.instance = new RelayPoolResolverService();
    return this.instance;
  }

  async preloadContext<TModel extends RelayModelCatalogEntry>(
    modelCatalog: readonly TModel[],
    options: RelayPoolResolverOptions = {},
  ): Promise<RelayPoolResolverContext<TModel>> {
    return { graph: await this.getGraph(options), modelCatalog, includeDisabled: options.includeDisabled === true };
  }

  async resolveChannelCapabilities<TModel extends RelayModelCatalogEntry>(
    channelId: string,
    context: RelayPoolResolverContext<TModel>,
    options: { preserveModelMappingPaths?: boolean } = {},
  ): Promise<RelayChannelModelCapability[]> {
    const channel = context.graph.get(channelId);
    if (!channel) return [];

    const paths = await this.resolveLeafPaths(
      channel,
      context.graph,
      this.initialConstraints(),
      undefined,
      new Set(),
      context.includeDisabled === true,
      false,
      { remaining: RELAY_CAPABILITY_RESOLUTION_LIMITS.traversalVisits },
    );
    const capabilities = new Map<string, RelayChannelModelCapability>();

    for (const path of paths) {
      for (const model of context.modelCatalog) {
        const catalogModelName = model.model?.trim() || "";
        const requestModelId = resolveModelId(model);
        if (!catalogModelName || !requestModelId) continue;
        if (
          path.constraints.allowedModelNames !== null &&
          !path.constraints.allowedModelNames.includes(catalogModelName)
        )
          continue;

        const supportedRequestFormats = parseRelayRequestFormats(model.supportedFormats).filter((format) =>
          path.constraints.formats.has(format),
        );
        if (supportedRequestFormats.length === 0) continue;

        // Catalog aliases must retain the complete ordered mapping on each path.
        // The default aggregation remains unchanged for existing capability consumers.
        const mappingSignature = options.preserveModelMappingPaths
          ? JSON.stringify(Object.entries(path.constraints.modelMapping))
          : "";
        const key = JSON.stringify([path.channel.id, catalogModelName, requestModelId, mappingSignature]);
        const existing = capabilities.get(key);
        if (existing) {
          existing.supportedRequestFormats = this.sortFormats([
            ...new Set([...existing.supportedRequestFormats, ...supportedRequestFormats]),
          ]);
          continue;
        }

        capabilities.set(key, {
          leafChannelId: path.channel.id,
          catalogModelName,
          requestModelId,
          supportedRequestFormats: this.sortFormats(supportedRequestFormats),
          modelMapping: path.constraints.modelMapping,
        });
      }
    }

    return [...capabilities.values()].sort(
      (left, right) =>
        left.catalogModelName.localeCompare(right.catalogModelName) ||
        left.requestModelId.localeCompare(right.requestModelId) ||
        left.leafChannelId.localeCompare(right.leafChannelId),
    );
  }

  /** Resolve caller-supplied credential-free snapshots without loading the routing repository.
   * Keep each path intact: merging by leaf/model would combine incompatible mappings and exclusions.
   */
  async resolveCapabilityLeafCandidates<TChannel extends RelayCapabilityGraphNode>(
    roots: readonly string[],
    graph: ReadonlyMap<string, TChannel>,
  ): Promise<Array<{ resolvedChannel: TChannel; routingChannelIds: string[] }>> {
    const candidates: Array<{ resolvedChannel: TChannel; routingChannelIds: string[] }> = [];
    const budget = { remaining: RELAY_CAPABILITY_RESOLUTION_LIMITS.traversalVisits };
    for (const id of new Set(roots)) {
      const root = graph.get(id);
      if (!root || root.status !== RELAY_CHANNEL_STATUS.ENABLED || root.providerServiceEnabled === false) continue;
      const paths = await this.resolveLeafPaths(
        root,
        graph,
        this.initialConstraints(),
        undefined,
        new Set(),
        false,
        false,
        budget,
      );
      for (const path of paths) {
        candidates.push({
          resolvedChannel: this.applyConstraints(path.channel, path.constraints),
          routingChannelIds: [...path.ancestorChannelIds, path.channel.id],
        });
      }
    }
    return candidates;
  }

  async resolveActiveLeaves(
    roots: Array<Pick<RelayChannel, "id"> | null | undefined>,
    orderMembers?: RelayPoolMemberOrderer,
  ): Promise<RelayChannel[]> {
    const candidates = await this.resolveActiveLeafCandidates(roots, orderMembers);
    const leaves = new Map<string, RelayChannel>();

    for (const candidate of candidates)
      leaves.set(this.getLeafConstraintSignature(candidate.resolvedChannel), candidate.resolvedChannel);

    return [...leaves.values()];
  }

  async preloadActiveRoutingGraph(): Promise<RelayRoutingGraph> {
    const { channels, members } = await this.relayChannelRepository.listActiveRoutingSources();
    const membersByPool = new Map<string, RelayPoolMemberGraph[]>();
    const childrenByPool = new Map<string, RelayChannel[]>();
    const add = <T>(index: Map<string, T[]>, key: string, value: T) => {
      const rows = index.get(key);
      if (rows) rows.push(value);
      else index.set(key, [value]);
    };
    for (const { relayChannelId, ...member } of members) add(membersByPool, relayChannelId, member);
    // Inactive children cannot resolve to a leaf in this graph, even if a legacy edge also names them.
    for (const channel of channels) if (channel.pooledParentId) add(childrenByPool, channel.pooledParentId, channel);
    return this.buildGraph(
      channels.map((channel) => ({
        ...channel,
        poolMembers: membersByPool.get(channel.id),
        pooledChildren: childrenByPool.get(channel.id),
      })),
    );
  }

  async resolveActiveLeafCandidates(
    roots: Array<Pick<RelayChannel, "id"> | null | undefined>,
    orderMembers?: RelayPoolMemberOrderer,
    graph?: RelayRoutingGraph,
  ): Promise<RelayResolvedChannelCandidate[]> {
    graph ??= await this.getGraph({});
    const candidates = new Map<string, RelayResolvedChannelCandidate>();

    for (const root of roots) {
      if (!root?.id) continue;
      const channel = graph.get(root.id);
      if (!channel) continue;
      const resolved = await this.resolveLeafPaths(channel, graph, this.initialConstraints(), orderMembers, new Set());
      for (const path of resolved) {
        const leaf = this.applyConstraints(path.channel, path.constraints);
        const signature = `${channel.id}\u0000${path.ancestorChannelIds.join("\u0000")}\u0000${this.getLeafConstraintSignature(leaf)}`;
        candidates.set(signature, {
          resolvedChannel: leaf,
          displayChannel: channel,
          routingChannelIds: [...path.ancestorChannelIds, leaf.id],
          routingKey: `${channel.id}\u0000${this.getLeafConstraintSignature(leaf)}`,
          billingChannel:
            leaf.pooledParentId && graph.get(leaf.pooledParentId)?.channelType === "pooled"
              ? graph.get(leaf.pooledParentId)!
              : channel,
        });
      }
    }

    return [...candidates.values()];
  }

  async resolveEffectiveAllowedModels(
    channelId: string,
    modelCatalog: Array<{ model?: string | null; supportedFormats?: string | null }>,
    options: RelayPoolResolverOptions = {},
  ): Promise<string[]> {
    const context = await this.preloadContext(modelCatalog, options);
    const capabilities = await this.resolveChannelCapabilities(channelId, context);
    return [...new Set(capabilities.map((capability) => capability.catalogModelName))].sort((left, right) =>
      left.localeCompare(right),
    );
  }

  /** @deprecated Use resolveEffectiveAllowedModels for final channel availability. */
  async inferAllowedModels(
    channelId: string,
    modelCatalog: Array<{ model?: string | null; supportedFormats?: string | null }>,
  ): Promise<string[]> {
    return this.resolveEffectiveAllowedModels(channelId, modelCatalog);
  }

  private async getGraph(options: RelayPoolResolverOptions): Promise<Map<string, RelayChannelGraphNode>> {
    const channels = options.includeDisabled
      ? await this.relayChannelRepository.listVisible()
      : await this.relayChannelRepository.listActive();
    return this.buildGraph(channels);
  }

  private buildGraph(
    channels: Array<RelayChannel & { poolMembers?: RelayPoolMemberGraph[]; pooledChildren?: RelayChannel[] }>,
  ): Map<string, RelayChannelGraphNode> {
    const graph = new Map(
      channels.map((channel) => [channel.id, { ...channel, poolMembers: resolveEffectiveRelayPoolMembers(channel) }]),
    );

    // Pool relations only store member IDs. Hydrate the in-memory graph reference once so ordering
    // callbacks can use the same leaf multiplier and health configuration that routing will use.
    for (const channel of graph.values())
      channel.poolMembers = channel.poolMembers.map((member) => ({
        ...member,
        memberChannel: graph.get(member.memberChannelId) ?? null,
      }));
    return graph;
  }

  private async resolveLeafPaths<TChannel extends RelayCapabilityGraphNode>(
    channel: TChannel,
    graph: ReadonlyMap<string, TChannel>,
    inherited: EffectiveChannelConstraints,
    orderMembers:
      | ((
          pool: TChannel,
          members: TChannel["poolMembers"],
          context: RelayPoolMemberOrderContext,
        ) => Promise<TChannel["poolMembers"]>)
      | undefined,
    ancestors: Set<string>,
    includeDisabled = false,
    expandAllEligibleMembers = false,
    budget?: { remaining: number },
  ): Promise<ResolvedLeafPath<TChannel>[]> {
    if (budget && (--budget.remaining < 0 || ancestors.size > RELAY_CAPABILITY_RESOLUTION_LIMITS.poolDepth))
      throw new BadRequestError("Capability graph exceeds safe traversal limits", undefined, {
        messageKey: "errors.badRequest",
      });
    if (ancestors.has(channel.id))
      throw new BadRequestError(`Relay channel pool cycle detected at '${channel.name}'`, undefined, {
        messageKey: "relay.poolCycle",
      });

    const constraints = this.mergeConstraints(inherited, channel);
    if (!["pooled", "automatic-proxy-pool"].includes(channel.channelType || "standalone"))
      return [{ channel, constraints, ancestorChannelIds: [...ancestors] }];

    const nextAncestors = new Set(ancestors).add(channel.id);
    const enabledMembers = channel.poolMembers.filter(
      (member) => member.enabled !== false && graph.has(member.memberChannelId),
    );
    const childPathsMustRemainReachable = expandAllEligibleMembers || channel.channelType === "automatic-proxy-pool";
    const orderedMembers = orderMembers
      ? await orderMembers(channel, enabledMembers, {
          expandAllEligibleMembers: childPathsMustRemainReachable,
        })
      : [...enabledMembers].sort((left, right) => left.priority - right.priority);
    const leaves: ResolvedLeafPath<TChannel>[] = [];

    for (const member of orderedMembers) {
      const memberChannel = graph.get(member.memberChannelId);
      if (
        !memberChannel ||
        (!includeDisabled &&
          (memberChannel.status !== RELAY_CHANNEL_STATUS.ENABLED || memberChannel.providerServiceEnabled === false))
      )
        continue;
      leaves.push(
        ...(await this.resolveLeafPaths(
          memberChannel,
          graph,
          constraints,
          orderMembers,
          nextAncestors,
          includeDisabled,
          childPathsMustRemainReachable,
          budget,
        )),
      );
    }

    return leaves;
  }

  private initialConstraints(): EffectiveChannelConstraints {
    return { formats: new Set(RELAY_REQUEST_FORMATS), allowedModelNames: null, modelMapping: {} };
  }

  private mergeConstraints(
    inherited: EffectiveChannelConstraints,
    channel: RelayCapabilityChannel,
  ): EffectiveChannelConstraints {
    const isPool = ["pooled", "automatic-proxy-pool"].includes(channel.channelType || "standalone");
    // Logical pools have no upstream protocol of their own. Their persisted
    // allowedFormats value is historical management metadata, not a routing
    // restriction: applying it to every leaf can turn an automatic pool with
    // Responses-capable children into a deny-all route. Only execution leaves
    // constrain formats; a pool's visible formats are derived from those
    // reachable leaves.
    const channelFormats = isPool
      ? new Set(RELAY_REQUEST_FORMATS)
      : new Set(parseRelayRequestFormats(channel.allowedFormats));
    const formats = new Set([...inherited.formats].filter((format) => channelFormats.has(format)));
    // A physical pooled member is still the execution leaf. Its model
    // whitelist and mapping are therefore part of the effective capability;
    // otherwise `/v1/models` advertises models that the selected upstream
    // cannot serve and routing loses the member's model alias.
    const ownAllowedModelNames = this.getManualAllowedModelNames(channel);

    return {
      formats,
      allowedModelNames: this.intersectAllowedModelNames(inherited.allowedModelNames, ownAllowedModelNames),
      modelMapping: {
        ...inherited.modelMapping,
        ...((channel.modelMapping as Record<string, string> | null) ?? {}),
      },
    };
  }

  private getManualAllowedModelNames(channel: RelayCapabilityChannel): string[] | null {
    const routingConfig = channel.routingConfig as Record<string, unknown> | null;
    const mode = typeof routingConfig?.allowedModelsMode === "string" ? routingConfig.allowedModelsMode : "";
    const isManual = mode === "manual" || (mode !== "all" && mode !== "auto" && Boolean(channel.allowedModels));
    if (!isManual) return null;

    const constraint = parseRelayModelNameConstraint(channel.allowedModels);
    if (constraint.kind === "restricted") return constraint.values;
    if (constraint.kind === "malformed") {
      logger.warn("Invalid allowedModels in channel config, fallback to allow-all", {
        channelId: channel.id,
        source: "relay-pool-resolver",
      });
      return null;
    }

    return mode === "manual" ? [] : null;
  }

  private intersectAllowedModelNames(left: string[] | null, right: string[] | null): string[] | null {
    if (left === null) return right;
    if (right === null) return left;
    const rightSet = new Set(right);
    return left.filter((name) => rightSet.has(name));
  }

  private applyConstraints<TChannel extends RelayCapabilityChannel>(
    channel: TChannel,
    constraints: EffectiveChannelConstraints,
  ): TChannel {
    const routingConfig = (channel.routingConfig as Record<string, unknown> | null) ?? {};
    return {
      ...channel,
      allowedFormats: constraints.formats.size === 0 ? "none" : [...constraints.formats].join(","),
      allowedModels: constraints.allowedModelNames === null ? null : JSON.stringify(constraints.allowedModelNames),
      modelMapping: constraints.modelMapping as Prisma.JsonObject,
      routingConfig: {
        ...routingConfig,
        allowedModelsMode: constraints.allowedModelNames === null ? "all" : "manual",
      } as Prisma.JsonObject,
    };
  }

  private getLeafConstraintSignature(channel: RelayChannel): string {
    const formats = this.sortFormats(parseRelayRequestFormats(channel.allowedFormats));
    const models = this.getManualAllowedModelNames(channel);
    // Equal-specificity wildcard rules use insertion order, so reversed entries
    // represent different routing attempts even when every key/value is identical.
    const mapping = Object.entries((channel.modelMapping as Record<string, string> | null) ?? {});
    return JSON.stringify([channel.id, formats, models, mapping]);
  }

  private sortFormats(formats: RelayConfiguredRequestFormat[]): RelayConfiguredRequestFormat[] {
    return [...formats].sort(
      (left, right) => RELAY_REQUEST_FORMAT_ORDER.indexOf(left) - RELAY_REQUEST_FORMAT_ORDER.indexOf(right),
    );
  }
}
