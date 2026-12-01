// @vitest-environment jsdom
import { mount, flushPromises } from '@vue/test-utils'
import { ElCard, ElAlert, ElButton, ElTable, ElTableColumn, ElPagination } from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
const { list, revoke, confirm } = vi.hoisted(() => ({
  list: vi.fn(),
  revoke: vi.fn(),
  confirm: vi.fn(),
}))
vi.mock('@/locales', () => ({ i18ns: { t: (key: string) => key } }))
vi.mock('@/service/oauthDeviceService', () => ({
  OAuthDeviceFrontendService: { getInstance: () => ({ list, revoke }) },
}))
vi.mock('@/utils/elementPlusRuntime', () => ({ ElMessageBox: { confirm } }))
vi.mock('@/utils/error-utils', () => ({
  getErrorMessage: (_error: unknown, fallback: string) => fallback,
}))
import OAuthDeviceSessions from '@/views/settings/OAuthDeviceSessions.vue'
const render = () =>
  mount(OAuthDeviceSessions, {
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
      components: { ElCard, ElAlert, ElButton, ElTable, ElTableColumn, ElPagination },
    },
  })
beforeEach(() => {
  vi.resetAllMocks()
  list.mockResolvedValue({
    items: [
      {
        id: 'fixture-device',
        deviceName: 'Fixture laptop',
        clientName: 'Quyan CLI',
        scopes: ['profile'],
        grantedAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
        idleExpiresAt: new Date(Date.now() + 60000).toISOString(),
        revokedAt: null,
      },
    ],
    total: 41,
  })
  confirm.mockResolvedValue('confirm')
  revoke.mockResolvedValue({ revoked: true })
})
describe('account device sessions', () => {
  it('loads server pages and resets the page when page size changes', async () => {
    const wrapper = render()
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(1, 20)
    const pagination = wrapper.findComponent(ElPagination)
    pagination.vm.$emit('update:current-page', 2)
    pagination.vm.$emit('current-change', 2)
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(2, 20)
    pagination.vm.$emit('update:page-size', 10)
    pagination.vm.$emit('size-change', 10)
    await flushPromises()
    expect(list).toHaveBeenLastCalledWith(1, 10)
    wrapper.unmount()
  })
  it('requires confirmation before revoking and reloads the server page', async () => {
    const wrapper = render()
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'deviceLogin.revoke')!
      .trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('fixture-device')
    expect(list).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
  it('does not revoke a cancelled confirmation and exposes load failures', async () => {
    confirm.mockRejectedValue('cancel')
    const wrapper = render()
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'deviceLogin.revoke')!
      .trigger('click')
    await flushPromises()
    expect(revoke).not.toHaveBeenCalled()
    list.mockRejectedValue(new Error('fixture'))
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'deviceLogin.refresh')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('deviceLogin.failed')
    wrapper.unmount()
  })
})
