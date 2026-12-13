import { describe, expect, it } from 'vitest'
import { formatBytes, formatTokens, preferredModel, withAnthropicPricing, withGeminiPricing } from '@shared/assistant/llm/modelCatalog'

const model = (id: string) => ({ id, supportsTools: true })

describe('model catalog', () => {
  it('prices known Anthropic models and classes them by input price', () => {
    expect(withAnthropicPricing(model('claude-opus-5-5'))).toMatchObject({ price: { input: 4, output: 20 }, cost: 'high' })
    expect(withAnthropicPricing(model('claude-sonnet-5-5'))).toMatchObject({ price: { input: 2, output: 10 }, cost: 'medium' })
    expect(withAnthropicPricing(model('claude-haiku-4-5'))).toMatchObject({ price: { input: 1, output: 5 }, cost: 'low' })
  })

  it('prices a dated model id like its alias', () => {
    expect(withAnthropicPricing(model('claude-haiku-4-5-20251001'))).toMatchObject({ price: { input: 1, output: 5 }, cost: 'low' })
  })

  it('leaves models it has no published price for unpriced, never guessed', () => {
    expect(withAnthropicPricing(model('claude-opus-4-5-20251101'))).toEqual(model('claude-opus-4-5-20251101'))
    expect(withAnthropicPricing(model('claude-future-9'))).toEqual(model('claude-future-9'))
    expect(withGeminiPricing(model('gemini-flash-latest'))).toEqual(model('gemini-flash-latest'))
  })

  it('marks Gemini free-tier and paid-only models from Google\'s pricing page', () => {
    expect(withGeminiPricing(model('gemini-3.8-flash')).cost).toBe('free')
    expect(withGeminiPricing(model('gemini-3.5-flash-lite')).cost).toBe('free')
    expect(withGeminiPricing(model('gemini-3.1-pro-preview')).cost).toBe('paid')
  })

  it('formats token counts and sizes compactly', () => {
    expect([formatTokens(1_000_000), formatTokens(1_048_576), formatTokens(200_000), formatTokens(16_384), formatTokens(512)])
      .toEqual(['1M', '1M', '200K', '16K', '512'])
    expect(formatBytes(2_497_000_000)).toBe('2.5 GB')
  })
  it('starts a provider on its cheapest priced model', () => {
    const priced = [withAnthropicPricing(model('claude-opus-5-5')), withAnthropicPricing(model('claude-haiku-4-5')), model('claude-new')]
    expect(preferredModel('anthropic', priced)).toBe('claude-haiku-4-5')
  })

  it('starts on a small model when no prices are known', () => {
    expect(preferredModel('anthropic', [model('claude-opus-x'), model('claude-haiku-x')])).toBe('claude-haiku-x')
    expect(preferredModel('openai', [model('gpt-5'), model('gpt-5-nano'), model('gpt-5-mini')])).toBe('gpt-5-mini')
    expect(preferredModel('openai', [model('gpt-5'), model('o9-mini-high'), model('o9-mini')])).toBe('o9-mini-high')
    expect(preferredModel('openai', [model('gpt-5'), model('gpt-5-minimal')])).toBe('gpt-5')
    expect(preferredModel('gemini', [model('gemini-3.5-flash'), model('gemini-3.8-flash'), model('gemini-3.9-flash-lite')])).toBe('gemini-3.8-flash')
    expect(preferredModel('ollama', [model('llama3'), model('qwen3')])).toBe('llama3')
  })

  it('never starts on a model that cannot use tools', () => {
    expect(preferredModel('anthropic', [{ id: 'claude-haiku-x', supportsTools: false }, model('claude-opus-x')])).toBe('claude-opus-x')
    expect(preferredModel('anthropic', [{ id: 'claude-haiku-x', supportsTools: false }])).toBeUndefined()
  })
})
