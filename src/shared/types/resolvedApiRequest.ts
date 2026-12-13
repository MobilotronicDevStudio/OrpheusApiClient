/**
 * Plain request object sent over IPC to the main process.
 * All variables, auth, and query params are already resolved.
 */

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export const DEFAULT_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

export function responseTooLargeMessage(limitBytes: number): string {
    return `Response exceeded the ${+(limitBytes / (1024 * 1024)).toFixed(2)} MB size limit`;
}

export const DEFAULT_MAX_REDIRECTS = 5;

export interface ResolvedApiRequest {
    /** Fully resolved request URL, including query string. */
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    /**
     * Correlation id used to cancel an in-flight request. The renderer
     * generates it before sending and passes the same value to the cancel
     * channel; the main process keeps a registry keyed on it.
     */
    requestId?: string;
    /**
     * Abandon the request after this many milliseconds. Falls back to
     * {@link DEFAULT_REQUEST_TIMEOUT_MS} when omitted or non-positive.
     */
    timeoutMs?: number;
    /**
     * Largest response body accepted, downloaded and decompressed. Falls back
     * to {@link DEFAULT_MAX_RESPONSE_BYTES} when omitted or non-positive.
     */
    maxResponseBytes?: number;
    /**
     * Whether TLS certificates must validate. Maps to Node's
     * `rejectUnauthorized`; defaults to `true` when omitted.
     */
    verifySSL?: boolean;
    /**
     * How many redirects to follow. Defaults to
     * {@link DEFAULT_MAX_REDIRECTS}; `0` disables following entirely.
     */
    maxRedirects?: number;
    /**
     * Headers that carry credentials besides the ones with sensitive names,
     * such as a configured API key header. Dropped on a redirect to another origin.
     */
    credentialHeaders?: string[];
    /**
     * Return a redirect to another origin instead of following it. Set when
     * the assistant influenced the request, so it can only reach origins that
     * were checked before sending.
     */
    sameOriginRedirectsOnly?: boolean;
    /** NTLM credentials: when set, the main process uses Electron net for the handshake */
    ntlm?: {
        username: string;
        password: string;
        domain: string;
    };
}
