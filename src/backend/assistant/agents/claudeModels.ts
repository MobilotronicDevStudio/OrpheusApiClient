/**
 * The models the user's own Claude Code offers, as its `/model` picker lists
 * them, asked of the CLI itself.
 *
 * A subscription has no API to list models, and which models a plan offers
 * changes, so the CLI is the only source that matches what the user sees in
 * Claude Code. It answers an `initialize` control request on its stream-json
 * input without calling a model. The reply also describes the account; only
 * `models` is read.
 */
import type { ModelInfo } from '../../../shared/assistant/llm/chatProvider';

const REQUEST_ID = 'orpheus-models';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

export type ClaudeModelsReply =
    | { kind: 'models'; models: ModelInfo[] }
    | { kind: 'error'; message: string };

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
    /** The stdin line that asks for the models. */
    public static request(): string {
        return JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } }) + '\n';
    }

    /** Reads one output line; undefined unless it is the reply to our request. */
    public static readReply(line: string): ClaudeModelsReply | undefined {
        let event: unknown;
        try {
            event = JSON.parse(line);
        } catch {
            return undefined;
        }
        if (!isObject(event) || event.type !== 'control_response' || !isObject(event.response)) return undefined;
        const response = event.response;
        if (response.request_id !== REQUEST_ID) return undefined;
        if (response.subtype !== 'success') {
            return { kind: 'error', message: typeof response.error === 'string' ? response.error : 'Claude Code did not list its models.' };
        }
        const entries = isObject(response.response) && Array.isArray(response.response.models) ? response.response.models : [];
        const models = entries.filter(isObject).map(entry => ClaudeModels.toModel(entry)).filter((m): m is ModelInfo => !!m);
        return { kind: 'models', models };
    }
    //#endregion
}
