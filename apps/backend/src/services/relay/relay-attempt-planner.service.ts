import { filterBlockedAutomaticPoolCandidates } from "./relay-candidate-exclusions";
import type { RelayChannel } from "@prisma/client";
import type {
  RelayAttemptPlan,
  RelayFailoverRuntimeConfig,
  RelayTokenAvailabilityInput,
} from "./types/relay-proxy.types";
import type {
  RelayPoolMemberGraph,
  RelayRoutingGraph,
  RelayPoolMemberOrderContext,
  RelayResolvedChannelCandidate,
} from "./relay-pool-resolver.service";

import type { AutoProxyPoolConfig } from "@/services/system/config.service";

export interface RelayRoutingInputs {
  graph: RelayRoutingGraph;
  poolPolicy: AutoProxyPoolConfig;
}

export interface RelayAttemptPlannerHost {
  getTopLevelAttemptChannels(token: RelayTokenAvailabilityInput, graph?: RelayRoutingGraph): RelayChannel[];
  resolveActiveLeafCandidates(
    channels: RelayChannel[],
    orderMembers: (
      pool: RelayChannel,
      members: RelayPoolMemberGraph[],
      context?: RelayPoolMemberOrderContext,
    ) => Promise<RelayPoolMemberGraph[]>,
    graph?: RelayRoutingGraph,
  ): Promise<RelayResolvedChannelCandidate[]>;
  orderPooledMemberChannels(
    pool: RelayChannel,
    members: RelayPoolMemberGraph[],
    context?: RelayPoolMemberOrderContext,
  ): Promise<RelayPoolMemberGraph[]>;
  getFailoverRuntimeConfig(
    token: RelayTokenAvailabilityInput,
    poolPolicy?: AutoProxyPoolConfig,
  ): Promise<RelayFailoverRuntimeConfig>;
  getPoolFailoverRuntimeConfig(
    channel: RelayChannel,
    poolSize: number,
    poolPolicy?: AutoProxyPoolConfig,
  ): Promise<RelayFailoverRuntimeConfig>;
  isPriceFirstAutomaticPool(channel: RelayChannel | undefined): boolean;
  filterChannelsByCacheHitRate(
    relayToken: RelayTokenAvailabilityInput,
    channels: RelayResolvedChannelCandidate[],
    minCacheHitRate: number | null | undefined,
    minSamples: number,
    windowHours: number,
  ): Promise<RelayResolvedChannelCandidate[]>;
}

export interface BuildAttemptPlanParams {
  relayToken: RelayTokenAvailabilityInput;
  routing?: RelayRoutingInputs;
}

export class RelayAttemptPlannerService {
  constructor(private readonly host: RelayAttemptPlannerHost) {}

  async build(params: BuildAttemptPlanParams): Promise<RelayAttemptPlan> {
    const { relayToken, routing } = params;
    const topLevelChannels = this.host.getTopLevelAttemptChannels(relayToken, routing?.graph);
    const resolvedChannels = await this.host.resolveActiveLeafCandidates(
      topLevelChannels,
      (pool, members, context) => this.host.orderPooledMemberChannels(pool, members, context),
      routing?.graph,
    );
    const channels = filterBlockedAutomaticPoolCandidates(
      resolvedChannels,
      relayToken.blockedAutomaticProxyPoolChannelIds,
    );
    const tokenFailoverConfig = await this.host.getFailoverRuntimeConfig(relayToken, routing?.poolPolicy);
    const cacheFilteredChannels = await this.host.filterChannelsByCacheHitRate(
      relayToken,
      channels,
      tokenFailoverConfig.minCacheHitRate,
      tokenFailoverConfig.cacheHitRateMinSamples,
      tokenFailoverConfig.cacheHitRateWindowHours,
    );
    const singleTopLevelChannel = topLevelChannels.length === 1 ? topLevelChannels[0] : undefined;
    if (singleTopLevelChannel?.channelType === "automatic-proxy-pool") {
      return {
        channels: cacheFilteredChannels,
        failoverConfig: {
          ...(await this.host.getPoolFailoverRuntimeConfig(
            singleTopLevelChannel,
            channels.length,
            routing?.poolPolicy,
          )),
          ...(tokenFailoverConfig.maxAcceptedChannelMultiplier == null
            ? {}
            : { maxAcceptedChannelMultiplier: tokenFailoverConfig.maxAcceptedChannelMultiplier }),
          ...(tokenFailoverConfig.minCacheHitRate == null
            ? {}
            : {
                minCacheHitRate: tokenFailoverConfig.minCacheHitRate,
                cacheHitRateMinSamples: tokenFailoverConfig.cacheHitRateMinSamples,
                cacheHitRateWindowHours: tokenFailoverConfig.cacheHitRateWindowHours,
              }),
        },
        allowStickyFailover: !this.host.isPriceFirstAutomaticPool(singleTopLevelChannel),
      };
    }
    if (tokenFailoverConfig.enabled || !singleTopLevelChannel || singleTopLevelChannel.channelType !== "pooled")
      return {
        channels: cacheFilteredChannels,
        failoverConfig: tokenFailoverConfig,
        allowStickyFailover: !this.host.isPriceFirstAutomaticPool(singleTopLevelChannel),
      };
    return {
      channels: cacheFilteredChannels,
      failoverConfig: await this.host.getPoolFailoverRuntimeConfig(
        singleTopLevelChannel,
        channels.length,
        routing?.poolPolicy,
      ),
      allowStickyFailover: !this.host.isPriceFirstAutomaticPool(singleTopLevelChannel),
    };
  }
}
