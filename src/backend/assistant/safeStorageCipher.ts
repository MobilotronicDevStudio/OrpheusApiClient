import { safeStorage } from 'electron';
import type { DecryptedText, KeyCipher } from './keyStore';

/**
 * Encryption with the OS's secure storage, through Electron's `safeStorage`.
 * Only usable after the app's `ready` event: before it, `safeStorage`
 * reports itself unavailable.
 */
export class SafeStorageCipher implements KeyCipher {
    //#region public
    public isAvailable(): Promise<boolean> {
        return safeStorage.isAsyncEncryptionAvailable();
    }

    public linuxBackend(): string | undefined {
        return process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : undefined;
    }

    public encrypt(plain: string): Promise<Buffer> {
        return safeStorage.encryptStringAsync(plain);
    }

    public async decrypt(encrypted: Buffer): Promise<DecryptedText> {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted);
        return { text: result, outdated: shouldReEncrypt };
    }

    public allowPlainText(): void {
        safeStorage.setUsePlainTextEncryption(true);
    }

    /** Whether what it encrypts is really protected: not Linux's plain-text fallback. */
    public async isSecure(): Promise<boolean> {
        return await this.isAvailable() && this.linuxBackend() !== 'basic_text';
    }
    //#endregion
}
