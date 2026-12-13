/**
 * Facts about models that the providers' model-listing APIs do not return:
 * list prices, free-tier availability, and which models are small.
 *
 * Copied from the providers' published pricing, with the date it was read.
 * Prices change: update the tables and the dates together. A model missing
 * here simply shows no price, never a guessed one.
 */
import type { CostTier, ModelInfo } from './chatProvider';

/** When the Anthropic prices below were taken from Anthropic's model table. */
export const ANTHROPIC_PRICES_AS_OF = '2026-09-25';

/** USD per million input / output tokens, first-party API list prices. */
const ANTHROPIC_PRICES: Record<string, { input: number; output: number }> = {
    'claude-fable-5-1': { input: 10, output: 50 },
    'claude-fable-5': { input: 10, output: 50 },
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-opus-5': { input: 5, output: 25 },
    'claude-opus-4-8': { input: 5, output: 25 },
    'claude-opus-4-7': { input: 5, output: 25 },
    'claude-opus-4-6': { input: 5, output: 25 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-sonnet-5': { input: 2, output: 10 },
    'claude-sonnet-4-6': { input: 3, output: 15 },
    'claude-haiku-4-5': { input: 1, output: 5 },
};

/** When Google's Gemini API pricing page was read for the lists below. */
export const GEMINI_PRICING_AS_OF = '2026-10-06';

/** Models whose standard input and output Google lists as free of charge on the free tier. */
const GEMINI_FREE_TIER = new Set([
    'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash',
    'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
]);

const GEMINI_PAID_ONLY = new Set(['gemini-3.1-pro-preview', 'gemini-omni-1.1-flash', 'gemini-omni-flash-preview']);

/** Cost class from the input price: the part most of an agent turn spends. */
function tierFromPrice(input: number): CostTier {
    if (input <= 1) return 'low';
    if (input <= 3) return 'medium';
    return 'high';
}

/**
 * Adds price and cost class to an Anthropic model, when the table has it.
 * The API lists some models by dated id (`claude-haiku-4-5-20251001`), priced
 * the same as their alias.
 */
export function withAnthropicPricing(model: ModelInfo): ModelInfo {
    const price = ANTHROPIC_PRICES[model.id] ?? ANTHROPIC_PRICES[model.id.replace(/-\d{8}$/, '')];
    return price ? { ...model, price, cost: tierFromPrice(price.input) } : model;
}

export function withGeminiPricing(model: ModelInfo): ModelInfo {
    if (GEMINI_FREE_TIER.has(model.id)) return { ...model, cost: 'free' };
    if (GEMINI_PAID_ONLY.has(model.id)) return { ...model, cost: 'paid' };
    return model;
}

/**
 * How to recognise a provider's small models, tried in order when the
 * provider lists no prices. A rule names exact ids (in order of preference)
 * or a pattern; `newestFirst` prefers the highest version among the matches.
 */
interface SmallModelRule {
    ids?: string[];
    pattern?: RegExp;
    newestFirst?: boolean;
}

const SMALL_MODELS: Record<string, SmallModelRule[]> = {
    anthropic: [{ pattern: /haiku/ }],
    openai: [{ ids: ['gpt-5-mini', 'gpt-5-nano'] }, { pattern: /-(mini|nano)\b/ }],
    // The newest plain Flash model: capable, and on Google's free tier.
    gemini: [{ pattern: /^gemini-[\d.]+-flash$/, newestFirst: true }],
    // Whatever Claude Code itself recommends, so the choice matches the user's Claude Code.
    'claude-code': [{ ids: ['default'] }],
};

function versionOf(id: string): number {
    return parseFloat(id.split('-')[1]);
}

function smallModel(provider: string, usable: string[]): string | undefined {
    for (const rule of SMALL_MODELS[provider] ?? []) {
        const matches = rule.ids
            ? rule.ids.filter(id => usable.includes(id))
            : usable.filter(id => rule.pattern!.test(id));
        if (rule.newestFirst) matches.sort((a, b) => versionOf(b) - versionOf(a));
        if (matches.length) return matches[0];
    }
    return undefined;
}

/**
 * The model a provider starts on when none is chosen yet: always the
 * cheapest capable one, never an expensive model; the user can pick a bigger
 * one themselves. Where prices are known the lowest input price wins,
 * otherwise the provider's small models are preferred.
 */
export function preferredModel(provider: string, available: ModelInfo[]): string | undefined {
    const usableModels = available.filter(m => m.supportsTools);
    const usable = usableModels.map(m => m.id);
    if (!usable.length) return undefined;
    // A subscription CLI names its own default: start where the user's CLI would.
    const recommended = usableModels.find(m => m.recommended);
    if (recommended) return recommended.id;
    const priced = usableModels.filter(m => m.price).sort((a, b) => a.price!.input - b.price!.input);
    if (priced.length) return priced[0].id;
    return smallModel(provider, usable) ?? usable[0];
}

/** Compact token counts: 1M, 200K, 16K. */
export function formatTokens(tokens: number): string {
    if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
    if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
    return String(tokens);
}

export function formatBytes(bytes: number): string {
    return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}
