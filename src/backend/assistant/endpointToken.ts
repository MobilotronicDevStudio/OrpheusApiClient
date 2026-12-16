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
    /** Shared by everyone who asks while it is being read, so only one token is ever issued. */
    private token: Promise<string> | null = null;
    private stored = false;

    private async store(value: string): Promise<void> {
        const encrypted = await this.cipher.encrypt(value);
        this.file.write(JSON.stringify({ token: encrypted.toString('base64') }));
    }

    private async issue(): Promise<string> {
        const value = generateToken();
        this.stored = await this.cipher.isSecure();
        if (this.stored) await this.store(value);
        return value;
    }

    private async restore(): Promise<string | null> {
        if (!await this.cipher.isSecure()) return null;
        try {
            const file = this.file.read();
            if (!file) return null;
            const { text, outdated } = await this.cipher.decrypt(Buffer.from(JSON.parse(file).token, 'base64'));
            if (outdated) await this.store(text).catch(error => console.error('Failed to encrypt the access token again:', error));
            this.stored = true;
            return text;
        } catch {
            // Unreadable or undecryptable: the caller issues a new one.
            return null;
        }
    }

    private async restoreOrIssue(): Promise<string> {
        return await this.restore() ?? this.issue();
    }

    /** Keeps the token for the next caller, unless getting it fails. */
    private keep(token: Promise<string>): Promise<string> {
        this.token = token;
        token.catch(() => {
            if (this.token === token) this.token = null;
        });
        return token;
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
    public current(): Promise<string> {
        return this.token ?? this.keep(this.restoreOrIssue());
    }

    /** Replaces the token; clients registered with the old one stop working. */
    public async regenerate(): Promise<void> {
        await this.keep(this.issue());
    }
    //#endregion
}
