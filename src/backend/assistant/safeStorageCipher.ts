import { safeStorage } from 'electron';
import type { KeyCipher } from './keyStore';

/**
 * Encryption with the OS's secure storage, through Electron's `safeStorage`.
 * Only usable after the app's `ready` event: before it, `safeStorage`
 * reports itself unavailable.
 */
export class SafeStorageCipher implements KeyCipher {
    //#region public
    public isAvailable(): boolean {
        return safeStorage.isEncryptionAvailable();
    }

    public linuxBackend(): string | undefined {
        return process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : undefined;
    }

    public encrypt(plain: string): Buffer {
        return safeStorage.encryptString(plain);
    }

    public decrypt(encrypted: Buffer): string {
        return safeStorage.decryptString(encrypted);
    }

    public allowPlainText(): void {
        safeStorage.setUsePlainTextEncryption(true);
    }

    /** Whether what it encrypts is really protected: not Linux's plain-text fallback. */
    public isSecure(): boolean {
        return this.isAvailable() && this.linuxBackend() !== 'basic_text';
    }
    //#endregion
}
