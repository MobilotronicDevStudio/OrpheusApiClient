/**
 * The OAuth 2.0 browser sign-in, in a window of the app.
 *
 * The interactive grants need a real browser window, which only the app can
 * open. Getting the token itself happens in {@link OAuth2Tokens}, which the
 * command line uses too; the app gives it a {@link WindowSignIn}.
 */

import { BrowserWindow } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { OAuth2Common, type ResolvedOAuth2Config } from '../../shared/api/oauth2';
import { OAuth2GrantType } from '../../shared/authentication/authCommon';
import { ErrorCommon } from '../../shared/common/errorCommon';
import type { OAuth2SignIn, OAuth2SignInResult, OAuth2Tokens } from './oauth2Tokens';

const INTERACTIVE_TIMEOUT_MS = 5 * 60 * 1000;

interface SignInWindowOptions {
    config: ResolvedOAuth2Config;
    parent?: BrowserWindow;
}

/**
 * One interactive sign-in in a dedicated browser window. It ends as soon as
 * the window navigates to the configured redirect URI, whether or not that
 * URL would load: the redirect target is typically a localhost address with
 * nothing listening on it.
 */
class SignInWindow {
    //#region private
    private readonly config: ResolvedOAuth2Config;
    private readonly parent: BrowserWindow | undefined;
    private readonly state = SignInWindow.base64Url(randomBytes(16));
    private readonly pkce: { verifier: string; challenge: string } | undefined;
    private window!: BrowserWindow;
    private timer!: NodeJS.Timeout;
    private settled = false;
    private resolve!: (result: OAuth2SignInResult) => void;
    private reject!: (error: Error) => void;

    /** Base64url without padding, the encoding PKCE and OAuth state both want. */
    private static base64Url(buffer: Buffer): string {
        return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    private static pkcePair(): { verifier: string; challenge: string } {
        const verifier = SignInWindow.base64Url(randomBytes(32));
        const challenge = SignInWindow.base64Url(createHash('sha256').update(verifier).digest());
        return { verifier, challenge };
    }

    private initialize(): void {
        if (!this.config.authorizationUrl) throw new Error('No authorization URL is configured for this OAuth 2.0 request.');
        if (!this.config.redirectUri) throw new Error('No redirect URI is configured for this OAuth 2.0 request.');
    }

    private open(): BrowserWindow {
        return new BrowserWindow({
            width: 800,
            height: 700,
            parent: this.parent,
            modal: !!this.parent,
            show: true,
            autoHideMenuBar: true,
            title: 'Sign in',
            webPreferences: {
                // The provider's page is untrusted third-party content, so it
                // gets no preload, no node integration, and its own session
                // partition rather than the app's.
                nodeIntegration: false,
                contextIsolation: true,
                partition: 'persist:orpheus-oauth',
            },
        });
    }

    private watchNavigation(): void {
        const contents = this.window.webContents;
        contents.on('will-redirect', (_event, url) => this.onNavigation(url));
        contents.on('will-navigate', (_event, url) => this.onNavigation(url));
        // Some providers land on the redirect only after the page commits.
        contents.on('did-navigate', (_event, url) => this.onNavigation(url));
        this.window.on('closed', () => this.onClosed());
    }

    /**
     * Inspects every navigation for the redirect URI. Matching on the prefix
     * rather than equality is deliberate: the provider appends the code,
     * state, and sometimes its own extras.
     */
    private onNavigation(url: string): void {
        if (!url.startsWith(this.config.redirectUri)) return;

        const result = OAuth2Common.parseRedirect(url, this.state);
        if (result.error) {
            this.finish(() => this.reject(new Error(result.error)));
            return;
        }
        this.finish(() => this.resolve({ code: result.code, token: result.token, codeVerifier: this.pkce?.verifier }));
    }

    private onClosed(): void {
        if (this.settled) return;
        this.settled = true;
        clearTimeout(this.timer);
        this.reject(new Error('The OAuth sign-in window was closed before completing.'));
    }

    private finish(action: () => void): void {
        if (this.settled) return;
        this.settled = true;
        clearTimeout(this.timer);
        action();
        if (!this.window.isDestroyed()) this.window.destroy();
    }
    //#endregion

    //#region constructor
    constructor(options: SignInWindowOptions) {
        this.config = options.config;
        this.parent = options.parent;
        const usePkce = options.config.usePkce && options.config.grantType === OAuth2GrantType.AUTHORIZATION_CODE;
        this.pkce = usePkce ? SignInWindow.pkcePair() : undefined;
        this.initialize();
    }
    //#endregion

    //#region public
    public run(): Promise<OAuth2SignInResult> {
        const authorizeUrl = OAuth2Common.authorizationUrl(this.config, this.state, this.pkce?.challenge);
        return new Promise((resolve, reject) => {
            this.resolve = resolve;
            this.reject = reject;
            this.window = this.open();
            this.timer = setTimeout(() => {
                this.finish(() => reject(new Error('The OAuth sign-in window timed out.')));
            }, INTERACTIVE_TIMEOUT_MS);
            this.watchNavigation();
            this.window.loadURL(authorizeUrl).catch(error => {
                this.finish(() => reject(error instanceof Error ? error : new Error(ErrorCommon.messageOf(error))));
            });
        });
    }
    //#endregion
}

/** Signs in through a window of the app, over `parent` when given. */
export class WindowSignIn implements OAuth2SignIn {
    //#region private
    private readonly parent: BrowserWindow | undefined;
    //#endregion

    //#region constructor
    constructor(parent?: BrowserWindow) {
        this.parent = parent;
    }
    //#endregion

    //#region public
    public async signIn(config: ResolvedOAuth2Config): Promise<OAuth2SignInResult> {
        return new SignInWindow({ config, parent: this.parent }).run();
    }
    //#endregion
}
