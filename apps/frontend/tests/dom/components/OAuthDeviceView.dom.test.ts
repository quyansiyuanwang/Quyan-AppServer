// @vitest-environment jsdom
import { mount, flushPromises } from '@vue/test-utils'
import { ElCard, ElAlert, ElResult, ElForm, ElFormItem, ElInput, ElButton } from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const { route, replace, session, preview, decide } = vi.hoisted(() => ({
  route: { query: {} as Record<string, string>, fullPath: '/oauth/device?user_code=BCDF-GHJK' },
  replace: vi.fn(),
  session: vi.fn(),
  preview: vi.fn(),
  decide: vi.fn(),
}))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ replace }) }))
vi.mock('@/locales', () => ({ i18ns: { t: (key: string) => key } }))
vi.mock('@/service/sessionCoordinator', () => ({ sessionCoordinator: { ensureSession: session } }))
vi.mock('@/service/oauthDeviceService', () => ({
  OAuthDeviceFrontendService: { getInstance: () => ({ preview, decide }) },
}))
vi.mock('@/utils/error-utils', () => ({
  getErrorMessage: (_error: unknown, fallback: string) => fallback,
}))
import OAuthDeviceView from '@/views/auth/OAuthDeviceView.vue'
const render = () =>
  mount(OAuthDeviceView, {
    global: {
      stubs: {
        'el-button': false,
        'el-input': false,
        'el-form': false,
        'el-form-item': false,
        'el-alert': false,
        'el-card': false,
        'el-result': false,
        'el-table': false,
        'el-table-column': false,
        'el-pagination': false,
      },
      components: { ElCard, ElAlert, ElResult, ElForm, ElFormItem, ElInput, ElButton },
    },
  })
const details = () => ({
  client: { name: 'Quyan CLI' },
  deviceName: 'Fixture laptop',
  userCode: 'BCDF-GHJK',
  scopeDetails: [
    {
      scope: 'profile',
      labelKey: 'oauthScopes.profile.label',
      descriptionKey: 'oauthScopes.profile.description',
    },
  ],
  unavailableScopes: [],
  expiresAt: new Date(Date.now() + 60000).toISOString(),
})
beforeEach(() => {
  vi.resetAllMocks()
  route.query = { user_code: 'BCDF-GHJK' }
  session.mockResolvedValue('fixture-token')
  preview.mockResolvedValue(details())
  decide.mockResolvedValue({ status: 'approved' })
})
describe('device authorization page', () => {
  it('preserves the full verification URL through normal login', async () => {
    session.mockResolvedValue(null)
    const wrapper = render()
    await flushPromises()
    expect(replace).toHaveBeenCalledWith({ name: 'login', query: { redirect: route.fullPath } })
    expect(preview).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('previews a linked code and requires an explicit approval', async () => {
    const wrapper = render()
    await flushPromises()
    expect(preview).toHaveBeenCalledWith('BCDF-GHJK')
    expect(wrapper.text()).toContain('Fixture laptop')
    expect(decide).not.toHaveBeenCalled()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'deviceLogin.approve')!
      .trigger('click')
    await flushPromises()
    expect(decide).toHaveBeenCalledWith('BCDF-GHJK', true)
    expect(wrapper.text()).toContain('deviceLogin.approved')
    expect(wrapper.text()).not.toContain('deviceLogin.approve ')
    wrapper.unmount()
  })
  it('validates manually entered codes and supports rejection', async () => {
    route.query = {}
    decide.mockResolvedValue({ status: 'denied' })
    const wrapper = render()
    await flushPromises()
    await wrapper.find('input').setValue('0000-0000')
    expect(wrapper.find('button').attributes('disabled')).toBeDefined()
    await wrapper.find('input').setValue('BCDF-GHJK')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'deviceLogin.deny')!
      .trigger('click')
    await flushPromises()
    expect(decide).toHaveBeenCalledWith('BCDF-GHJK', false)
    expect(wrapper.text()).toContain('deviceLogin.denied')
    wrapper.unmount()
  })
  it('shows invalid-code errors and prevents expired or unavailable authorization', async () => {
    preview.mockRejectedValueOnce(new Error('fixture'))
    const invalid = render()
    await flushPromises()
    expect(invalid.text()).toContain('deviceLogin.failed')
    invalid.unmount()
    preview.mockResolvedValue({ ...details(), expiresAt: new Date(0).toISOString() })
    const expired = render()
    await flushPromises()
    expect(expired.text()).toContain('deviceLogin.expired')
    expect(
      expired
        .findAll('button')
        .find((button) => button.text() === 'deviceLogin.approve')!
        .attributes('disabled'),
    ).toBeDefined()
    expect(decide).not.toHaveBeenCalled()
    expired.unmount()
  })
})
