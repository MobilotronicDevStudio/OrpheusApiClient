/**
 * The external endpoint's access token, kept encrypted with the OS's secure
 * storage so a registered client keeps working across restarts. Without
 * secure storage it lives in memory only, and changes each time the app
 * starts.
 */
import { generateToken } from './externalMcpEndpoint';
import type { SafeStorageCipher } from './safeStorageCipher';
import type { DataFile } from '../storage/dataFile';

export class EndpointToken {
    //#region private
    private readonly cipher: SafeStorageCipher;
    private readonly file: DataFile;
    private token: string | null = null;
    private stored = false;

    private save(value: string): void {
        this.token = value;
        this.stored = this.cipher.isSecure();
        if (!this.stored) return;
        this.file.write(JSON.stringify({ token: this.cipher.encrypt(value).toString('base64') }));
    }

    private restore(): string | null {
        if (!this.cipher.isSecure()) return null;
        try {
            const text = this.file.read();
            if (!text) return null;
            return this.cipher.decrypt(Buffer.from(JSON.parse(text).token, 'base64'));
        } catch {
            // Unreadable or undecryptable: the caller issues a new one.
            return null;
        }
    }
    //#endregion

    //#region constructor
    constructor(cipher: SafeStorageCipher, file: DataFile) {
        this.cipher = cipher;
        this.file = file;
    }
    //#endregion

    //#region public
    /** Whether the token survives a restart. */
    public get persisted(): boolean {
        return this.stored;
    }

    /** The token: the stored one, or a new one. */
    public current(): string {
        if (this.token) return this.token;
        const restored = this.restore();
        if (restored) {
            this.token = restored;
            this.stored = true;
            return restored;
        }
        const issued = generateToken();
        this.save(issued);
        return issued;
    }

    /** Replaces the token; clients registered with the old one stop working. */
    public regenerate(): void {
        this.save(generateToken());
    }
    //#endregion
}
