// @vitest-environment jsdom
import { computed, defineComponent, inject, provide, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MANAGED_STATUS } from '@/constant/status'
import { configureRequestErrorNotifier } from '@/utils/requestErrorNotice'

const {
  getRelayTokensMock,
  createRelayTokenMock,
  updateTokenMock,
  duplicateTokenMock,
  exportTokensMock,
  refreshRelayTokenMock,
  getTokenSwitchLogsMock,
  listChannelsMock,
  mappingOptionsMock,
  messageSuccessMock,
  messageErrorMock,
  messageWarningMock,
  confirmMock,
  clipboardWriteTextMock,
  deviceModeMock,
  sortableInstancesMock,
} = vi.hoisted(() => ({
  getRelayTokensMock: vi.fn(),
  createRelayTokenMock: vi.fn(),
  updateTokenMock: vi.fn(),
  duplicateTokenMock: vi.fn(),
  exportTokensMock: vi.fn(),
  refreshRelayTokenMock: vi.fn(),
  getTokenSwitchLogsMock: vi.fn(),
  listChannelsMock: vi.fn(),
  mappingOptionsMock: vi.fn(),
  messageSuccessMock: vi.fn(),
  messageErrorMock: vi.fn(),
  messageWarningMock: vi.fn(),
  confirmMock: vi.fn(),
  clipboardWriteTextMock: vi.fn(),
  deviceModeMock: {
    isDesktop: true,
    isMobile: false,
  },
  sortableInstancesMock: [] as Array<{ element: HTMLElement; options: any }>,
}))

vi.mock('sortablejs', () => ({
  default: class SortableMock {
    constructor(element: HTMLElement, options: any) {
      sortableInstancesMock.push({ element, options })
    }

    destroy() {}
  },
}))

vi.mock('@/service/relayTokenService', () => ({
  relayTokenService: {
    getRelayTokens: getRelayTokensMock,
    createRelayToken: createRelayTokenMock,
    updateToken: updateTokenMock,
    duplicateToken: duplicateTokenMock,
    exportTokens: exportTokensMock,
    getModelMappingChannelOptions: mappingOptionsMock,
    refreshRelayToken: refreshRelayTokenMock,
    toggleTokenStatus: vi.fn(),
    deleteRelayToken: vi.fn(),
    getTokenSwitchLogs: getTokenSwitchLogsMock,
    getCompositionCandidates: vi.fn(async () => ({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      limits: {
        maxMembers: 20,
        maxDepth: 4,
        maxLeafPaths: 100,
        retryStatusCodes: ['408', '429', '500', '502', '503', '504'],
      },
    })),
  },
}))

vi.mock('@/service/relayChannelService', () => ({
  relayChannelService: {
    listRoutingCatalogOptions: listChannelsMock,
  },
}))

vi.mock('@/composables/usePageDevice', () => ({
  usePageDevice: () => ({
    isDesktop: ref(deviceModeMock.isDesktop),
    isMobile: ref(deviceModeMock.isMobile),
  }),
}))

vi.mock('@/utils/elementPlusRuntime', () => ({
  ElMessage: {
    success: messageSuccessMock,
    error: messageErrorMock,
    warning: messageWarningMock,
  },
  ElMessageBox: {
    confirm: confirmMock,
  },
}))

vi.mock('@element-plus/icons-vue', () => ({
  ArrowDown: defineComponent({ name: 'ArrowDownIcon', template: '<span />' }),
  ArrowRight: defineComponent({ name: 'ArrowRightIcon', template: '<span />' }),
  ArrowUp: defineComponent({ name: 'ArrowUpIcon', template: '<span />' }),
  CopyDocument: defineComponent({ name: 'CopyDocumentIcon', template: '<span />' }),
  DocumentCopy: defineComponent({ name: 'DocumentCopyIcon', template: '<span />' }),
  Clock: defineComponent({ name: 'ClockIcon', template: '<span />' }),
  Delete: defineComponent({ name: 'DeleteIcon', template: '<span />' }),
  Loading: defineComponent({ name: 'LoadingIcon', template: '<span />' }),
  Plus: defineComponent({ name: 'PlusIcon', template: '<span />' }),
  QuestionFilled: defineComponent({ name: 'QuestionFilledIcon', template: '<span />' }),
  Refresh: defineComponent({ name: 'RefreshIcon', template: '<span />' }),
  Rank: defineComponent({ name: 'RankIcon', template: '<span />' }),
}))

vi.mock('@/stores/permissionStore', () => ({
  usePermissionStore: () => ({
    hasPermission: vi.fn(() => true),
  }),
}))

vi.mock('@/stores/userInfoStore', () => ({
  useUserInfoStore: () => ({
    userInfo: { id: 'admin-user', username: 'admin', name: 'Admin User' },
  }),
}))

import RelayTokenManagementView from '@/views/relay/RelayTokenManagementView.vue'
import TokenModelMappingRulesEditor from '@/components/relay/TokenModelMappingRulesEditor.vue'

const ElCardStub = defineComponent({
  name: 'ElCard',
  template: '<div class="el-card-stub"><slot name="header" /><slot /></div>',
})

const ElTableStub = defineComponent({
  name: 'ElTable',
  props: { data: { type: Array, default: () => [] } },
  setup(props) {
    provide(
      'tableRows',
      computed(() => props.data as any[]),
    )
  },
  methods: {
    clearSelection() {},
    toggleRowSelection() {},
  },
  template: '<div class="el-table-stub"><slot /></div>',
})

const ElTableColumnStub = defineComponent({
  name: 'ElTableColumn',
  props: { prop: { type: String, default: '' } },
  setup() {
    const rows = inject<any>('tableRows', ref([]))
    return { rows }
  },
  template:
    '<div class="el-table-column-stub"><template v-for="(row, index) in rows" :key="index"><slot :row="row" /></template></div>',
})

const ElDialogStub = defineComponent({
  name: 'ElDialog',
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  template: '<div class="el-dialog-stub"><slot /><slot name="footer" /></div>',
})

const ElPopoverStub = defineComponent({
  name: 'ElPopover',
  template: '<div class="el-popover-stub"><slot name="reference" /><slot /></div>',
})

const ElDrawerStub = defineComponent({
  name: 'ElDrawer',
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  template: '<div class="el-drawer-stub" v-if="modelValue"><slot /><slot name="footer" /></div>',
})

const ElFormStub = defineComponent({ name: 'ElForm', template: '<form><slot /></form>' })
const ElFormItemStub = defineComponent({ name: 'ElFormItem', template: '<div><slot /></div>' })
const ElTagStub = defineComponent({ name: 'ElTag', template: '<span><slot /></span>' })
const ElTooltipStub = defineComponent({
  name: 'ElTooltip',
  template: '<div><slot /><slot name="content" /></div>',
})
const ElDatePickerStub = defineComponent({
  name: 'ElDatePicker',
  props: { valueFormat: { type: String, default: '' } },
  template: '<input class="date-picker-stub" />',
})
const ElEmptyStub = defineComponent({ name: 'ElEmpty', template: '<div class="empty-stub"></div>' })
const ElIconStub = defineComponent({ name: 'ElIcon', template: '<i><slot /></i>' })
const ElLinkStub = defineComponent({ name: 'ElLink', template: '<a><slot /></a>' })

const ElInputStub = defineComponent({
  name: 'ElInput',
  inheritAttrs: false,
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  methods: {
    onInput(event: Event) {
      this.$emit('update:modelValue', (event.target as HTMLInputElement)?.value ?? '')
    },
  },
  template: '<input class="el-input-stub" :value="modelValue" @input="onInput" />',
})

const ElInputTagStub = defineComponent({
  name: 'ElInputTag',
  props: { modelValue: { type: Array, default: () => [] } },
  emits: ['update:modelValue'],
  template: '<div class="el-input-tag-stub"><slot /></div>',
})

const ElInputNumberStub = defineComponent({
  name: 'ElInputNumber',
  inheritAttrs: false,
  props: { modelValue: { type: Number, default: 0 } },
  emits: ['update:modelValue'],
  methods: {
    onInput(event: Event) {
      this.$emit('update:modelValue', Number((event.target as HTMLInputElement)?.value ?? 0))
    },
  },
  template: '<input class="el-input-number-stub" :value="modelValue" @input="onInput" />',
})

const ElSwitchStub = defineComponent({
  name: 'ElSwitch',
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  template:
    '<button class="el-switch-stub" @click="$emit(\'update:modelValue\', !modelValue)">{{ modelValue }}</button>',
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: { type: Boolean, default: false } },
  emits: ['click'],
  template:
    '<button class="el-button-stub" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
})

const ElSelectStub = defineComponent({
  name: 'ElSelect',
  props: {
    modelValue: {
      type: [Array, String],
      default: undefined,
    },
  },
  emits: ['update:modelValue'],
  template: '<div class="el-select-stub"><slot /></div>',
})

const ElOptionStub = defineComponent({
  name: 'ElOption',
  props: {
    label: { type: String, default: '' },
    value: { type: [String, Number], default: '' },
  },
  template: '<div class="el-option-stub">{{ label }}</div>',
})

const PermissionWrapperStub = defineComponent({
  name: 'PermissionWrapper',
  props: { require: { type: [Array, String], default: undefined } },
  template: '<div class="permission-wrapper-stub"><slot /></div>',
})

const mountView = () =>
  mount(RelayTokenManagementView, {
    global: {
      directives: {
        loading: {},
      },
      stubs: {
        'el-card': ElCardStub,
        'el-table': ElTableStub,
        'el-table-column': ElTableColumnStub,
        'el-dialog': ElDialogStub,
        'el-popover': ElPopoverStub,
        'el-drawer': ElDrawerStub,
        'el-form': ElFormStub,
        'el-form-item': ElFormItemStub,
        'el-tag': ElTagStub,
        'el-tooltip': ElTooltipStub,
        'el-button': ElButtonStub,
        'el-select': ElSelectStub,
        'el-option': ElOptionStub,
        'el-switch': ElSwitchStub,
        'el-input-number': ElInputNumberStub,
        'el-input': ElInputStub,
        'el-input-tag': ElInputTagStub,
        'el-date-picker': ElDatePickerStub,
        'el-empty': ElEmptyStub,
        'el-icon': ElIconStub,
        'el-link': ElLinkStub,
        PermissionWrapper: PermissionWrapperStub,
      },
    },
  })

const channelPrimary = {
  id: 'channel-primary',
  name: 'Primary',
  multiplier: 1,
  channelType: 'standalone',
  modelCapabilities: [
    {
      catalogModelName: 'gpt-4o',
      requestModelId: 'gpt-4o',
      supportedRequestFormats: ['openai'],
    },
    {
      catalogModelName: 'claude-3.5-sonnet',
      requestModelId: 'provider/model-a',
      supportedRequestFormats: ['anthropic'],
    },
  ],
} as any

const channelSecondary = {
  id: 'channel-secondary',
  name: 'Secondary',
  multiplier: 1,
  channelType: 'standalone',
  modelCapabilities: [],
} as any

const channelTertiary = {
  id: 'channel-tertiary',
  name: 'Tertiary',
  multiplier: 1,
  channelType: 'pooled',
  modelCapabilities: [],
} as any

const automaticProxyPool = {
  id: 'automatic-proxy-pool',
  name: 'Automatic Pool',
  multiplier: 1,
  channelType: 'automatic-proxy-pool',
  modelCapabilities: [...channelPrimary.modelCapabilities],
  automaticProxyPool: {
    members: [
      { id: 'channel-primary', name: 'Primary', enabled: true },
      { id: 'channel-secondary', name: 'Secondary', enabled: true },
    ],
  },
} as any

// A pool channel ID the frontend can only turn into a name through the routing
// catalog, mirroring the CUID identifiers the real service returns.
const pendingPoolChannelId = 'cmrrme00i00k98phrhjz1fvc0'

const relayToken = {
  id: 'token-1',
  name: 'Token 1',
  token: 'rlt_abcdefghijklmnopqrstuvwxyz',
  balance: 0,
  totalTokens: 12,
  requestCount: 1,
  channelId: 'channel-primary',
  channelName: 'Primary',
  expiresAt: null,
  lastUsedAt: null,
  createTime: '2026-04-25T10:00:00.000Z',
  status: MANAGED_STATUS.ENABLED,
  quotaLimit: null,
  quotaWindows: [
    {
      id: 'quota-window-amount',
      quotaLimit: 12.5,
      quotaUnit: 'amount',
      quotaWindowHours: 24,
      usedQuota: 6.25,
      remainingQuota: 6.25,
      quotaUsagePercent: 50,
      isQuotaExceeded: false,
    },
    {
      id: 'quota-window-request',
      quotaLimit: 3,
      quotaUnit: 'request',
      quotaWindowHours: 24,
      usedQuota: 4,
      remainingQuota: 0,
      quotaUsagePercent: 133.3333,
      isQuotaExceeded: true,
    },
  ],
  allowedModels: 'gpt-4o,custom-model',
  channelConfigs: [
    {
      channelId: 'channel-primary',
      channelName: 'Primary',
      priority: 0,
      successCount: 1,
      failureCount: 0,
      successRate: 1,
    },
  ],
  failoverConfig: {
    enabled: true,
    maxRetries: 2,
    retryStatusCodes: ['4xx', '/^5(02|03)$/'],
    failoverThreshold: 0,
    failbackCooldownMinutes: 0,
  },
} as any

const createRelayTokenFixture = (overrides: Record<string, any> = {}) => ({
  ...relayToken,
  ...overrides,
})

// 组件通过 showRequestErrorNotice 报错，其输出经通知器；镜像生产的接线方式（见 requestErrorNoticeInstaller）
configureRequestErrorNotifier((_title, message) => messageErrorMock(message))

describe('RelayTokenManagementView', () => {
  afterEach(() => vi.useRealTimers())
  beforeEach(() => {
    vi.clearAllMocks()
    mappingOptionsMock.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    sortableInstancesMock.length = 0
    window.localStorage.clear()
    deviceModeMock.isDesktop = true
    deviceModeMock.isMobile = false
    getRelayTokensMock.mockResolvedValue({
      items: [relayToken],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    getTokenSwitchLogsMock.mockResolvedValue({ logs: [] })
    listChannelsMock.mockResolvedValue([
      channelPrimary,
      channelSecondary,
      channelTertiary,
      automaticProxyPool,
    ])
    createRelayTokenMock.mockResolvedValue({ id: 'created-token' })
    updateTokenMock.mockResolvedValue({ id: relayToken.id })
    duplicateTokenMock.mockResolvedValue({ id: 'duplicated-token', token: 'new-credential' })
    exportTokensMock.mockResolvedValue({})
    refreshRelayTokenMock.mockResolvedValue({ ...relayToken, token: 'rlt_refreshed_token_value' })
    confirmMock.mockResolvedValue(undefined)

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: clipboardWriteTextMock,
      },
    })
  })

  it('loads initial data on mount', async () => {
    mountView()
    await flushPromises()

    expect(getRelayTokensMock).toHaveBeenCalledTimes(1)
    expect(listChannelsMock).toHaveBeenCalledTimes(1)
  })

  it('binds ordered channel sorting to the row list and updates priorities', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountView()
      await flushPromises()
      const vm = wrapper.vm as any

      vm.openEditDialog(
        createRelayTokenFixture({
          channelConfigs: [
            { channelId: 'channel-primary', priority: 0 },
            { channelId: 'channel-secondary', priority: 1 },
          ],
        }),
      )
      await flushPromises()
      vi.advanceTimersByTime(100)
      await flushPromises()

      expect(sortableInstancesMock).toHaveLength(1)
      const sortable = sortableInstancesMock[0]!
      expect(sortable.element.classList.contains('channel-config-list')).toBe(true)

      const rows = wrapper.findAll('.channel-config-row')
      const [firstRow, secondRow] = rows.map((row) => row.element)
      sortable.element.append(secondRow!, firstRow!)
      sortable.options.onEnd({
        item: firstRow,
        to: sortable.element,
      })

      expect(vm.editForm.channelConfigs.map((config: any) => config.channelId)).toEqual([
        'channel-secondary',
        'channel-primary',
      ])
      expect(vm.editForm.channelConfigs.map((config: any) => config.priority)).toEqual([0, 1])
    } finally {
      vi.useRealTimers()
    }
  })

  it('initializes ordered channel drag after switching routing modes while the drawer is open', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(
      createRelayTokenFixture({
        routingMode: 'automatic-pool',
        automaticProxyPoolChannelId: 'channel-pool',
        channelConfigs: [],
      }),
    )
    await flushPromises()
    expect(sortableInstancesMock).toHaveLength(0)

    vm.editForm.routingMode = 'ordered'
    await flushPromises()

    expect(sortableInstancesMock.some((sortable) => sortable.element.classList.contains('channel-config-list'))).toBe(
      true,
    )
    wrapper.unmount()
  })

  it('persists configurable desktop token columns and applies their display order', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    expect(wrapper.find('.token-column-settings-trigger').exists()).toBe(true)
    expect(vm.visibleTokenColumns).toEqual([
      'name',
      'token',
      'routing',
      'stats',
      'expires',
      'quota',
      'status',
    ])

    vm.setTokenColumnVisibility('id', true)
    vm.moveTokenColumn('id', -1)
    await flushPromises()

    expect(vm.visibleTokenColumns).toEqual([
      'name',
      'token',
      'routing',
      'stats',
      'expires',
      'quota',
      'id',
      'status',
    ])
    expect(
      JSON.parse(window.localStorage.getItem('relay-token-management:column-settings:v1')!),
    ).toEqual(
      expect.objectContaining({
        order: expect.arrayContaining(['id']),
        visibility: expect.objectContaining({ id: true }),
      }),
    )

    wrapper.unmount()
    const restoredWrapper = mountView()
    await flushPromises()
    expect((restoredWrapper.vm as any).visibleTokenColumns).toEqual(vm.visibleTokenColumns)
  })

  it('renders quota window consumption details on desktop', async () => {
    const wrapper = mountView()
    await flushPromises()

    const renderedText = wrapper.text()
    expect(renderedText).toContain('请求次数')
    expect(renderedText).toContain('总Token数')
    expect(renderedText).toContain('1')
    expect(renderedText).toContain('12')
    expect(renderedText).toContain('已启用自动切换')
    expect(renderedText).toContain('最大渠道切换次数: 2')
    expect(renderedText).toContain('4 请求次数 / 3 请求次数 / 天')
    expect(renderedText).not.toContain('6.25 曲 / 12.5 曲 / 天')
    expect(renderedText).toContain('更多 1')
  })

  it('renders quota window consumption details on mobile', async () => {
    deviceModeMock.isDesktop = false
    deviceModeMock.isMobile = true

    const wrapper = mountView()
    await flushPromises()

    const renderedText = wrapper.text()
    expect(renderedText).toContain('1 / 12')
    expect(renderedText).toContain('已启用自动切换 · 最大渠道切换次数: 2')
    expect(renderedText).toContain('4 请求次数 / 3 请求次数 / 天')
    expect(renderedText).toContain('更多 1')
  })

  it('does not render quota window usage details when token has no windows configured', async () => {
    getRelayTokensMock.mockResolvedValue({
      items: [createRelayTokenFixture({ quotaWindows: [] })],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).not.toContain('窗口额度规则暂未设置')
    expect(wrapper.text()).not.toContain('6.25 曲 / 12.5 曲 / 天')
    expect(wrapper.text()).not.toContain('4 请求次数 / 3 请求次数 / 天')
  })

  it('enables quota windows and adds the first default rule from the drawer switch', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    await flushPromises()

    const quotaWindowSwitch = wrapper
      .find('.quota-window-editor__toggle')
      .find('button.el-switch-stub')

    expect(quotaWindowSwitch).toBeDefined()
    await quotaWindowSwitch!.trigger('click')
    await flushPromises()

    expect(vm.editForm.quotaWindowsEnabled).toBe(true)
    expect(vm.editForm.quotaWindows).toHaveLength(1)
    expect(wrapper.text()).toContain('1 / 20')
  })

  it('collapses extra ordered channels into a more indicator', async () => {
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          channelConfigs: [
            {
              channelId: 'channel-primary',
              channelName: 'Primary',
              priority: 0,
              successCount: 1,
              failureCount: 0,
              successRate: 1,
            },
            {
              channelId: 'channel-secondary',
              channelName: 'Secondary',
              priority: 1,
              successCount: 1,
              failureCount: 0,
              successRate: 1,
            },
            {
              channelId: 'channel-tertiary',
              channelName: 'Tertiary',
              priority: 2,
              successCount: 1,
              failureCount: 0,
              successRate: 1,
            },
          ],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    const renderedText = wrapper.text()
    expect(renderedText).toContain('#1 Primary')
    expect(renderedText).toContain('#2 Secondary')
    expect(renderedText).toContain('更多 1')
  })

  it('shows the selected automatic proxy pool on desktop', async () => {
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          routingMode: 'automatic-pool',
          automaticProxyPoolChannelId: automaticProxyPool.id,
          channelId: undefined,
          channelName: undefined,
          channelConfigs: [],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('Automatic Pool')
    expect(wrapper.text()).toContain('自动代理池')
    expect(wrapper.text()).not.toContain('无渠道')
  })

  it('shows the selected automatic proxy pool on mobile', async () => {
    deviceModeMock.isDesktop = false
    deviceModeMock.isMobile = true
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          routingMode: 'automatic-pool',
          automaticProxyPoolChannelId: automaticProxyPool.id,
          channelId: undefined,
          channelName: undefined,
          channelConfigs: [],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('自动代理池渠道')
    expect(wrapper.text()).toContain('Automatic Pool')
    expect(wrapper.text()).not.toContain('无渠道')
  })

  it('keeps the desktop routing cell in a loading state instead of showing a raw channel id', async () => {
    let resolveChannels: ((value: any[]) => void) | undefined
    listChannelsMock.mockReturnValue(
      new Promise((resolve) => {
        resolveChannels = resolve
      }),
    )
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          routingMode: 'automatic-pool',
          automaticProxyPoolChannelId: pendingPoolChannelId,
          channelId: undefined,
          channelName: undefined,
          channelConfigs: [],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    // The token list already rendered, but the catalog that resolves the pool name has not.
    expect(wrapper.text()).toContain('渠道加载中')
    expect(wrapper.text()).not.toContain(pendingPoolChannelId)

    resolveChannels!([{ ...automaticProxyPool, id: pendingPoolChannelId, name: 'Pending Pool' }])
    await flushPromises()

    expect(wrapper.text()).toContain('Pending Pool')
    expect(wrapper.text()).not.toContain('渠道加载中')
    expect(wrapper.text()).not.toContain(pendingPoolChannelId)
  })

  it('keeps the mobile routing cell in a loading state instead of showing a raw channel id', async () => {
    deviceModeMock.isDesktop = false
    deviceModeMock.isMobile = true

    let resolveChannels: ((value: any[]) => void) | undefined
    listChannelsMock.mockReturnValue(
      new Promise((resolve) => {
        resolveChannels = resolve
      }),
    )
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          routingMode: 'automatic-pool',
          automaticProxyPoolChannelId: pendingPoolChannelId,
          channelId: undefined,
          channelName: undefined,
          channelConfigs: [],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('自动代理池渠道')
    expect(wrapper.text()).toContain('渠道加载中')
    expect(wrapper.text()).not.toContain(pendingPoolChannelId)

    resolveChannels!([{ ...automaticProxyPool, id: pendingPoolChannelId, name: 'Pending Pool' }])
    await flushPromises()

    expect(wrapper.text()).toContain('Pending Pool')
    expect(wrapper.text()).not.toContain('渠道加载中')
    expect(wrapper.text()).not.toContain(pendingPoolChannelId)
  })

  it('drops the previous target user catalog and rows while the new catalog loads', async () => {
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          routingMode: 'automatic-pool',
          automaticProxyPoolChannelId: automaticProxyPool.id,
          channelId: undefined,
          channelName: undefined,
          channelConfigs: [],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.text()).toContain('Automatic Pool')
    expect(wrapper.text()).toContain('Token 1')
    expect(wrapper.text()).not.toContain(automaticProxyPool.id)

    // Switching target users reloads the rows and the catalog for that user; the
    // catalog request is left pending so the intermediate state can be asserted.
    let resolveChannels: ((value: any[]) => void) | undefined
    listChannelsMock.mockReturnValue(
      new Promise((resolve) => {
        resolveChannels = resolve
      }),
    )
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          name: 'Token 2',
          routingMode: 'automatic-pool',
          automaticProxyPoolChannelId: pendingPoolChannelId,
          channelId: undefined,
          channelName: undefined,
          channelConfigs: [],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const vm = wrapper.vm as any
    vm.handleTargetUserChange()
    await flushPromises()

    // Neither the previous user's channel names nor its rows may survive the switch.
    expect(wrapper.text()).not.toContain('Automatic Pool')
    expect(wrapper.text()).not.toContain('Token 1')
    expect(wrapper.text()).toContain('Token 2')
    expect(wrapper.text()).toContain('渠道加载中')
    expect(wrapper.text()).not.toContain(pendingPoolChannelId)

    resolveChannels!([{ ...automaticProxyPool, id: pendingPoolChannelId, name: 'Next User Pool' }])
    await flushPromises()

    expect(wrapper.text()).toContain('Next User Pool')
    expect(wrapper.text()).not.toContain('渠道加载中')
  })

  it('hides failover settings in automatic pool mode and preserves them when switching back', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(relayToken)
    vm.editForm.channelConfigs = [
      { channelId: 'channel-primary', priority: 0 },
      { channelId: 'channel-secondary', priority: 1 },
    ]
    vm.editForm.failoverConfig.enabled = true
    vm.editForm.failoverConfig.maxRetries = 0
    await flushPromises()

    expect(wrapper.find('.failover-config-editor').exists()).toBe(true)
    expect(wrapper.find('.failover-risk-alert').exists()).toBe(true)

    vm.editForm.routingMode = 'automatic-pool'
    await flushPromises()

    expect(wrapper.find('.failover-config-editor').exists()).toBe(false)
    expect(wrapper.find('.failover-risk-alert').exists()).toBe(false)

    vm.editForm.routingMode = 'ordered'
    await flushPromises()

    expect(wrapper.find('.failover-config-editor').exists()).toBe(true)
    expect(vm.editForm.failoverConfig).toMatchObject({
      enabled: true,
      maxRetries: 0,
      retryStatusCodes: ['4xx', '/^5(02|03)$/'],
    })
  })

  it('adopts the recommended max retries before creating a token', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [
      { channelId: 'channel-primary', priority: 0 },
      { channelId: 'channel-secondary', priority: 1 },
      { channelId: 'channel-tertiary', priority: 2 },
    ]
    vm.editForm.failoverConfig.enabled = true
    vm.editForm.failoverConfig.maxRetries = 0

    await vm.handleSave()
    await flushPromises()

    expect(confirmMock).toHaveBeenCalledWith(
      expect.stringContaining('当前配置了 3 个有序渠道'),
      '最大渠道切换次数低于建议值',
      expect.objectContaining({
        type: 'warning',
        confirmButtonText: '采用建议值（2）并保存',
        cancelButtonText: '保持当前值（0）并保存',
        distinguishCancelAndClose: true,
      }),
    )
    expect(vm.editForm.failoverConfig.maxRetries).toBe(2)
    expect(createRelayTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        failoverConfig: expect.objectContaining({ maxRetries: 2 }),
      }),
    )
  })

  it('keeps the current max retries when saving an edited token', async () => {
    confirmMock.mockRejectedValueOnce('cancel')
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(
      createRelayTokenFixture({
        channelConfigs: [
          { channelId: 'channel-primary', priority: 0 },
          { channelId: 'channel-secondary', priority: 1 },
          { channelId: 'channel-tertiary', priority: 2 },
        ],
        failoverConfig: {
          ...relayToken.failoverConfig,
          enabled: true,
          maxRetries: 0,
        },
      }),
    )

    await vm.handleSave()
    await flushPromises()

    expect(confirmMock).toHaveBeenCalledTimes(1)
    expect(vm.editForm.failoverConfig.maxRetries).toBe(0)
    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.objectContaining({
        failoverConfig: expect.objectContaining({ maxRetries: 0 }),
      }),
    )
    expect(messageErrorMock).not.toHaveBeenCalled()
  })

  it('cancels the save when the max retries recommendation dialog is closed', async () => {
    confirmMock.mockRejectedValueOnce('close')
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [
      { channelId: 'channel-primary', priority: 0 },
      { channelId: 'channel-secondary', priority: 1 },
      { channelId: 'channel-tertiary', priority: 2 },
    ]
    vm.editForm.failoverConfig.enabled = true
    vm.editForm.failoverConfig.maxRetries = 1

    await vm.handleSave()
    await flushPromises()

    expect(confirmMock).toHaveBeenCalledTimes(1)
    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(messageSuccessMock).not.toHaveBeenCalled()
    expect(messageErrorMock).not.toHaveBeenCalled()
  })

  it('does not prompt for recommended max retries when failover is disabled', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [
      { channelId: 'channel-primary', priority: 0 },
      { channelId: 'channel-secondary', priority: 1 },
      { channelId: 'channel-tertiary', priority: 2 },
    ]
    vm.editForm.failoverConfig.enabled = false
    vm.editForm.failoverConfig.maxRetries = 0

    await vm.handleSave()
    await flushPromises()

    expect(confirmMock).not.toHaveBeenCalled()
    expect(createRelayTokenMock).toHaveBeenCalledTimes(1)
  })

  it('does not prompt for recommended max retries in automatic pool mode', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.routingMode = 'automatic-pool'
    vm.editForm.automaticProxyPoolChannelId = automaticProxyPool.id
    vm.editForm.channelConfigs = [
      { channelId: 'channel-primary', priority: 0 },
      { channelId: 'channel-secondary', priority: 1 },
      { channelId: 'channel-tertiary', priority: 2 },
    ]
    vm.editForm.failoverConfig.enabled = true
    vm.editForm.failoverConfig.maxRetries = 0

    await vm.handleSave()
    await flushPromises()

    expect(confirmMock).not.toHaveBeenCalled()
    expect(createRelayTokenMock).toHaveBeenCalledTimes(1)
  })

  it('does not prompt when max retries already covers every ordered channel', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [
      { channelId: 'channel-primary', priority: 0 },
      { channelId: 'channel-secondary', priority: 1 },
      { channelId: 'channel-tertiary', priority: 2 },
    ]
    vm.editForm.failoverConfig.enabled = true
    vm.editForm.failoverConfig.maxRetries = 2

    await vm.handleSave()
    await flushPromises()

    expect(confirmMock).not.toHaveBeenCalled()
    expect(createRelayTokenMock).toHaveBeenCalledTimes(1)
  })

  it('shows and saves blocked channels only for automatic proxy pools', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(
      createRelayTokenFixture({
        routingMode: 'automatic-pool',
        automaticProxyPoolChannelId: automaticProxyPool.id,
        blockedAutomaticProxyPoolChannelIds: ['channel-secondary'],
        channelConfigs: [],
      }),
    )
    await flushPromises()

    expect(wrapper.find('.blocked-automatic-pool-channel-select').exists()).toBe(true)
    expect(vm.editForm.blockedAutomaticProxyPoolChannelIds).toEqual(['channel-secondary'])

    await vm.handleSave()
    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.objectContaining({
        routingMode: 'automatic-pool',
        blockedAutomaticProxyPoolChannelIds: ['channel-secondary'],
      }),
    )

    // Reopen the saved member IDs rather than using the automatic root ID.
    const savedPayload = updateTokenMock.mock.calls.at(-1)?.[1]
    vm.openEditDialog(
      createRelayTokenFixture({
        ...savedPayload,
        automaticProxyPoolChannelId: automaticProxyPool.id,
        channelConfigs: [],
      }),
    )
    await flushPromises()
    expect(vm.editForm.blockedAutomaticProxyPoolChannelIds).toEqual(['channel-secondary'])
    await vm.handleSave()
    expect(updateTokenMock).toHaveBeenLastCalledWith(
      relayToken.id,
      expect.objectContaining({ blockedAutomaticProxyPoolChannelIds: ['channel-secondary'] }),
    )

    vm.openCreateDialog()
    await flushPromises()
    expect(wrapper.find('.blocked-automatic-pool-channel-select').exists()).toBe(false)
  })

  it('uses the selected automatic proxy pool models as token model options', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.routingMode = 'automatic-pool'
    vm.editForm.automaticProxyPoolChannelId = automaticProxyPool.id
    await flushPromises()

    expect(vm.filteredModelIds).toEqual(['gpt-4o', 'provider/model-a'])
  })

  it('does not expose disabled automatic proxy pool members as blockable channels', async () => {
    const disabledMemberPool = {
      ...automaticProxyPool,
      automaticProxyPool: {
        members: [
          ...automaticProxyPool.automaticProxyPool.members,
          { id: 'channel-disabled', name: 'Disabled channel', enabled: false },
        ],
      },
    }
    listChannelsMock.mockResolvedValue([
      channelPrimary,
      channelSecondary,
      channelTertiary,
      disabledMemberPool,
    ])

    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(
      createRelayTokenFixture({
        routingMode: 'automatic-pool',
        automaticProxyPoolChannelId: disabledMemberPool.id,
        blockedAutomaticProxyPoolChannelIds: ['channel-secondary', 'channel-disabled'],
        channelConfigs: [],
      }),
    )
    await flushPromises()

    expect(vm.selectedAutomaticProxyPoolMemberOptions.map((member: any) => member.id)).toEqual([
      'channel-primary',
      'channel-secondary',
    ])
    expect(vm.editForm.blockedAutomaticProxyPoolChannelIds).toEqual(['channel-secondary'])
    expect(wrapper.text()).not.toContain('Disabled channel')
  })

  it('opens a batch-add dialog and appends selected channels in selection order', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    await flushPromises()
    vm.editForm.channelConfigs = [{ tempKey: 'primary', channelId: 'channel-primary', priority: 0 }]
    vm.tokenChannelBatchAddIds = ['channel-tertiary', 'channel-secondary']
    vm.handleBatchAddTokenChannels()

    expect(vm.editForm.channelConfigs.map((config: any) => config.channelId)).toEqual([
      'channel-primary',
      'channel-tertiary',
      'channel-secondary',
    ])
    expect(wrapper.find('.channel-config-toolbar__batch-select').exists()).toBe(false)
    await wrapper.find('.channel-config-toolbar__batch-add-button').trigger('click')
    expect(wrapper.find('.token-channel-batch-add-dialog').exists()).toBe(true)
  })

  it('separates ordered channels from automatic proxy pools in the token editor', async () => {
    const redactedChannel = {
      id: 'redacted-channel',
      name: 'Redacted channel',
      multiplier: 1,
      modelCapabilities: [],
    } as any
    listChannelsMock.mockResolvedValue([
      channelPrimary,
      channelSecondary,
      channelTertiary,
      automaticProxyPool,
      redactedChannel,
    ])

    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    await flushPromises()

    expect(vm.getAvailableChannelOptions('').map((channel: any) => channel.id)).toEqual([
      channelPrimary.id,
      channelSecondary.id,
      channelTertiary.id,
    ])
    expect(vm.tokenChannelBatchAddOptions.map((channel: any) => channel.id)).toEqual([
      channelPrimary.id,
      channelSecondary.id,
      channelTertiary.id,
    ])

    vm.editForm.channelConfigs = [
      { tempKey: 'automatic-pool-config', channelId: automaticProxyPool.id, priority: 0 },
    ]
    vm.editForm.routingMode = 'automatic-pool'
    await flushPromises()

    expect(vm.automaticProxyPoolChannelOptions.map((channel: any) => channel.id)).toEqual([
      automaticProxyPool.id,
    ])

    vm.editForm.routingMode = 'ordered'
    await flushPromises()

    expect(vm.editForm.channelConfigs.map((config: any) => config.channelId)).toEqual([''])
  })

  it('renders amount quota windows with remaining usage details', async () => {
    getRelayTokensMock.mockResolvedValue({
      items: [
        createRelayTokenFixture({
          quotaWindows: [
            {
              id: 'quota-window-amount-only',
              quotaLimit: 8.8888,
              quotaUnit: 'amount',
              quotaWindowHours: 12,
              usedQuota: 0,
              remainingQuota: 8.8888,
              quotaUsagePercent: 0,
              isQuotaExceeded: false,
            },
          ],
        }),
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    })

    const wrapper = mountView()
    await flushPromises()

    const renderedText = wrapper.text()
    expect(renderedText).toContain('0 曲 / 8.8888 曲 / 12小时')
  })

  it('opens quota window detail drawer to show all rules', async () => {
    const wrapper = mountView()
    await flushPromises()

    const moreButton = wrapper.find('button.quota-window-inline__more')

    expect(moreButton.exists()).toBe(true)

    await moreButton.trigger('click')
    await flushPromises()

    const renderedText = wrapper.text()
    expect(renderedText).toContain('6.25 曲 / 12.5 曲 / 天')
    expect(renderedText).toContain('4 请求次数 / 3 请求次数 / 天')
  })

  it('submits the datetime picker ISO value when creating a token', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    await flushPromises()
    expect(wrapper.findComponent(ElDatePickerStub).props('valueFormat')).toBe(
      'YYYY-MM-DDTHH:mm:ss.SSSZ',
    )
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.expiresAt = '2030-01-02T03:04:05.000Z'
    await vm.handleSave()
    await flushPromises()

    expect(createRelayTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: '2030-01-02T03:04:05.000Z' }),
    )
    expect(messageErrorMock).not.toHaveBeenCalled()
  })

  it('normalizes a Date value when editing a token', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    await vm.openEditDialog(createRelayTokenFixture({ expiresAt: '2030-01-02T03:04:05.000Z' }))
    vm.editForm.expiresAt = new Date('2030-01-03T04:05:06.000Z') as any
    await vm.handleSave()
    await flushPromises()

    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.objectContaining({ expiresAt: '2030-01-03T04:05:06.000Z' }),
    )
    expect(messageErrorMock).not.toHaveBeenCalled()
  })

  it('submits default wildcard failover rules when creating a token', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    await vm.handleSave()
    await flushPromises()

    expect(createRelayTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        channelId: 'channel-primary',
        channelConfigs: [{ channelId: 'channel-primary', priority: 0 }],
        failoverConfig: expect.objectContaining({
          enabled: false,
          maxRetries: 1,
          retryStatusCodes: ['4xx', '5xx'],
          failoverThreshold: 0,
          failbackCooldownMinutes: 0,
        }),
      }),
    )
  })

  it('starts conversion rules unselected and prevents same-format conversions', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.addRequestFormatTransform()
    await flushPromises()

    expect(vm.editForm.requestFormatTransforms).toEqual([{}])

    const getSourceNodes = () => wrapper.findAll('.relay-format-transform-column--source button')
    const getTargetNodes = () => wrapper.findAll('.relay-format-transform-column--target button')
    const sourceNodes = getSourceNodes()
    const targetNodes = getTargetNodes()
    expect(sourceNodes).toHaveLength(3)
    expect(targetNodes).toHaveLength(3)
    expect(sourceNodes.every((node) => node.attributes('aria-pressed') === 'false')).toBe(true)
    expect(targetNodes.every((node) => node.attributes('aria-pressed') === 'false')).toBe(true)

    await vm.handleSave()
    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(messageErrorMock).toHaveBeenCalledWith(expect.stringContaining('尚未完成'))

    await sourceNodes[0]!.trigger('click')
    await flushPromises()
    expect(vm.editForm.requestFormatTransforms).toEqual([
      { sourceFormat: 'openai-chat-completions' },
    ])
    expect(getTargetNodes()[0]!.attributes('disabled')).toBeDefined()

    await getTargetNodes()[1]!.trigger('click')
    await flushPromises()
    expect(vm.editForm.requestFormatTransforms).toEqual([
      { sourceFormat: 'openai-chat-completions', targetFormat: 'openai-responses' },
    ])
    expect(getSourceNodes()[1]!.attributes('disabled')).toBeDefined()

    await vm.handleSave()
    expect(createRelayTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        requestFormatTransforms: [
          { sourceFormat: 'openai-chat-completions', targetFormat: 'openai-responses' },
        ],
      }),
    )
  })

  it('normalizes and submits custom wildcard and regex rules on update', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(relayToken)
    vm.editForm.failoverConfig.retryStatusCodes = [' 4XX ', '/^5(02|03)$/', '503', '4xx']
    await vm.handleSave()
    await flushPromises()

    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.objectContaining({
        failoverConfig: expect.objectContaining({
          retryStatusCodes: ['4xx', '/^5(02|03)$/', '503'],
        }),
      }),
    )
  })

  it('normalizes quota window rules before submit', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.quotaWindowsEnabled = true
    vm.editForm.quotaWindows = [
      {
        id: 'window-1',
        quotaUnit: 'amount',
        quotaLimit: 12.34567,
        quotaWindowHours: 24,
        months: 0,
        days: 1,
        hours: 0,
        minutes: 0,
      },
      {
        id: 'window-2',
        quotaUnit: 'token',
        quotaLimit: 42.8,
        quotaWindowHours: 5.5,
        months: 0,
        days: 0,
        hours: 5,
        minutes: 30,
      },
    ]

    await vm.handleSave()
    await flushPromises()

    expect(createRelayTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        quotaWindows: [
          {
            quotaUnit: 'amount',
            quotaLimit: 12.3457,
            quotaWindowHours: 24,
          },
          {
            quotaUnit: 'token',
            quotaLimit: 42,
            quotaWindowHours: 5.5,
          },
        ],
      }),
    )
  })

  it('omits quotaWindows on update when existing disabled state remains unchanged', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(createRelayTokenFixture({ quotaWindows: [] }))
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.quotaWindowsEnabled = false
    vm.editForm.quotaWindows = []

    await vm.handleSave()
    await flushPromises()

    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.not.objectContaining({
        quotaWindows: expect.anything(),
      }),
    )
  })

  it('sends quotaWindows empty array on update when user clears existing windows', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(relayToken)
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.quotaWindowsEnabled = false
    vm.editForm.quotaWindows = []

    await vm.handleSave()
    await flushPromises()

    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.objectContaining({
        quotaWindows: [],
      }),
    )
  })

  it('replaces quotaWindows with non-empty array on update', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(relayToken)
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.quotaWindowsEnabled = true
    vm.editForm.quotaWindows = [
      {
        id: 'window-replace-1',
        quotaUnit: 'request',
        quotaLimit: 9,
        quotaWindowHours: 12,
        months: 0,
        days: 0,
        hours: 12,
        minutes: 0,
      },
    ]

    await vm.handleSave()
    await flushPromises()

    expect(updateTokenMock).toHaveBeenCalledWith(
      relayToken.id,
      expect.objectContaining({
        quotaWindows: [
          {
            quotaUnit: 'request',
            quotaLimit: 9,
            quotaWindowHours: 12,
          },
        ],
      }),
    )
  })

  it('rejects duplicate quota window rules before submit', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.quotaWindowsEnabled = true
    vm.editForm.quotaWindows = [
      {
        id: 'window-1',
        quotaUnit: 'request',
        quotaLimit: 10,
        quotaWindowHours: 24,
        months: 0,
        days: 1,
        hours: 0,
        minutes: 0,
      },
      {
        id: 'window-2',
        quotaUnit: 'request',
        quotaLimit: 20,
        quotaWindowHours: 24,
        months: 0,
        days: 1,
        hours: 0,
        minutes: 0,
      },
    ]

    await vm.handleSave()
    await flushPromises()

    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(messageErrorMock).toHaveBeenCalledWith(expect.stringContaining('不能重复'))
  })

  it('shows validation error for invalid custom retry rules', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openEditDialog(relayToken)
    vm.editForm.failoverConfig.retryStatusCodes = ['bad-rule']
    await vm.handleSave()
    await flushPromises()

    expect(updateTokenMock).not.toHaveBeenCalled()
    expect(messageErrorMock).toHaveBeenCalledWith(expect.stringContaining('bad-rule'))
  })

  it('normalizes ip whitelist entries before submit', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.openCreateDialog()
    vm.editForm.channelConfigs = [{ channelId: 'channel-primary', priority: 0 }]
    vm.editForm.channelId = 'channel-primary'
    vm.editForm.ipWhitelist = [' 127.0.0.1 ', '203.0.113.10', '127.0.0.1', '', ' 10.0.0.0/24 ']

    await vm.handleSave()
    await flushPromises()

    expect(createRelayTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ipWhitelist: '127.0.0.1\n203.0.113.10\n10.0.0.0/24',
      }),
    )
    expect(vm.editForm.ipWhitelist).toEqual(['127.0.0.1', '203.0.113.10', '10.0.0.0/24'])
  })

  it('loads switch logs for a token on demand', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    await vm.openSwitchLogsDialog(relayToken)
    await flushPromises()

    expect(getTokenSwitchLogsMock).toHaveBeenCalledWith(relayToken.id, 50, undefined)
  })

  it('refreshes token after confirmation and copies the new token', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    await vm.handleRefreshToken(relayToken)
    await flushPromises()

    expect(confirmMock).toHaveBeenCalledTimes(1)
    expect(refreshRelayTokenMock).toHaveBeenCalledWith(relayToken.id, undefined)
    expect(clipboardWriteTextMock).toHaveBeenCalledWith('rlt_refreshed_token_value')
    expect(messageSuccessMock).toHaveBeenCalledWith('令牌刷新成功，已复制到剪贴板')
    expect(getRelayTokensMock).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])('renders metadata-only tokens safely on desktop=%s', async (desktop) => {
    deviceModeMock.isDesktop = desktop
    deviceModeMock.isMobile = !desktop
    getRelayTokensMock.mockResolvedValue({
      items: [{ ...relayToken, token: undefined, name: null }],
      page: 1,
      pageSize: 20,
      total: 1,
    })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    expect(wrapper.text()).toContain('未获准读取令牌凭据')
    expect(vm.getCcswitchLaunchFormats({ ...relayToken, token: undefined })).toEqual([])
    await vm.openSwitchLogsDialog({ ...relayToken, token: undefined, name: null })
    expect(vm.currentSwitchLogTokenName).toBe(relayToken.id.slice(0, 12))
    wrapper.unmount()
  })
  it('never copies missing credentials or opens credential scripts', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.copyToken(undefined)
    await vm.handleMoreCommand('export-ccswitch', { ...relayToken, token: undefined })
    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
    expect(messageWarningMock).toHaveBeenCalledTimes(2)
    expect(vm.showBalanceScriptDialog).toBe(false)
    wrapper.unmount()
  })
  it('does not silently drop redacted rows during bulk credential copy', async () => {
    const rows = [relayToken, { ...relayToken, id: 'metadata-only', token: undefined }]
    getRelayTokensMock.mockResolvedValue({ items: rows, page: 1, pageSize: 20, total: 2 })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.handleTokenSelectionChange(rows)
    await vm.handleBatchTokenCommand('copy-token-value')
    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
    expect(messageWarningMock).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
  it('handles a refreshed token without disclosing or fabricating its credential', async () => {
    refreshRelayTokenMock.mockResolvedValue({ ...relayToken, token: undefined })
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.handleRefreshToken(relayToken)
    await flushPromises()
    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
    expect(messageSuccessMock).toHaveBeenCalledWith('令牌刷新成功')
    wrapper.unmount()
  })
  it('copies token text to clipboard', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.copyToken(relayToken.token)
    await flushPromises()

    expect(clipboardWriteTextMock).toHaveBeenCalledWith(relayToken.token)
    expect(messageSuccessMock).toHaveBeenCalledTimes(1)
  })
  it('confirms composite members and saves them without direct channel bindings', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.openCreateDialog()
    vm.editForm.routingMode = 'composite'
    vm.editForm.memberTokenConfigs = [
      { tokenId: 'owned-a', priority: 7, enabled: true },
      { tokenId: 'owned-b', priority: 3, enabled: false },
    ]
    await flushPromises()
    await vm.handleSave()
    await flushPromises()
    expect(confirmMock).toHaveBeenCalled()
    const payload = createRelayTokenMock.mock.calls[0]![0]
    expect(payload.routingMode).toBe('composite')
    expect(payload.memberTokenConfigs).toEqual([
      { tokenId: 'owned-a', priority: 0, enabled: true },
      { tokenId: 'owned-b', priority: 1, enabled: false },
    ])
    expect(payload).not.toHaveProperty('channelId')
    expect(payload).not.toHaveProperty('channelConfigs')
    wrapper.unmount()
  })
  it('disables the drawer during channel loading and queues a single save until mapping inspection finishes', async () => {
    vi.useFakeTimers()
    let resolveChannels!: (value: unknown) => void
    let resolveMapping!: (value: unknown) => void
    listChannelsMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveChannels = resolve
      }),
    )
    mappingOptionsMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveMapping = resolve
      }),
    )
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(relayToken)
    await flushPromises()
    expect(vm.editFormBusy).toBe(true)
    expect(vm.editSaveBlocked).toBe(true)
    const pendingSave = vm.handleSave()
    await vm.handleSave()
    await vi.advanceTimersByTimeAsync(310)
    await flushPromises()
    expect(updateTokenMock).not.toHaveBeenCalled()
    resolveChannels([channelPrimary, channelSecondary, channelTertiary, automaticProxyPool])
    await flushPromises()
    expect(updateTokenMock).not.toHaveBeenCalled()
    resolveMapping({ items: [], total: 0, page: 1, pageSize: 20 })
    await flushPromises()
    await pendingSave
    expect(updateTokenMock).toHaveBeenCalledTimes(1)
    expect(vm.saving).toBe(false)
    wrapper.unmount()
  })

  it('cancels a queued save when the drawer is closed before its requests finish', async () => {
    vi.useFakeTimers()
    let resolveMapping!: (value: unknown) => void
    mappingOptionsMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveMapping = resolve
      }),
    )
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(relayToken)
    await flushPromises()
    const pendingSave = vm.handleSave()
    await vi.advanceTimersByTimeAsync(310)
    await flushPromises()
    vm.showEditDialog = false
    await flushPromises()
    await pendingSave
    resolveMapping({ items: [], total: 0, page: 1, pageSize: 20 })
    await flushPromises()
    expect(updateTokenMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('refuses a queued save after failed mapping admission and permits retry', async () => {
    vi.useFakeTimers()
    mappingOptionsMock.mockRejectedValueOnce(new Error('fixture-only failure'))
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(relayToken)
    await flushPromises()
    const pendingSave = vm.handleSave()
    await vi.advanceTimersByTimeAsync(310)
    await flushPromises()
    await pendingSave
    expect(updateTokenMock).not.toHaveBeenCalled()
    expect(vm.editSaveBlocked).toBe(true)
    expect(vm.saving).toBe(false)
    await wrapper
      .getComponent(TokenModelMappingRulesEditor)
      .get('[data-testid="retry-candidates"]')
      .trigger('click')
    await flushPromises()
    expect(vm.editSaveBlocked).toBe(false)
    await vm.handleSave()
    expect(updateTokenMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('configures a composite copy before creating it while keeping the original immutable', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    const original = createRelayTokenFixture({
      routingMode: 'composite',
      modelMappingRules: [
        {
          source: 'public',
          target: 'actual',
          channelIds: ['channel-primary'],
          preference: 'original-first',
        },
      ],
      memberTokenConfigs: [{ tokenId: 'owned-a', priority: 0, enabled: true }],
    })
    const before = JSON.stringify(original)
    await vm.openEditDialog(original)
    expect(vm.showEditDialog).toBe(false)
    expect(messageWarningMock).toHaveBeenCalled()
    await vm.handleMoreCommand('configure-copy', original)
    await flushPromises()
    expect(vm.editMode).toBe('create')
    expect(vm.currentEditId).toBe('')
    expect(vm.editForm.token).toBe('')
    expect(vm.editForm.modelMappingRules).toEqual(original.modelMappingRules)
    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(duplicateTokenMock).not.toHaveBeenCalled()
    expect(updateTokenMock).not.toHaveBeenCalled()
    vm.editForm.modelMappingRules[0].target = 'replacement'
    await flushPromises()
    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(duplicateTokenMock).not.toHaveBeenCalled()
    expect(updateTokenMock).not.toHaveBeenCalled()
    await vm.handleSave()
    await flushPromises()
    const payload = createRelayTokenMock.mock.calls[0]![0]
    expect(payload.modelMappingRules[0].target).toBe('replacement')
    expect(payload.memberTokenConfigs).toEqual(original.memberTokenConfigs)
    expect(payload.token).toBeUndefined()
    expect(payload).not.toHaveProperty('modelMapping')
    expect(createRelayTokenMock).toHaveBeenCalledTimes(1)
    expect(duplicateTokenMock).not.toHaveBeenCalled()
    expect(updateTokenMock).not.toHaveBeenCalled()
    expect(JSON.stringify(original)).toBe(before)
    wrapper.unmount()
  })

  it('retains immediate duplicate behavior and does not copy its credential automatically', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.handleMoreCommand('duplicate', relayToken)
    expect(duplicateTokenMock).toHaveBeenCalledWith(relayToken.id, expect.any(Object))
    expect(vm.showEditDialog).toBe(false)
    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(clipboardWriteTextMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('passes only the edited multiplier ceiling into the model mapping draft and clears it explicitly', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(relayToken)
    vm.editForm.failoverConfig.maxAcceptedChannelMultiplier = 2.5
    await flushPromises()
    const editor = wrapper.getComponent(TokenModelMappingRulesEditor)
    expect(editor.props('draft').failoverConfig).toEqual({ maxAcceptedChannelMultiplier: 2.5 })
    vm.editForm.failoverConfig.maxAcceptedChannelMultiplier = null
    await flushPromises()
    expect(editor.props('draft').failoverConfig).toEqual({ maxAcceptedChannelMultiplier: null })
    expect(createRelayTokenMock).not.toHaveBeenCalled()
    expect(updateTokenMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('normalizes legacy mappings on edit and saves only rules, including explicit clearing', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(createRelayTokenFixture({ modelMapping: { friendly: 'actual' } }))
    expect(vm.editForm.modelMappingRules).toEqual([
      { source: 'friendly', target: 'actual', preference: 'mapping-first' },
    ])
    await vm.handleSave()
    expect(updateTokenMock.mock.calls[0]![1].modelMappingRules).toEqual(
      vm.editForm.modelMappingRules,
    )
    expect(updateTokenMock.mock.calls[0]![1]).not.toHaveProperty('modelMapping')
    await vm.openEditDialog(createRelayTokenFixture({ modelMapping: { friendly: 'actual' } }))
    vm.editForm.modelMappingRules = []
    await vm.handleSave()
    expect(updateTokenMock.mock.calls[1]![1].modelMappingRules).toEqual([])
    wrapper.unmount()
  })

  it('removes mapping scopes when an ordered channel is removed', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(
      createRelayTokenFixture({
        channelConfigs: [
          { channelId: 'channel-primary', priority: 0 },
          { channelId: 'channel-secondary', priority: 1 },
          { channelId: 'channel-tertiary', priority: 2 },
        ],
        modelMappingRules: [
          {
            source: 'deepseek-*',
            target: 'deepseek-v4.1-flash',
            channelIds: ['channel-secondary', 'channel-tertiary'],
            preference: 'mapping-first',
          },
          {
            source: 'global',
            target: 'mapped',
            preference: 'original-first',
          },
          {
            source: 'removed-only',
            target: 'unused',
            channelIds: ['channel-secondary'],
            preference: 'mapping-first',
          },
        ],
      }),
    )

    vm.removeChannelConfig(1)
    await flushPromises()

    expect(vm.editForm.modelMappingRules).toEqual([
      {
        source: 'deepseek-*',
        target: 'deepseek-v4.1-flash',
        channelIds: ['channel-tertiary'],
        preference: 'mapping-first',
      },
      {
        source: 'global',
        target: 'mapped',
        preference: 'original-first',
      },
    ])
    wrapper.unmount()
  })

  it('unions channel aliases, exact own sources and saved models for ordinary and composite drafts', async () => {
    listChannelsMock.mockResolvedValue([
      {
        ...channelPrimary,
        modelMappings: [
          { requestModelPattern: 'channel-alias' },
          { requestModelPattern: 'wild-*' },
        ],
      },
    ])
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(
      createRelayTokenFixture({
        modelMappingRules: [
          { source: 'own-alias', target: 'actual', preference: 'mapping-first' },
          { source: 'own-*', target: 'actual', preference: 'mapping-first' },
        ],
      }),
    )
    expect(vm.filteredModelIds).toEqual(
      expect.arrayContaining(['gpt-4o', 'channel-alias', 'own-alias', 'custom-model']),
    )
    expect(vm.filteredModelIds).not.toContain('wild-*')
    expect(vm.filteredModelIds).not.toContain('own-*')
    vm.editForm.routingMode = 'composite'
    vm.compositionModelIds = ['member-model', 'member-alias']
    await flushPromises()
    expect(vm.filteredModelIds).toEqual(
      expect.arrayContaining(['member-model', 'member-alias', 'own-alias', 'custom-model']),
    )
    wrapper.unmount()
  })

  it('exports normalized rules without the legacy object', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.handleMoreCommand(
      'copy-json',
      createRelayTokenFixture({ modelMapping: { alias: 'actual' } }),
    )
    const payload = JSON.parse(clipboardWriteTextMock.mock.calls[0]![0])[0]
    expect(payload.modelMappingRules).toEqual([
      { source: 'alias', target: 'actual', preference: 'mapping-first' },
    ])
    expect(payload).not.toHaveProperty('modelMapping')
    wrapper.unmount()
  })

  it('keeps edits intact when a routing mode switch is cancelled', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as any
    await vm.openEditDialog(relayToken)
    vm.editForm.routingMode = 'composite'
    vm.editForm.memberTokenConfigs = [{ tokenId: 'owned-a', priority: 0, enabled: true }]
    confirmMock.mockRejectedValueOnce('cancel')
    await vm.handleSave()
    await flushPromises()
    expect(updateTokenMock).not.toHaveBeenCalled()
    expect(vm.editForm.memberTokenConfigs).toHaveLength(1)
    expect(vm.saving).toBe(false)
    wrapper.unmount()
  })
})
