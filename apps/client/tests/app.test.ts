import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  beginPkce: vi.fn(),
  beginDevice: vi.fn(),
  pollDevice: vi.fn(),
  completePkce: vi.fn(),
  takeDeepLink: vi.fn(),
  signOut: vi.fn(),
  open: vi.fn(),
  overview: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  verifyTwoFactor: vi.fn(),
  channels: vi.fn(),
  usage: vi.fn(),
}))

vi.mock('@/services/api', () => ({
  authService: {
    status: mocks.status,
    beginPkce: mocks.beginPkce,
    beginDevice: mocks.beginDevice,
    pollDevice: mocks.pollDevice,
    completePkce: mocks.completePkce,
    takeDeepLink: mocks.takeDeepLink,
    signOut: mocks.signOut,
  },
  accountService: { overview: mocks.overview },
  relayService: {
    list: mocks.list,
    create: mocks.create,
    remove: mocks.remove,
    verifyTwoFactor: mocks.verifyTwoFactor,
    channels: mocks.channels,
    usage: mocks.usage,
  },
}))
vi.mock('@/services/platform', () => ({ openExternal: mocks.open }))

import App from '@/App.vue'

describe('client login and account shell', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.status.mockResolvedValue({ signedIn: false })
    mocks.takeDeepLink.mockResolvedValue(null)
    mocks.overview.mockResolvedValue({ username: 'fixture', balance: 12.5, used: 1, total: 20 })
    mocks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  })

  it('offers both login methods before authentication', async () => {
    const wrapper = mount(App)
    await flushPromises()
    expect(wrapper.text()).toContain('在当前浏览器登录')
    expect(wrapper.text()).toContain('使用设备码登录')
  })

  it('opens the server-provided device verification page', async () => {
    mocks.beginDevice.mockResolvedValue({
      deviceCode: 'private-device-code',
      userCode: 'BCDF-GHJK',
      verificationUri: 'https://auth.example.test/oauth/device',
      verificationUriComplete: 'https://auth.example.test/oauth/device?user_code=BCDF-GHJK',
      expiresIn: 600,
      interval: 5,
    })
    const wrapper = mount(App)
    await flushPromises()
    await wrapper.get('button:nth-of-type(2)').trigger('click')
    await flushPromises()
    expect(mocks.open).toHaveBeenCalledWith(
      'https://auth.example.test/oauth/device?user_code=BCDF-GHJK',
    )
    expect(wrapper.text()).toContain('BCDF-GHJK')
  })

  it('retries a protected token write with the one-time 2FA token', async () => {
    mocks.status.mockResolvedValue({ signedIn: true, username: 'fixture' })
    mocks.create
      .mockRejectedValueOnce(
        JSON.stringify({
          code: 1018,
          message: 'two factor required',
          data: { challengeToken: 'challenge-fixture', expiresIn: 300 },
        }),
      )
      .mockResolvedValueOnce({ id: 'token-fixture' })
    mocks.verifyTwoFactor.mockResolvedValue({ oneTimeToken: 'one-time-fixture' })
    const prompt = vi
      .spyOn(window, 'prompt')
      .mockReturnValueOnce('fixture token')
      .mockReturnValueOnce('123456')

    const wrapper = mount(App)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '创建令牌')!
      .trigger('click')
    await flushPromises()

    expect(mocks.verifyTwoFactor).toHaveBeenCalledWith('challenge-fixture', '123456')
    expect(mocks.create).toHaveBeenNthCalledWith(2, 'fixture token', 'one-time-fixture')
    prompt.mockRestore()
  })

  it('renders account data after a signed-in status', async () => {
    mocks.status.mockResolvedValue({ signedIn: true, username: 'fixture' })
    const wrapper = mount(App)
    await flushPromises()
    expect(wrapper.text()).toContain('fixture')
    expect(wrapper.text()).toContain('12.5')
  })
})
