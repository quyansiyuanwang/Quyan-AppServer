// @vitest-environment jsdom
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ChannelModelDiscovery from '@/components/relay/ChannelModelDiscovery.vue'
vi.mock('@/locales', () => ({ i18ns: { t: (key: string) => key } }))
const slot = (name: string) =>
  defineComponent({
    name,
    setup(_, { slots, attrs }) {
      return () => h('button', attrs, slots.default?.())
    },
  })
const mountDiscovery = () =>
  mount(ChannelModelDiscovery, {
    props: {
      loading: false,
      allowApplication: true,
      selected: ['existing'],
      models: [
        { id: 'alias-a', matched: true, pricingModel: 'model-a' },
        { id: 'alias-a2', matched: true, pricingModel: 'model-a' },
        { id: 'unlisted', matched: false },
      ],
    },
    global: {
      stubs: {
        'el-button': slot('ElButton'),
        'el-checkbox': slot('ElCheckbox'),
        'el-tag': slot('ElTag'),
        'el-input': slot('ElInput'),
      },
    },
  })
describe('upstream model discovery', () => {
  it('selects matched prices without duplicates and keeps unlisted models disabled', async () => {
    const wrapper = mountDiscovery()
    const button = wrapper
      .findAll('button')
      .find((item) => item.text() === 'relay.pricingSelectMatched')!
    await button.trigger('click')
    expect(wrapper.emitted('update:selected')).toEqual([[['existing', 'model-a']]])
    expect(
      wrapper.findAllComponents({ name: 'ElCheckbox' }).at(-1)?.attributes('disabled'),
    ).toBeDefined()
  })
  it('opens a price application for an unmatched model', async () => {
    const wrapper = mountDiscovery()
    await wrapper
      .findAll('button')
      .find((item) => item.text() === 'relay.applyModelPricing')!
      .trigger('click')
    expect(wrapper.emitted('apply-pricing')).toEqual([['unlisted']])
  })
})
