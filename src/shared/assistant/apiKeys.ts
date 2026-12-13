/**
 * API keys for the cloud providers: which providers take one, where a key can
 * come from, and the status the renderer is allowed to see. The key itself
 * never leaves the main process.
 */

/** Providers that need an API key. Ollama runs locally and needs none. */
export type KeyedProvider = 'anthropic' | 'openai' | 'gemini';

export const KEYED_PROVIDERS: readonly KeyedProvider[] = ['anthropic', 'openai', 'gemini'];

/**
 * Environment variables consulted, in order, when no key is stored: the
 * names each provider's own SDK and documentation use.
 */
export const KEY_ENVIRONMENT_VARIABLES: Record<KeyedProvider, readonly string[]> = {
    anthropic: ['ANTHROPIC_API_KEY'],
    openai: ['OPENAI_API_KEY'],
    gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
};

/** What the renderer may know about a key: never the key. */
export interface KeyStatus {
    provider: KeyedProvider;
    source: 'stored' | 'environment' | 'none';
    /** Last four characters, so the user can tell which key is in use. */
    hint?: string;
    environmentVariable?: string;
    /** A stored key the OS can no longer decrypt (e.g. after an unsigned update on macOS). */
    needsReentry?: true;
    /** Stored with Linux's plain-text fallback, at the user's explicit request. */
    insecure?: true;
}

export interface StorageCapability {
    secure: boolean;
    /** Linux only: the secret store in use (`gnome_libsecret`, `kwallet5`, `basic_text`…). */
    backend?: string;
    /** Why storage is not secure, in words fit for the user. */
    reason?: string;
}

export interface KeysOverview {
    capability: StorageCapability;
    keys: KeyStatus[];
}

export type SaveKeyResult =
    | { ok: true; status: KeyStatus }
    | { ok: false; error: string; insecureStorage?: true };

/** The last four characters of a key, or nothing for a key too short to hint at safely. */
export function keyHint(key: string): string | undefined {
    return key.length >= 12 ? key.slice(-4) : undefined;
}
