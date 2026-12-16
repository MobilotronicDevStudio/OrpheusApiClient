/**
 * Stores provider API keys encrypted with the operating system's own secure
 * storage (via Electron's `safeStorage`): DPAPI on Windows, the Keychain on
 * macOS, libsecret or KWallet on Linux.
 *
 * Only ciphertext reaches disk. Keys are decrypted on demand, in the main
 * process, and never sent to the renderer; it sees a {@link KeyStatus}.
 *
 * Electron-free: encryption and the file are injected, so the rules are tested
 * directly. The app passes a `SafeStorageCipher` and a `DataFile`.
 */
import {
    KEY_ENVIRONMENT_VARIABLES,
    keyHint,
    type KeyedProvider,
    type KeyStatus,
    type SaveKeyResult,
    type StorageCapability,
} from '../../shared/assistant/apiKeys';
import { ErrorCommon } from '../../shared/common/errorCommon';

export interface DecryptedText {
    text: string;
    /** The system has a newer key, so the text should be encrypted and stored again. */
    outdated: boolean;
}

/** The encryption the store relies on; `safeStorage` in the app. */
export interface KeyCipher {
    isAvailable(): Promise<boolean>;
    /** Linux's selected secret store, or undefined on other platforms. */
    linuxBackend(): string | undefined;
    encrypt(plain: string): Promise<Buffer>;
    /** Rejects when the ciphertext cannot be decrypted. */
    decrypt(encrypted: Buffer): Promise<DecryptedText>;
    /** Linux only: permit the plain-text fallback for this run. */
    allowPlainText(): void;
}

export interface KeyFile {
    read(): string | null;
    write(text: string): void;
}

interface StoredKeys {
    version: 1;
    keys: Partial<Record<KeyedProvider, string>>;
    /** Providers whose key was stored with Linux's plain-text fallback. */
    insecure?: Partial<Record<KeyedProvider, true>>;
}

/** Linux secret stores that genuinely protect a key. */
const SECURE_LINUX_BACKENDS = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']);

const LONGEST_KEY = 1024;

export class KeyStore {
    //#region private
    private load(): StoredKeys {
        try {
            const text = this.file.read();
            const parsed = text ? JSON.parse(text) : null;
            if (parsed && typeof parsed === 'object' && parsed.keys && typeof parsed.keys === 'object') {
                return { version: 1, keys: { ...parsed.keys }, insecure: { ...(parsed.insecure ?? {}) } };
            }
        } catch {
            // A corrupt file is treated as empty; saving rewrites it.
        }
        return { version: 1, keys: {} };
    }

    private async decryptStored(provider: KeyedProvider): Promise<string | undefined> {
        const encrypted = this.load().keys[provider];
        if (encrypted === undefined) return undefined;
        try {
            const { text, outdated } = await this.cipher.decrypt(Buffer.from(encrypted, 'base64'));
            if (outdated) await this.encryptAgain(provider, text, encrypted);
            return text;
        } catch {
            return undefined;
        }
    }

    /** Stores the key under the system's newer one. The old text still decrypts, so a failure only leaves it for next time. */
    private async encryptAgain(provider: KeyedProvider, key: string, previous: string): Promise<void> {
        try {
            const encrypted = await this.cipher.encrypt(key);
            const stored = this.load();
            // The user may have saved or removed the key meanwhile.
            if (stored.keys[provider] !== previous) return;
            stored.keys[provider] = encrypted.toString('base64');
            this.file.write(JSON.stringify(stored, null, 2));
        } catch (error) {
            console.error('Failed to encrypt a stored key again:', error);
        }
    }

    private fromEnvironment(provider: KeyedProvider): { key: string; variable: string } | undefined {
        for (const variable of KEY_ENVIRONMENT_VARIABLES[provider]) {
            const value = this.env[variable]?.trim();
            if (value) return { key: value, variable };
        }
        return undefined;
    }
    //#endregion

    //#region constructor
    constructor(
        private readonly cipher: KeyCipher,
        private readonly file: KeyFile,
        private readonly env: Record<string, string | undefined> = process.env,
    ) {}
    //#endregion

    //#region public
    async capability(): Promise<StorageCapability> {
        const backend = this.cipher.linuxBackend();

        if (backend !== undefined && !SECURE_LINUX_BACKENDS.has(backend)) {
            return {
                secure: false,
                backend,
                reason: backend === 'basic_text'
                    ? 'No secret store (GNOME Keyring or KWallet) is running, so a saved key would be readable by anyone with access to your files.'
                    : 'The system\'s secret store is not ready yet.',
            };
        }
        if (!await this.cipher.isAvailable()) {
            return { secure: false, backend, reason: 'The operating system\'s secure storage is not available.' };
        }
        return { secure: true, backend };
    }

    /**
     * The key to use for a provider: a stored one if it decrypts, otherwise the
     * environment. Main process only.
     */
    async getKey(provider: KeyedProvider): Promise<string | undefined> {
        return await this.decryptStored(provider) ?? this.fromEnvironment(provider)?.key;
    }

    async status(provider: KeyedProvider): Promise<KeyStatus> {
        const stored = this.load();
        const encrypted = stored.keys[provider];

        if (encrypted !== undefined) {
            const key = await this.decryptStored(provider);
            if (key !== undefined) {
                return {
                    provider, source: 'stored', hint: keyHint(key),
                    ...(stored.insecure?.[provider] ? { insecure: true } : {}),
                };
            }
            // Fall through to the environment, but say the stored key is broken.
            const fromEnv = this.fromEnvironment(provider);
            return fromEnv
                ? { provider, source: 'environment', hint: keyHint(fromEnv.key), environmentVariable: fromEnv.variable, needsReentry: true }
                : { provider, source: 'none', needsReentry: true };
        }

        const fromEnv = this.fromEnvironment(provider);
        return fromEnv
            ? { provider, source: 'environment', hint: keyHint(fromEnv.key), environmentVariable: fromEnv.variable }
            : { provider, source: 'none' };
    }

    /**
     * Encrypts and stores a key.
     *
     * Refuses when storage would not be secure, unless the user explicitly
     * accepted that; the Linux plain-text fallback is a hard-coded password,
     * and saving there silently would be worse than not saving.
     */
    async save(provider: KeyedProvider, key: string, options: { allowInsecure?: boolean } = {}): Promise<SaveKeyResult> {
        const trimmed = key.trim();
        if (!trimmed) return { ok: false, error: 'The key is empty.' };
        if (/\s/.test(trimmed)) return { ok: false, error: 'An API key cannot contain spaces or line breaks.' };
        if (trimmed.length > LONGEST_KEY) return { ok: false, error: 'That is too long to be an API key.' };

        const capability = await this.capability();
        if (!capability.secure) {
            if (!options.allowInsecure) {
                return { ok: false, error: capability.reason ?? 'Secure storage is not available.', insecureStorage: true };
            }
            this.cipher.allowPlainText();
        }

        let encrypted: Buffer;
        try {
            encrypted = await this.cipher.encrypt(trimmed);
        } catch (error) {
            return { ok: false, error: `The key could not be encrypted: ${ErrorCommon.messageOf(error)}` };
        }

        const stored = this.load();
        stored.keys[provider] = encrypted.toString('base64');
        if (capability.secure) {
            if (stored.insecure) delete stored.insecure[provider];
        } else {
            stored.insecure = { ...stored.insecure, [provider]: true };
        }
        this.file.write(JSON.stringify(stored, null, 2));

        return { ok: true, status: await this.status(provider) };
    }

    /** Forgets a stored key. An environment key, if any, applies again. */
    async remove(provider: KeyedProvider): Promise<KeyStatus> {
        const stored = this.load();
        delete stored.keys[provider];
        if (stored.insecure) delete stored.insecure[provider];
        this.file.write(JSON.stringify(stored, null, 2));
        return this.status(provider);
    }
    //#endregion
}
