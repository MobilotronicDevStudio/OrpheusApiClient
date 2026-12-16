/**
 * The models the user's own Claude Code offers, as its `/model` picker lists
 * them, asked of the CLI itself.
 *
 * A subscription has no API to list models, and which models a plan offers
 * changes, so the CLI is the only source that matches what the user sees in
 * Claude Code. It answers an `initialize` control request without calling a
 * model. The reply also describes the account; only
 * `models` is read.
 */
import type { ModelInfo } from '../../../shared/assistant/llm/chatProvider';
import type { Json } from './cliProcess';

function isObject(value: unknown): value is Json {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class ClaudeModels {
    //#region private
    private static toModel(entry: Json): ModelInfo | undefined {
        if (typeof entry.value !== 'string' || !entry.value) return undefined;
        const model: ModelInfo = { id: entry.value, supportsTools: true, cost: 'subscription' };
        if (typeof entry.displayName === 'string' && entry.displayName) model.displayName = entry.displayName;
        if (typeof entry.description === 'string' && entry.description) model.details = entry.description;
        if (entry.overflow === true) model.secondary = true;
        return model;
    }
    //#endregion

    //#region public
    /** The models in Claude Code's reply to `initialize`. */
    public static read(reply: Json): ModelInfo[] {
        const entries = Array.isArray(reply.models) ? reply.models : [];
        return entries.filter(isObject).map(entry => ClaudeModels.toModel(entry)).filter((m): m is ModelInfo => !!m);
    }
    //#endregion
}
