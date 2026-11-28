// @vitest-environment jsdom
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ModelPricingApplicationsPanel from '@/components/relay/ModelPricingApplicationsPanel.vue'
import ModelPricingFields from '@/components/relay/ModelPricingFields.vue'
const { create, list, review, templates } = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  review: vi.fn(),
  templates: vi.fn(),
}))
vi.mock('@/locales', () => ({ i18ns: { t: (key: string) => key } }))
vi.mock('@/service/modelPricingApplicationService', () => ({
  modelPricingApplicationService: { create, list, review },
}))
vi.mock('@/service/modelPricingService', () => ({
  modelPricingService: { getModelPricing: templates },
}))
vi.mock('@/stores/permissionStore', () => ({
  usePermissionStore: () => ({ hasPermission: () => true }),
}))
vi.mock('@/composables/usePageDevice', () => ({ usePageDevice: () => ({ isDesktop: true }) }))
vi.mock('@/utils/elementPlusRuntime', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn() },
}))
vi.mock('@/utils/requestErrorNotice', () => ({ showRequestErrorNotice: vi.fn() }))
const pricing = {
  model: 'Model',
  modelId: 'upstream/model',
  pricingType: 'token-based' as const,
  inputPrice: 1,
  outputPrice: 2,
  fixedPrice: 0,
  cacheCreationMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  supportedFormats: 'openai-chat-completions',
}
const row = {
  id: 'request-1',
  proposedPricing: pricing,
  reviewStatus: 'pending',
  submittedByUserId: 'user-1',
}
const slot = (name: string) =>
  defineComponent({
    name,
    setup(_, { slots, attrs }) {
      return () =>
        h(name === 'ElButton' ? 'button' : 'div', attrs, [
          slots.default?.(),
          slots.footer?.(),
          slots.header?.(),
        ])
    },
  })
const mountPanel = (management = false, beforeApprove?: () => Promise<boolean>) =>
  mount(ModelPricingApplicationsPanel, {
    props: { management, beforeApprove },
    global: {
      stubs: {
        ModelPricingFields: true,
        'el-card': slot('ElCard'),
        'el-drawer': slot('ElDrawer'),
        'el-button': slot('ElButton'),
        'el-form': slot('ElForm'),
        'el-form-item': slot('ElFormItem'),
        'el-select': slot('ElSelect'),
        'el-option': slot('ElOption'),
        'el-input': slot('ElInput'),
        'el-pagination': slot('ElPagination'),
        'el-alert': slot('ElAlert'),
        'el-descriptions': slot('ElDescriptions'),
        'el-descriptions-item': slot('ElDescriptionsItem'),
        'el-tag': slot('ElTag'),
        'el-table': slot('ElTable'),
        'el-table-column': defineComponent({
          setup(_, { slots }) {
            return () => h('div', slots.default?.({ row }))
          },
        }),
      },
    },
  })
beforeEach(() => {
  vi.clearAllMocks()
  list.mockResolvedValue({ items: [row], page: 1, pageSize: 20, total: 1 })
  templates.mockResolvedValue([])
  create.mockResolvedValue(row)
  review.mockResolvedValue({ ...row, reviewStatus: 'approved' })
})
describe('model price applications', () => {
  it('submits a prefilled discovery application through the user endpoint', async () => {
    const wrapper = mountPanel()
    await wrapper.vm.open(pricing)
    await wrapper
      .findAll('button')
      .find((item) => item.text() === 'relay.applyModelPricing')!
      .trigger('click')
    // The header opens a blank application; submit through the footer after restoring the prefill.
    await wrapper.vm.open(pricing)
    await wrapper
      .findAll('button')
      .filter((item) => item.text() === 'relay.applyModelPricing')
      .at(-1)!
      .trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({ pricing, description: undefined })
    expect(list).toHaveBeenCalledWith(true, expect.objectContaining({ page: 1, pageSize: 20 }))
  })
  it('copies template prices without sending database IDs or replacing model identity', async () => {
    templates.mockResolvedValue([
      {
        id: 'server-id',
        model: 'template',
        provider: 'template-provider',
        pricingType: 'token-based',
        inputPrice: 9,
        outputPrice: 10,
      },
    ])
    const wrapper = mountPanel()
    await wrapper.vm.open(pricing)
    wrapper.findAllComponents({ name: 'ElSelect' }).at(-1)!.vm.$emit('change', 'template')
    await wrapper.vm.$nextTick()
    const fields = wrapper.findComponent(ModelPricingFields).props('value')
    expect(fields).toMatchObject({
      model: 'Model',
      modelId: 'upstream/model',
      inputPrice: 9,
      outputPrice: 10,
    })
    expect(fields).not.toHaveProperty('id')
    expect(fields).not.toHaveProperty('provider')
  })
  it('honors the unsaved-settings guard and submits adjusted approved prices', async () => {
    const guard = vi.fn().mockResolvedValue(false),
      wrapper = mountPanel(true, guard)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((item) => item.text() === 'relay.pricingReview')!
      .trigger('click')
    const fields = wrapper.findComponent(ModelPricingFields).props('value')
    fields.inputPrice = 5
    const approve = wrapper
      .findAll('button')
      .find((item) => item.text() === 'relay.pricingApprove')!
    await approve.trigger('click')
    await flushPromises()
    expect(review).not.toHaveBeenCalled()
    guard.mockResolvedValue(true)
    await approve.trigger('click')
    await flushPromises()
    expect(review).toHaveBeenCalledWith(
      'request-1',
      expect.objectContaining({
        action: 'approve',
        pricing: expect.objectContaining({ inputPrice: 5 }),
      }),
    )
    expect(wrapper.emitted('approved')).toHaveLength(1)
  })
})
