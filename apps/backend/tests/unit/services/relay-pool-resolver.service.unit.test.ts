import { RELAY_CAPABILITY_RESOLUTION_LIMITS } from "../../../src/constant/relay-capability";
import { filterBlockedAutomaticPoolCandidates } from "../../../src/services/relay/relay-candidate-exclusions";
import { describe, expect, it, vi } from "vitest";
import { RELAY_CHANNEL_STATUS } from "../../../src/constant/relay-channel";
import {
  RelayPoolResolverService,
  type RelayCapabilityGraphNode,
} from "../../../src/services/relay/relay-pool-resolver.service";
import { BadRequestError } from "../../../src/util/errors";
import { resolveMappedModel } from "../../../src/util/model-mapping.util";

const createChannel = (id: string, overrides: Record<string, unknown> = {}) =>
  ({
    id,
    name: id,
    status: RELAY_CHANNEL_STATUS.ENABLED,
    channelType: "standalone",
    allowedFormats: null,
    allowedModels: null,
    routingConfig: { allowedModelsMode: "all" },
    poolMembers: [],
    ...overrides,
  }) as any;

const createResolver = (channels: any[]) => {
  const relayChannelRepository = {
    listActive: vi.fn().mockResolvedValue(channels),
    listActiveRoutingSources: vi.fn(),
    listVisible: vi.fn().mockResolvedValue(channels),
  };
  const ResolverCtor = RelayPoolResolverService as unknown as new (...args: any[]) => RelayPoolResolverService;

  return { resolver: new ResolverCtor(relayChannelRepository), relayChannelRepository };
};

describe("RelayPoolResolverService", () => {
  it("uses one flat graph, keeping strict precedence, paths and billing equivalent", async () => {
    const edge = (memberChannelId: string, priority: number) => ({
      memberChannelId,
      priority,
      weight: 1,
      enabled: true,
    });
    const strictDisabled = createChannel("strict-disabled", {
      channelType: "pooled-member",
      pooledParentId: "pooled",
      pooledMemberEnabled: false,
    });
    const strictEnabled = createChannel("strict-enabled", {
      channelType: "pooled-member",
      pooledParentId: "pooled",
      pooledMemberEnabled: true,
      pooledPriority: 0,
      pooledWeight: 2,
    });
    const legacy = createChannel("legacy");
    const pooled = createChannel("pooled", {
      channelType: "pooled",
      poolMembers: [edge(strictDisabled.id, 0), edge(legacy.id, 1), edge(strictEnabled.id, 2), edge("inactive", 3)],
      pooledChildren: [strictEnabled, strictDisabled],
    });
    const automatic = createChannel("auto", { channelType: "automatic-proxy-pool", poolMembers: [edge(pooled.id, 0)] });
    const channels = [automatic, pooled, strictDisabled, strictEnabled, legacy];
    const { resolver, relayChannelRepository } = createResolver(channels);
    relayChannelRepository.listActiveRoutingSources.mockResolvedValue({
      channels: channels.map(({ poolMembers: _members, pooledChildren: _children, ...channel }) => channel),
      members: [automatic, pooled].flatMap((channel) =>
        channel.poolMembers.map((member: ReturnType<typeof edge>) => ({ ...member, relayChannelId: channel.id })),
      ),
    });
    const graph = await resolver.preloadActiveRoutingGraph();
    const project = (candidates: Awaited<ReturnType<typeof resolver.resolveActiveLeafCandidates>>) =>
      candidates.map((candidate) => [
        candidate.resolvedChannel.id,
        candidate.routingChannelIds,
        candidate.billingChannel?.id,
      ]);
    const candidates = project(await resolver.resolveActiveLeafCandidates([automatic], undefined, graph));
    expect(relayChannelRepository.listActiveRoutingSources).toHaveBeenCalledTimes(1);
    expect(relayChannelRepository.listActive).not.toHaveBeenCalled();
    expect(candidates).toEqual(project(await resolver.resolveActiveLeafCandidates([automatic])));
    expect(candidates).toEqual([
      [strictEnabled.id, [automatic.id, pooled.id, strictEnabled.id], pooled.id],
      [legacy.id, [automatic.id, pooled.id, legacy.id], automatic.id],
    ]);
  });

  it("discovers capabilities from a credential-free graph without loading routing records", async () => {
    const { resolver, relayChannelRepository } = createResolver([]);
    const graph = new Map<string, RelayCapabilityGraphNode>([
      [
        "root",
        {
          id: "root",
          name: "Root",
          status: 1,
          providerServiceEnabled: true,
          channelType: "pooled",
          allowedFormats: null,
          allowedModels: '["allowed-model"]',
          modelMapping: null,
          routingConfig: { allowedModelsMode: "manual" },
          poolMembers: [
            { memberChannelId: "leaf", priority: 0, weight: 1, enabled: true },
            { memberChannelId: "denied", priority: 1, weight: 1, enabled: true },
          ],
        },
      ],
      [
        "leaf",
        {
          id: "leaf",
          name: "Leaf",
          status: 1,
          providerServiceEnabled: true,
          channelType: "pooled-member",
          allowedFormats: "openai",
          allowedModels: '["allowed-model", "other-model"]',
          modelMapping: { request: "upstream-model" },
          routingConfig: { allowedModelsMode: "manual" },
          poolMembers: [],
        },
      ],
    ]);
    const capabilities = await resolver.resolveChannelCapabilities("root", {
      graph,
      modelCatalog: [
        { model: "allowed-model", provider: "model-id", supportedFormats: "openai" },
        { model: "other-model", supportedFormats: "openai" },
      ],
    });
    expect(capabilities).toEqual([
      {
        leafChannelId: "leaf",
        catalogModelName: "allowed-model",
        requestModelId: "model-id",
        supportedRequestFormats: ["openai-chat-completions"],
        modelMapping: { request: "upstream-model" },
      },
    ]);
    expect(relayChannelRepository.listActive).not.toHaveBeenCalled();
    expect(relayChannelRepository.listVisible).not.toHaveBeenCalled();
  });
  it("keeps constraints on a single admitted path through nested credential-free pools", async () => {
    const { resolver } = createResolver([]);
    const node = (id: string, overrides: Partial<RelayCapabilityGraphNode> = {}): RelayCapabilityGraphNode => ({
      id,
      name: id,
      status: 1,
      providerServiceEnabled: true,
      channelType: "standalone",
      allowedFormats: "openai",
      allowedModels: null,
      modelMapping: null,
      routingConfig: null,
      poolMembers: [],
      ...overrides,
    });
    const member = (memberChannelId: string) => ({ memberChannelId, priority: 0, weight: 1, enabled: true });
    const graph = new Map([
      [
        "root",
        node("root", { channelType: "automatic-proxy-pool", poolMembers: [member("branch-a"), member("branch-b")] }),
      ],
      [
        "branch-a",
        node("branch-a", { channelType: "pooled", allowedModels: '["a"]', poolMembers: [member("leaf-a")] }),
      ],
      [
        "branch-b",
        node("branch-b", { channelType: "pooled", allowedModels: '["b"]', poolMembers: [member("leaf-b")] }),
      ],
      ["leaf-a", node("leaf-a", { allowedModels: '["b"]' })],
      ["leaf-b", node("leaf-b", { allowedModels: '["a"]' })],
    ]);
    expect(
      await resolver.resolveChannelCapabilities("root", {
        graph,
        modelCatalog: [
          { model: "a", supportedFormats: "openai" },
          { model: "b", supportedFormats: "openai" },
        ],
      }),
    ).toEqual([]);
  });

  it("excludes standalone automatic members by leaf ID without changing billing", async () => {
    const direct = createChannel("direct");
    const keep = createChannel("keep");
    const root = createChannel("automatic", {
      channelType: "automatic-proxy-pool",
      poolMembers: [
        { memberChannelId: direct.id, enabled: true, priority: 0, weight: 1 },
        { memberChannelId: keep.id, enabled: true, priority: 1, weight: 1 },
      ],
    });
    const { resolver } = createResolver([root, direct, keep]);
    const candidates = await resolver.resolveActiveLeafCandidates([root]);
    expect(candidates[0]?.billingChannel?.id).toBe(root.id);
    expect(
      filterBlockedAutomaticPoolCandidates(candidates, [direct.id]).map((item) => item.resolvedChannel.id),
    ).toEqual([keep.id]);
  });

  it.each([true, false])("excludes nested pooled members (strict parent: %s)", async (strict) => {
    const leaf = createChannel("leaf", strict ? { channelType: "pooled-member", pooledParentId: "inner" } : {});
    const inner = createChannel("inner", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: leaf.id, enabled: true, priority: 0, weight: 1 }],
    });
    const root = createChannel("automatic", {
      channelType: "automatic-proxy-pool",
      poolMembers: [{ memberChannelId: inner.id, enabled: true, priority: 0, weight: 1 }],
    });
    const { resolver } = createResolver([root, inner, leaf]);
    const candidates = await resolver.resolveActiveLeafCandidates([root]);
    expect(candidates[0]?.resolvedChannel.id).toBe(leaf.id);
    expect(candidates[0]?.billingChannel?.id).toBe(strict ? inner.id : root.id);
    expect(filterBlockedAutomaticPoolCandidates(candidates, [inner.id])).toEqual([]);
  });

  it("retains an unblocked path when a shared leaf is also reached through a blocked pool", async () => {
    const leaf = createChannel("leaf");
    const edge = (id: string) => ({ memberChannelId: id, enabled: true, priority: 0, weight: 1 });
    const blocked = createChannel("blocked", { channelType: "pooled", poolMembers: [edge(leaf.id)] });
    const keep = createChannel("keep", { channelType: "pooled", poolMembers: [edge(leaf.id)] });
    const root = createChannel("automatic", {
      channelType: "automatic-proxy-pool",
      poolMembers: [edge(keep.id), edge(blocked.id)],
    });
    const { resolver } = createResolver([root, blocked, keep, leaf]);
    const candidates = await resolver.resolveActiveLeafCandidates([root]);
    expect(candidates).toHaveLength(2);
    expect(filterBlockedAutomaticPoolCandidates(candidates, [])).toHaveLength(1);
    const filtered = filterBlockedAutomaticPoolCandidates(candidates, [blocked.id]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.routingChannelIds).toContain(keep.id);
  });

  it("retains reversed wildcard precedence through candidate filtering and active leaf deduplication", async () => {
    const leaf = createChannel("leaf");
    const edge = (memberChannelId: string) => ({ memberChannelId, enabled: true, priority: 0, weight: 1 });
    const first = createChannel("first", {
      channelType: "pooled",
      poolMembers: [edge(leaf.id)],
      modelMapping: { "z*": "missing", "*a": "model-a" },
    });
    const second = createChannel("second", {
      channelType: "pooled",
      poolMembers: [edge(leaf.id)],
      modelMapping: { "*a": "model-a", "z*": "missing" },
    });
    const duplicate = createChannel("duplicate", {
      channelType: "pooled",
      poolMembers: [edge(leaf.id)],
      modelMapping: { "*a": "model-a", "z*": "missing" },
    });
    const root = createChannel("root", {
      channelType: "automatic-proxy-pool",
      poolMembers: [edge(first.id), edge(second.id), edge(duplicate.id)].map((member, priority) => ({
        ...member,
        priority,
      })),
    });
    const { resolver } = createResolver([root, first, second, duplicate, leaf]);
    const candidates = await resolver.resolveActiveLeafCandidates([root]);
    expect(candidates).toHaveLength(3);
    expect(candidates[0].routingKey).not.toBe(candidates[1].routingKey);
    expect(candidates[1].routingKey).toBe(candidates[2].routingKey);
    const retained = filterBlockedAutomaticPoolCandidates(candidates, []);
    expect(retained).toHaveLength(2);
    expect(
      retained.map(({ resolvedChannel }) =>
        resolveMappedModel("za", resolvedChannel.modelMapping as Record<string, string>),
      ),
    ).toEqual(["missing", "model-a"]);
    const unblocked = filterBlockedAutomaticPoolCandidates(candidates, [second.id]);
    expect(unblocked).toHaveLength(2);
    expect(unblocked[1].routingChannelIds).toContain(duplicate.id);
    const leaves = await resolver.resolveActiveLeaves([root]);
    expect(leaves).toHaveLength(2);
    expect(leaves.map((channel) => resolveMappedModel("za", channel.modelMapping as Record<string, string>))).toEqual([
      "missing",
      "model-a",
    ]);
  });

  it("recursively resolves enabled nested pools into standalone leaves", async () => {
    const leaf = createChannel("leaf");
    const innerPool = createChannel("inner", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const outerPool = createChannel("outer", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: innerPool.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([outerPool, innerPool, leaf]);

    const leaves = await resolver.resolveActiveLeaves([outerPool]);

    expect(leaves.map((channel) => channel.id)).toEqual([leaf.id]);
  });

  it("preserves the configured root as the display channel for a pooled leaf", async () => {
    const leaf = createChannel("leaf");
    const pool = createChannel("pool", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([pool, leaf]);

    const candidates = await resolver.resolveActiveLeafCandidates([pool]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.resolvedChannel.id).toBe(leaf.id);
    expect(candidates[0]?.displayChannel.id).toBe(pool.id);
  });

  it("skips disabled edges and channels absent from the active graph", async () => {
    const activeLeaf = createChannel("active-leaf");
    const inactiveLeaf = createChannel("inactive-leaf", { status: RELAY_CHANNEL_STATUS.DISABLED });
    const pool = createChannel("pool", {
      channelType: "pooled",
      poolMembers: [
        { memberChannelId: "disabled-edge", priority: 0, weight: 1, enabled: false },
        { memberChannelId: inactiveLeaf.id, priority: 1, weight: 1, enabled: true },
        { memberChannelId: activeLeaf.id, priority: 2, weight: 1, enabled: true },
      ],
    });
    const { resolver } = createResolver([pool, activeLeaf]);

    const leaves = await resolver.resolveActiveLeaves([pool]);

    expect(leaves.map((channel) => channel.id)).toEqual([activeLeaf.id]);
  });

  it("resolves disabled channels only when explicitly using the visible graph", async () => {
    const disabledLeaf = createChannel("disabled-leaf", { status: RELAY_CHANNEL_STATUS.DISABLED });
    const { resolver, relayChannelRepository } = createResolver([]);
    relayChannelRepository.listVisible.mockResolvedValue([disabledLeaf]);
    const catalog = [{ model: "Disabled Model", provider: "disabled-model", supportedFormats: "openai" }];

    await expect(resolver.resolveEffectiveAllowedModels(disabledLeaf.id, catalog)).resolves.toEqual([]);
    await expect(
      resolver.resolveEffectiveAllowedModels(disabledLeaf.id, catalog, { includeDisabled: true }),
    ).resolves.toEqual(["Disabled Model"]);
    expect(relayChannelRepository.listActive).toHaveBeenCalledTimes(1);
    expect(relayChannelRepository.listVisible).toHaveBeenCalledTimes(1);
  });

  it("derives pool formats from leaves while retaining manual model restrictions", async () => {
    const leaf = createChannel("leaf", {
      allowedFormats: "openai,anthropic",
      allowedModels: JSON.stringify(["gpt-4o", "claude-3-5-sonnet"]),
      routingConfig: { allowedModelsMode: "manual" },
    });
    const pool = createChannel("pool", {
      channelType: "pooled",
      allowedFormats: "openai",
      allowedModels: JSON.stringify(["gpt-4o", "gemini-2.0-flash"]),
      routingConfig: { allowedModelsMode: "manual" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([pool, leaf]);

    const [resolvedLeaf] = await resolver.resolveActiveLeaves([pool]);

    expect(resolvedLeaf.allowedFormats).toBe("openai-chat-completions,anthropic");
    expect(resolvedLeaf.allowedModels).toBe(JSON.stringify(["gpt-4o"]));
    expect((resolvedLeaf.routingConfig as any).allowedModelsMode).toBe("manual");
  });

  it("infers automatic proxy pool models from enabled member constraints", async () => {
    const compatibleLeaf = createChannel("compatible", {
      allowedFormats: "openai,anthropic",
      allowedModels: JSON.stringify(["gpt-4o", "claude-3-5-sonnet"]),
      routingConfig: { allowedModelsMode: "manual" },
    });
    const disabledLeaf = createChannel("disabled", { status: RELAY_CHANNEL_STATUS.DISABLED });
    const automaticPool = createChannel("automatic-pool", {
      channelType: "automatic-proxy-pool",
      allowedFormats: "openai",
      allowedModels: JSON.stringify(["gpt-4o"]),
      routingConfig: { allowedModelsMode: "manual" },
      poolMembers: [
        { memberChannelId: compatibleLeaf.id, priority: 0, weight: 1, enabled: true },
        { memberChannelId: disabledLeaf.id, priority: 1, weight: 1, enabled: true },
      ],
    });
    const { resolver } = createResolver([automaticPool, compatibleLeaf]);
    const catalog = [
      { model: "gpt-4o", provider: "gpt-4o", supportedFormats: "openai" },
      { model: "claude-3-5-sonnet", provider: "claude", supportedFormats: "anthropic" },
    ];

    await expect(resolver.resolveEffectiveAllowedModels(automaticPool.id, catalog)).resolves.toEqual(["gpt-4o"]);
  });

  it("does not treat all and auto modes as manual restrictions", async () => {
    const leaf = createChannel("leaf", {
      allowedModels: JSON.stringify(["gpt-4o"]),
      routingConfig: { allowedModelsMode: "manual" },
    });
    const pool = createChannel("pool", {
      channelType: "pooled",
      allowedModels: JSON.stringify(["should-not-restrict"]),
      routingConfig: { allowedModelsMode: "auto" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([pool, leaf]);

    const [resolvedLeaf] = await resolver.resolveActiveLeaves([pool]);

    expect(resolvedLeaf.allowedModels).toBe(JSON.stringify(["gpt-4o"]));
  });

  it("derives automatic-pool Responses capability from strict pooled members despite stale pool formats", async () => {
    const physicalMember = createChannel("physical-member", {
      channelType: "pooled-member",
      allowedFormats: "openai-responses",
      allowedModels: JSON.stringify(["GPT 4o"]),
      routingConfig: { allowedModelsMode: "manual" },
      modelMapping: { "gpt-4o": "member-gpt-4o" },
    });
    const logicalPool = createChannel("logical-pool", {
      channelType: "pooled",
      // A stale logical-pool value must not hide a physical Responses-capable
      // member from a CodeX automatic proxy pool.
      allowedFormats: "openai",
      routingConfig: { allowedModelsMode: "auto" },
      pooledChildren: [physicalMember],
    });
    const automaticPool = createChannel("automatic-pool", {
      channelType: "automatic-proxy-pool",
      allowedFormats: "openai",
      routingConfig: { allowedModelsMode: "auto" },
      poolMembers: [{ memberChannelId: logicalPool.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([automaticPool, logicalPool, physicalMember]);
    const context = await resolver.preloadContext([
      { model: "GPT 4o", provider: "gpt-4o", supportedFormats: "openai-responses" },
      { model: "GPT 4o mini", provider: "gpt-4o-mini", supportedFormats: "openai" },
    ]);

    await expect(resolver.resolveChannelCapabilities(automaticPool.id, context)).resolves.toEqual([
      {
        leafChannelId: physicalMember.id,
        catalogModelName: "GPT 4o",
        requestModelId: "gpt-4o",
        supportedRequestFormats: ["openai-responses"],
        modelMapping: { "gpt-4o": "member-gpt-4o" },
      },
    ]);
  });

  it("passes every nested pool through the orderer and honors its local selection", async () => {
    const selectedLeaf = createChannel("selected-leaf");
    const skippedLeaf = createChannel("skipped-leaf");
    const innerPool = createChannel("inner", {
      channelType: "pooled",
      poolMembers: [
        { memberChannelId: selectedLeaf.id, priority: 0, weight: 1, enabled: true },
        { memberChannelId: skippedLeaf.id, priority: 1, weight: 1, enabled: true },
      ],
    });
    const outerPool = createChannel("outer", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: innerPool.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([outerPool, innerPool, selectedLeaf, skippedLeaf]);
    const orderedPoolIds: string[] = [];

    const leaves = await resolver.resolveActiveLeaves([outerPool], async (pool, members) => {
      orderedPoolIds.push(pool.id);
      return members.slice(0, 1);
    });

    expect(orderedPoolIds).toEqual([outerPool.id, innerPool.id]);
    expect(leaves.map((channel) => channel.id)).toEqual([selectedLeaf.id]);
  });

  it("marks nested pooled members for full traversal beneath an automatic pool", async () => {
    const firstLeaf = createChannel("first-leaf");
    const secondLeaf = createChannel("second-leaf");
    const nestedPool = createChannel("nested-pool", {
      channelType: "pooled",
      poolMembers: [
        { memberChannelId: firstLeaf.id, priority: 0, weight: 1, enabled: true },
        { memberChannelId: secondLeaf.id, priority: 1, weight: 1, enabled: true },
      ],
    });
    const automaticPool = createChannel("automatic-pool", {
      channelType: "automatic-proxy-pool",
      poolMembers: [{ memberChannelId: nestedPool.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([automaticPool, nestedPool, firstLeaf, secondLeaf]);
    const contexts: Record<string, boolean> = {};

    const leaves = await resolver.resolveActiveLeaves([automaticPool], async (pool, members, context) => {
      contexts[pool.id] = context.expandAllEligibleMembers;
      return members;
    });

    expect(leaves.map((channel) => channel.id)).toEqual([firstLeaf.id, secondLeaf.id]);
    expect(contexts).toEqual({ [automaticPool.id]: true, [nestedPool.id]: true });
  });

  it("preserves distinct constraints for duplicate leaf paths", async () => {
    const leaf = createChannel("leaf");
    const openaiPool = createChannel("openai-pool", {
      channelType: "pooled",
      allowedFormats: "openai",
      allowedModels: JSON.stringify(["model-a"]),
      routingConfig: { allowedModelsMode: "manual" },
      modelMapping: { "request-a": "upstream-a" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const anthropicPool = createChannel("anthropic-pool", {
      channelType: "pooled",
      allowedFormats: "anthropic",
      allowedModels: JSON.stringify(["model-b"]),
      routingConfig: { allowedModelsMode: "manual" },
      modelMapping: { "request-b": "upstream-b" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const root = createChannel("root", {
      channelType: "pooled",
      poolMembers: [
        { memberChannelId: openaiPool.id, priority: 0, weight: 1, enabled: true },
        { memberChannelId: anthropicPool.id, priority: 1, weight: 1, enabled: true },
      ],
    });
    const { resolver } = createResolver([root, openaiPool, anthropicPool, leaf]);

    const leaves = await resolver.resolveActiveLeaves([root]);

    expect(leaves).toHaveLength(2);
    expect(
      leaves.map((channel) => ({
        formats: channel.allowedFormats,
        models: JSON.parse(channel.allowedModels as string),
        mapping: channel.modelMapping,
      })),
    ).toEqual([
      {
        formats: "openai-chat-completions,openai-responses,anthropic,gemini",
        models: ["model-a"],
        mapping: { "request-a": "upstream-a" },
      },
      {
        formats: "openai-chat-completions,openai-responses,anthropic,gemini",
        models: ["model-b"],
        mapping: { "request-b": "upstream-b" },
      },
    ]);
  });

  it("rejects direct and indirect pool cycles at runtime", async () => {
    const poolA = createChannel("pool-a", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: "pool-b", priority: 0, weight: 1, enabled: true }],
    });
    const poolB = createChannel("pool-b", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: poolA.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([poolA, poolB]);

    await expect(resolver.resolveActiveLeaves([poolA])).rejects.toThrow(BadRequestError);
  });

  it("infers only catalog models that are compatible with effective leaf constraints", async () => {
    const leaf = createChannel("leaf", {
      allowedFormats: "openai",
      allowedModels: JSON.stringify(["gpt-4o"]),
      routingConfig: { allowedModelsMode: "manual" },
    });
    const pool = createChannel("pool", {
      channelType: "pooled",
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([pool, leaf]);

    const models = await resolver.inferAllowedModels(pool.id, [
      { model: "gpt-4o", supportedFormats: "openai" },
      { model: "claude-3-5-sonnet", supportedFormats: "anthropic" },
      { model: "gpt-4o-mini", supportedFormats: "openai" },
    ]);

    expect(models).toEqual(["gpt-4o"]);
  });

  it("keeps request IDs separate from catalog names and inherits model mappings", async () => {
    const leaf = createChannel("leaf", {
      allowedFormats: "openai",
      allowedModels: JSON.stringify(["GPT 4o"]),
      routingConfig: { allowedModelsMode: "manual" },
      modelMapping: { "gpt-4o": "upstream-gpt-4o" },
    });
    const pool = createChannel("pool", {
      channelType: "pooled",
      modelMapping: { "gpt-4o": "pool-gpt-4o" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([pool, leaf]);
    const context = await resolver.preloadContext([
      { model: "GPT 4o", provider: "gpt-4o", supportedFormats: "openai,anthropic" },
    ]);

    const capabilities = await resolver.resolveChannelCapabilities(pool.id, context);

    expect(capabilities).toEqual([
      {
        leafChannelId: leaf.id,
        catalogModelName: "GPT 4o",
        requestModelId: "gpt-4o",
        supportedRequestFormats: ["openai-chat-completions"],
        modelMapping: { "gpt-4o": "upstream-gpt-4o" },
      },
    ]);
  });

  it("does not expose a model through a path that denies it", async () => {
    const leaf = createChannel("leaf");
    const openaiPath = createChannel("openai-path", {
      channelType: "pooled",
      allowedFormats: "openai",
      allowedModels: JSON.stringify([]),
      routingConfig: { allowedModelsMode: "manual" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const anthropicPath = createChannel("anthropic-path", {
      channelType: "pooled",
      allowedFormats: "anthropic",
      allowedModels: JSON.stringify(["Claude"]),
      routingConfig: { allowedModelsMode: "manual" },
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const root = createChannel("root", {
      channelType: "pooled",
      poolMembers: [
        { memberChannelId: openaiPath.id, priority: 0, weight: 1, enabled: true },
        { memberChannelId: anthropicPath.id, priority: 1, weight: 1, enabled: true },
      ],
    });
    const { resolver } = createResolver([root, openaiPath, anthropicPath, leaf]);
    const context = await resolver.preloadContext([
      { model: "Claude", provider: "claude-3-5-sonnet", supportedFormats: "openai,anthropic" },
    ]);

    const capabilities = await resolver.resolveChannelCapabilities(root.id, context);

    expect(capabilities).toHaveLength(1);
    expect(capabilities[0]?.supportedRequestFormats).toEqual(["openai-chat-completions", "anthropic"]);
  });

  it("does not let a logical pool format deny its physical leaf", async () => {
    const leaf = createChannel("leaf", { allowedFormats: "anthropic" });
    const pool = createChannel("pool", {
      channelType: "pooled",
      allowedFormats: "openai",
      poolMembers: [{ memberChannelId: leaf.id, priority: 0, weight: 1, enabled: true }],
    });
    const { resolver } = createResolver([pool, leaf]);

    const [resolvedLeaf] = await resolver.resolveActiveLeaves([pool]);

    expect(resolvedLeaf.allowedFormats).toBe("anthropic");
  });

  it("reuses a preloaded graph when resolving multiple channels", async () => {
    const first = createChannel("first");
    const second = createChannel("second");
    const { resolver, relayChannelRepository } = createResolver([first, second]);
    const context = await resolver.preloadContext([{ model: "GPT", provider: "gpt", supportedFormats: "openai" }]);

    await resolver.resolveChannelCapabilities(first.id, context);
    await resolver.resolveChannelCapabilities(second.id, context);

    expect(relayChannelRepository.listActive).toHaveBeenCalledTimes(1);
  });
  it("bounds deeply nested capability graphs even when no cycle exists", async () => {
    const nodes = Array.from({ length: RELAY_CAPABILITY_RESOLUTION_LIMITS.poolDepth + 3 }, (_, i) =>
      createChannel("deep-" + i, {
        channelType: "pooled",
        providerServiceEnabled: true,
        poolMembers:
          i < RELAY_CAPABILITY_RESOLUTION_LIMITS.poolDepth + 2
            ? [{ memberChannelId: "deep-" + (i + 1), priority: 0, weight: 1, enabled: true }]
            : [],
      }),
    );
    const { resolver } = createResolver([]);
    await expect(
      resolver.resolveChannelCapabilities(nodes[0].id, {
        graph: new Map(nodes.map((node) => [node.id, node])),
        modelCatalog: [],
      }),
    ).rejects.toBeInstanceOf(BadRequestError);
  });
});
