import type { ParsedCookie } from '../../shared/api/apiRequestRunner';
import {
    DEFAULT_MAX_RESPONSE_BYTES,
    DEFAULT_REQUEST_TIMEOUT_MS,
    type ResolvedApiRequest,
} from '../../shared/types/resolvedApiRequest';

export type RawHeaders = Record<string, string | string[] | undefined>;

export class HttpCommon {
    //#region private
    private static applyCookieAttribute(cookie: ParsedCookie, attr: string): void {
        const lower = attr.toLowerCase();
        if (lower === 'httponly') {
            cookie.httpOnly = true;
            return;
        }
        if (lower === 'secure') {
            cookie.secure = true;
            return;
        }

        const eqPos = attr.indexOf('=');
        if (eqPos < 0) return;
        const name = attr.slice(0, eqPos).trim().toLowerCase();
        const value = attr.slice(eqPos + 1).trim();
        switch (name) {
            case 'domain':   cookie.domain   = value; break;
            case 'path':     cookie.path     = value; break;
            case 'expires':  cookie.expires  = value; break;
            case 'samesite': cookie.sameSite = value; break;
            case 'max-age': {
                // RFC 6265: Max-Age wins over Expires where both appear.
                const seconds = Number(value);
                if (Number.isFinite(seconds)) cookie.maxAgeSeconds = seconds;
                break;
            }
        }
    }
    //#endregion

    //#region public
    public static parseSetCookie(raw: string): ParsedCookie {
        const [nameValue, ...attrs] = raw.split(';').map(part => part.trim());
        const eqIdx = nameValue.indexOf('=');
        const name = eqIdx >= 0 ? nameValue.slice(0, eqIdx).trim() : nameValue.trim();
        const value = eqIdx >= 0 ? nameValue.slice(eqIdx + 1).trim() : '';

        const cookie: ParsedCookie = { name, value, httpOnly: false, secure: false };
        for (const attr of attrs) HttpCommon.applyCookieAttribute(cookie, attr);
        return cookie;
    }

    public static cookiesOf(headers: RawHeaders): ParsedCookie[] {
        const raw = headers['set-cookie'];
        const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
        return values.map(value => HttpCommon.parseSetCookie(value));
    }

    /**
     * Response headers as one string each, multiple values joined with a
     * comma. `Set-Cookie` is left out: it is parsed into cookies instead.
     */
    public static flattenHeaders(headers: RawHeaders): Record<string, string> {
        const flat: Record<string, string> = {};
        for (const [key, value] of Object.entries(headers)) {
            if (key === 'set-cookie') continue;
            if (Array.isArray(value)) flat[key] = value.join(', ');
            else if (value) flat[key] = value;
        }
        return flat;
    }

    public static mimeTypeOf(contentType: string | string[] | undefined): string {
        const value = Array.isArray(contentType) ? contentType[0] : contentType;
        return (value || '').split(';')[0].trim().toLowerCase();
    }

    public static timeoutOf(request: ResolvedApiRequest): number {
        return request.timeoutMs && request.timeoutMs > 0 ? request.timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
    }

    public static maxResponseBytesOf(request: ResolvedApiRequest): number {
        return request.maxResponseBytes && request.maxResponseBytes > 0 ? request.maxResponseBytes : DEFAULT_MAX_RESPONSE_BYTES;
    }

    /** Whether a header is present, in any casing. */
    public static hasHeader(headers: Record<string, string>, name: string): boolean {
        return Object.keys(headers).some(h => h.toLowerCase() === name);
    }
    //#endregion
}
