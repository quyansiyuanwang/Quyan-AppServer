import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({
  requestMock: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('@/stores/request', () => ({
  useRequestStore: () => ({
    getAxios: () => requestMock,
  }),
}))

import { relayTokenService } from '@/service/relayTokenService'

const expectOperation = (name: string) => expect.objectContaining({ name })

describe('relayTokenService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each(['ordered', 'automatic-pool', 'composite'] as const)(
    'clears hidden routing fields from %s mapping inspections without mutating the form',
    async (routingMode) => {
      requestMock.post.mockResolvedValue({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
      const draft = {
        routingMode,
        channelId: 'ordinary',
        channelConfigs: [{ channelId: 'ordinary', priority: 0 }],
        automaticProxyPoolChannelId: 'automatic',
        memberTokenConfigs: [{ tokenId: 'member', priority: 0, enabled: true }],
        targetUserId: ' owner ',
      }
      const before = structuredClone(draft)
      const expected = {
        ...draft,
        targetUserId: 'owner',
        ...(routingMode === 'ordered' ? {} : { channelId: null, channelConfigs: [] }),
        ...(routingMode === 'automatic-pool' ? {} : { automaticProxyPoolChannelId: null }),
        ...(routingMode === 'composite' ? {} : { memberTokenConfigs: [] }),
      }
      await relayTokenService.getModelMappingChannelOptions({ draft })
      await relayTokenService.previewModelMapping({
        draft,
        requestModel: 'model',
        requestFormat: 'openai-chat-completions',
      })
      for (const [, input] of requestMock.post.mock.calls)
        expect(input.body.draft).toEqual(expected)
      expect(draft).toEqual(before)
    },
  )

  it('preserves omitted routing fields and explicit policy clearing in partial inspection drafts', async () => {
    requestMock.post.mockResolvedValue({ data: { items: [], total: 0, page: 1, pageSize: 20 } })
    const draft = { editingTokenId: 'current', failoverConfig: null }
    await relayTokenService.getModelMappingChannelOptions({ draft })
    expect(requestMock.post).toHaveBeenLastCalledWith(
      expectOperation('RelayControllerTokenModelMappingChannelOptions'),
      { body: { draft: { ...draft, targetUserId: undefined } } },
      undefined,
    )
  })

  it('returns the same singleton instance from constructor getInstance', () => {
    const serviceConstructor = (relayTokenService as any).constructor

    const sameInstance = serviceConstructor.getInstance()

    expect(sameInstance).toBe(relayTokenService)
  })

  it('creates relay token and returns data', async () => {
    requestMock.post.mockResolvedValue({ data: { id: 'tk-1' } })

    const result = await relayTokenService.createRelayToken({ name: 'token' } as any)

    expect(requestMock.post).toHaveBeenCalledWith(
      expectOperation('RelayControllerCreateToken'),
      {
        body: { name: 'token' },
      },
      undefined,
    )
    expect(result).toEqual({ id: 'tk-1' })
  })

  it('updates token channel with path and body', async () => {
    requestMock.put.mockResolvedValue({ data: { id: 'tk-1', channelId: 'ch-1' } })

    const result = await relayTokenService.updateTokenChannel('tk-1', 'ch-1')

    expect(requestMock.put).toHaveBeenCalledWith(
      expectOperation('RelayControllerUpdateTokenChannel'),
      {
        path: { id: 'tk-1' },
        body: { channelId: 'ch-1' },
      },
      undefined,
    )
    expect(result).toEqual({ id: 'tk-1', channelId: 'ch-1' })
  })

  it('requests usage with query date params', async () => {
    requestMock.get.mockResolvedValue({ data: { list: [] } })

    const result = await relayTokenService.getRelayTokenUsage('tk-1', '2026-01-01', '2026-01-31')

    expect(requestMock.get).toHaveBeenCalledWith(
      expectOperation('RelayControllerGetUsage'),
      {
        path: { id: 'tk-1' },
        params: { startDate: '2026-01-01', endDate: '2026-01-31' },
      },
      undefined,
    )
    expect(result).toEqual({ list: [] })
  })

  it('deletes relay token with path id', async () => {
    requestMock.delete.mockResolvedValue({})

    await relayTokenService.deleteRelayToken('tk-2')

    expect(requestMock.delete).toHaveBeenCalledWith(
      expectOperation('RelayControllerDeleteToken'),
      {
        params: { targetUserId: undefined },
        path: { id: 'tk-2' },
      },
      undefined,
    )
  })

  it('lists relay tokens', async () => {
    requestMock.get.mockResolvedValue({
      data: {
        items: [{ id: 'tk-1' }],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    })

    const result = await relayTokenService.getRelayTokens()

    expect(requestMock.get).toHaveBeenCalledWith(
      expectOperation('RelayControllerListTokens'),
      {
        params: { page: undefined, pageSize: undefined },
      },
      undefined,
    )
    expect(result).toEqual({
      items: [{ id: 'tk-1' }],
      total: 1,
      page: 1,
      pageSize: 20,
    })
  })

  it('gets relay token by id', async () => {
    requestMock.get.mockResolvedValue({ data: { id: 'tk-5' } })

    const result = await relayTokenService.getRelayTokenById('tk-5')

    expect(requestMock.get).toHaveBeenCalledWith(
      expectOperation('RelayControllerGetToken'),
      {
        params: { targetUserId: undefined },
        path: { id: 'tk-5' },
      },
      undefined,
    )
    expect(result).toEqual({ id: 'tk-5' })
  })

  it('updates token and toggles status', async () => {
    requestMock.put.mockResolvedValue({ data: { id: 'tk-3', name: 'updated' } })
    requestMock.patch.mockResolvedValue({ data: { id: 'tk-3', status: 0 } })

    const updateResult = await relayTokenService.updateToken('tk-3', {
      name: 'updated',
    } as any)
    const toggleResult = await relayTokenService.toggleTokenStatus('tk-3')

    expect(requestMock.put).toHaveBeenCalledWith(
      expectOperation('RelayControllerUpdateToken'),
      {
        path: { id: 'tk-3' },
        body: { name: 'updated' },
      },
      undefined,
    )
    expect(requestMock.patch).toHaveBeenCalledWith(
      expectOperation('RelayControllerToggleTokenStatus'),
      {
        path: { id: 'tk-3' },
      },
      undefined,
    )
    expect(updateResult).toEqual({ id: 'tk-3', name: 'updated' })
    expect(toggleResult).toEqual({ id: 'tk-3', status: 0 })
  })

  it('passes wildcard failover rules through create and update payloads', async () => {
    requestMock.post.mockResolvedValue({ data: { id: 'tk-10' } })
    requestMock.put.mockResolvedValue({ data: { id: 'tk-10' } })

    const payload = {
      failoverConfig: {
        enabled: true,
        maxRetries: 2,
        retryStatusCodes: ['4xx', '/^5(02|03)$/'],
      },
    } as any

    await relayTokenService.createRelayToken(payload)
    await relayTokenService.updateToken('tk-10', payload)

    expect(requestMock.post).toHaveBeenCalledWith(
      expectOperation('RelayControllerCreateToken'),
      {
        body: payload,
      },
      undefined,
    )
    expect(requestMock.put).toHaveBeenCalledWith(
      expectOperation('RelayControllerUpdateToken'),
      {
        path: { id: 'tk-10' },
        body: payload,
      },
      undefined,
    )
  })
})
