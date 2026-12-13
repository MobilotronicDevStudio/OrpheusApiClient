/**
 * Per-domain cookie storage shared by the request runner and the cookie manager UI.
 *
 * Deliberately small: enough of RFC 6265 to behave correctly for API testing
 * (domain and path matching, `Secure`, expiry, host-only cookies) without
 * pulling in a dependency or trying to be a browser.
 */

import { getPublicSuffix } from 'tldts';
import type { ParsedCookie } from './apiRequestRunner';

/** Whether a domain is a public suffix, private ones like `github.io` included. */
function isPublicSuffix(domain: string): boolean {
    return getPublicSuffix(domain, { allowPrivateDomains: true }) === domain;
}

export interface StoredCookie {
    name: string;
    value: string;
    /** Domain the cookie applies to, without a leading dot. */
    domain: string;
    /** Path prefix the cookie applies to. Defaults to `/`. */
    path: string;
    /** Absolute expiry as epoch milliseconds. Absent means a session cookie. */
    expiresAt?: number;
    secure: boolean;
    /** Not readable from scripts in a browser; Orpheus stores it for fidelity. */
    httpOnly: boolean;
    sameSite?: string;
    /**
     * True when the cookie had no explicit `Domain` attribute, meaning it is
     * sent only to the exact host that set it rather than to subdomains.
     */
    hostOnly: boolean;
}

function cookieKey(cookie: Pick<StoredCookie, 'name' | 'domain' | 'path'>): string {
    return `${cookie.domain.toLowerCase()}${cookie.path}${cookie.name}`;
}


function parseTarget(url: string): { host: string; path: string; secure: boolean } | null {
    try {
        const parsed = new URL(url);
        return {
            host: parsed.hostname.toLowerCase(),
            path: parsed.pathname || '/',
            secure: parsed.protocol === 'https:',
        };
    } catch {
        return null;
    }
}

/**
 * RFC 6265 domain matching.
 *
 * A host-only cookie matches its exact host. Otherwise the request host must be
 * the cookie domain or a subdomain of it, and the character before the suffix
 * must be a dot, so `notexample.com` does not match `example.com`.
 */
function domainMatches(host: string, cookie: StoredCookie): boolean {
    const domain = cookie.domain.toLowerCase();
    if (host === domain) return true;
    if (cookie.hostOnly) return false;
    return host.endsWith(`.${domain}`);
}

/**
 * RFC 6265 path matching: the cookie path must be a prefix of the request path,
 * ending either exactly, at a `/`, or immediately before one.
 */
function pathMatches(requestPath: string, cookiePath: string): boolean {
    if (cookiePath === '/' || requestPath === cookiePath) return true;
    if (!requestPath.startsWith(cookiePath)) return false;
    return cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/';
}

/**
 * Default path for a cookie with no `Path` attribute: the directory of the
 * request URI, per RFC 6265 §5.1.4.
 */
function defaultPath(requestPath: string): string {
    if (!requestPath.startsWith('/')) return '/';
    const lastSlash = requestPath.lastIndexOf('/');
    return lastSlash <= 0 ? '/' : requestPath.slice(0, lastSlash);
}

/**
 * A mutable cookie store.
 *
 * The jar is intentionally synchronous and in-memory; the renderer owns
 * persistence and rehydrates it via {@link CookieJar.fromJSON}.
 */
export class CookieJar {
    //#region private
    private cookies = new Map<string, StoredCookie>();
    //#endregion

    //#region constructor
    constructor(cookies: StoredCookie[] = []) {
        for (const cookie of cookies) {
            this.cookies.set(cookieKey(cookie), cookie);
        }
    }
    //#endregion

    //#region public
    get size(): number {
        return this.cookies.size;
    }

    /** Every stored cookie, including ones that have expired but not been purged. */
    all(): StoredCookie[] {
        return [...this.cookies.values()];
    }

    /**
     * Adds or replaces a cookie.
     *
     * A cookie with the same name, domain, and path replaces the existing one,
     * which is how a server updates or clears a value.
     */
    upsert(cookie: StoredCookie): void {
        this.cookies.set(cookieKey(cookie), cookie);
    }

    remove(cookie: Pick<StoredCookie, 'name' | 'domain' | 'path'>): boolean {
        return this.cookies.delete(cookieKey(cookie));
    }

    clear(): void {
        this.cookies.clear();
    }

    purgeExpired(now: number = Date.now()): number {
        let removed = 0;
        for (const [key, cookie] of this.cookies) {
            if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
                this.cookies.delete(key);
                removed++;
            }
        }
        return removed;
    }

    /**
     * Cookies that should be sent with a request to the given URL.
     *
     * Expired cookies are skipped and `Secure` cookies are withheld from plain
     * HTTP. Results are sorted longest-path-first, matching what servers expect
     * when two cookies share a name.
     */
    cookiesFor(url: string, now: number = Date.now()): StoredCookie[] {
        const target = parseTarget(url);
        if (!target) return [];

        return this.all()
            .filter(cookie => {
                if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) return false;
                if (cookie.secure && !target.secure) return false;
                if (!domainMatches(target.host, cookie)) return false;
                return pathMatches(target.path, cookie.path);
            })
            .sort((a, b) => b.path.length - a.path.length);
    }

    /**
     * Folds `Set-Cookie` headers from a response into the jar.
     *
     * A cookie whose expiry is already in the past deletes any stored cookie
     * with the same identity, which is how servers sign users out.
     *
     * A `Domain` attribute the setting host does not domain-match is rejected
     * (RFC 6265 §5.3), so a response from one site cannot plant cookies that
     * would be sent to another. So is a public suffix such as `com`, `co.uk`
     * or `github.io`, which would reach every site under it, unless it is the
     * setting host itself, when the cookie becomes host-only as in browsers.
     *
     * A cookie's own `sourceUrl` wins over `url`, for cookies set on a redirect hop.
     */
    storeFromResponse(url: string, parsed: ParsedCookie[]): void {
        for (const cookie of parsed) {
            const target = parseTarget(cookie.sourceUrl ?? url);
            if (!target) continue;

            let explicitDomain = cookie.domain?.trim().replace(/^\./, '').toLowerCase();
            if (explicitDomain && target.host !== explicitDomain && !target.host.endsWith(`.${explicitDomain}`)) {
                continue;
            }
            if (explicitDomain && isPublicSuffix(explicitDomain)) {
                if (explicitDomain !== target.host) continue;
                explicitDomain = undefined;
            }

            const stored: StoredCookie = {
                name: cookie.name,
                value: cookie.value,
                domain: explicitDomain || target.host,
                path: cookie.path?.trim() || defaultPath(target.path),
                expiresAt: resolveExpiry(cookie),
                secure: cookie.secure,
                httpOnly: cookie.httpOnly,
                sameSite: cookie.sameSite,
                hostOnly: !explicitDomain,
            };

            // A server clears a cookie by re-sending it with a past expiry.
            if (stored.expiresAt !== undefined && stored.expiresAt <= Date.now()) {
                this.remove(stored);
                continue;
            }

            this.upsert(stored);
        }
    }

    toJSON(): { Cookies: StoredCookie[] } {
        return { Cookies: this.all() };
    }

    /** Restores a jar from persisted data, discarding anything malformed. */
    static fromObject(obj: any): CookieJar {
        const raw = Array.isArray(obj?.Cookies) ? obj.Cookies : [];
        const cookies: StoredCookie[] = raw
            .filter((c: any) => c && typeof c.name === 'string' && typeof c.domain === 'string')
            .map((c: any) => ({
                name: c.name,
                value: typeof c.value === 'string' ? c.value : '',
                domain: String(c.domain).toLowerCase(),
                path: typeof c.path === 'string' && c.path ? c.path : '/',
                expiresAt: typeof c.expiresAt === 'number' ? c.expiresAt : undefined,
                secure: !!c.secure,
                httpOnly: !!c.httpOnly,
                sameSite: typeof c.sameSite === 'string' ? c.sameSite : undefined,
                hostOnly: c.hostOnly !== false,
            }));

        return new CookieJar(cookies);
    }

    /**
     * Restores a jar from a JSON string, returning an empty jar on parse failure.
     */
    static fromJSON(json: string): CookieJar {
        try {
            return CookieJar.fromObject(JSON.parse(json));
        } catch {
            return new CookieJar();
        }
    }
    //#endregion
}

/**
 * Determines a cookie's absolute expiry in epoch milliseconds.
 *
 * `Max-Age` wins over `Expires` per RFC 6265 §5.2.2; servers send both for
 * compatibility, and honouring only `Expires` would use the older of the two.
 * An unparseable or absent value leaves the cookie a session cookie rather than
 * one that expires at the epoch.
 */
function resolveExpiry(cookie: ParsedCookie, now: number = Date.now()): number | undefined {
    if (cookie.maxAgeSeconds !== undefined) {
        return now + cookie.maxAgeSeconds * 1000;
    }

    if (!cookie.expires) return undefined;
    const parsed = Date.parse(cookie.expires);
    return Number.isNaN(parsed) ? undefined : parsed;
}
