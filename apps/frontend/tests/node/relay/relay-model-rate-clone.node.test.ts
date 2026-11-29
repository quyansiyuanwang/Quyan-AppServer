import { describe, expect, it } from 'vitest'
import { cloneModelRate, type ModelRateRow } from '@/views/relay/relay-settings/relayModelRates'
const source: ModelRateRow = {
  model: 'Model',
  modelId: 'upstream/model',
  pricingType: 'token-based',
  inputPrice: 1.25,
  outputPrice: 2.5,
  fixedPrice: 0.05,
  cacheCreationMultiplier: 1.25,
  cacheReadMultiplier: 0.1,
  supportedFormats: ['openai-chat-completions'],
}
describe('clone model pricing', () => {
  it('preserves upstream identity and prices while generating an unused name', () => {
    const copy = cloneModelRate(source, [
      source,
      { ...source, model: 'model-copy' },
      { ...source, model: 'Model-copy-2' },
    ])
    expect(copy).toEqual({ ...source, model: 'Model-copy-3' })
    expect(copy).not.toBe(source)
    expect(copy.supportedFormats).not.toBe(source.supportedFormats)
    if (Array.isArray(copy.supportedFormats)) copy.supportedFormats.push('anthropic')
    expect(source.supportedFormats).toEqual(['openai-chat-completions'])
  })
  it('supports legacy implicit IDs and per-request prices', () => {
    const copy = cloneModelRate({ ...source, modelId: '', pricingType: 'per-request' }, [source])
    expect(copy).toMatchObject({
      model: 'Model-copy',
      modelId: 'Model',
      pricingType: 'per-request',
      fixedPrice: 0.05,
    })
  })
})
