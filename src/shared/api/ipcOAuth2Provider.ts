/**
 * Renderer-side {@link OAuth2TokenProvider} that delegates the actual grant to
 * the main process over IPC. Caching lives in {@link CachingOAuth2Provider}.
 */
import { IpcChannel } from '../types/ipc';
import type { OAuth2AuthConfig } from '../authentication/authConfig';
import type { OAuth2Token } from '../authentication/authCommon';
import { CachingOAuth2Provider } from './cachingOAuth2Provider';
import type { ResolvedOAuth2Config } from './oauth2';

async function obtainOverIpc(config: ResolvedOAuth2Config, previous?: OAuth2Token): Promise<OAuth2Token> {
    const result = await window.orpheus.ipc.invoke(
        IpcChannel.OAUTH2_REQUEST_TOKEN,
        config,
        previous,
    ) as { success: boolean; token?: OAuth2Token; error?: string };
    if (!result?.success || !result.token) {
        throw new Error(result?.error ?? 'OAuth 2.0 token request failed.');
    }
    return result.token;
}

export class IpcOAuth2Provider extends CachingOAuth2Provider {
    constructor(onTokenUpdated?: (config: OAuth2AuthConfig, token: OAuth2Token) => void) {
        super(obtainOverIpc, onTokenUpdated);
    }
}
