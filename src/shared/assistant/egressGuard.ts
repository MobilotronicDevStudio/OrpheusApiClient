/**
 * The egress guard: keeps traffic the assistant could have shaped going only
 * to places the user has used or approved.
 *
 * Once a model can write scripts, it can choose where a request goes. A
 * pre-request script can rewrite the URL or add a header holding a secret,
 * and a test script can repoint a variable such as `baseUrl` that the user's
 * own requests use afterwards. The model never sees the secret, but Orpheus
 * would fill it in and send it. A hostile API response is enough to ask for
 * that.
 *
 * So while the assistant has influence over a send, the request is checked
 * as it will go out, after scripts, auth and cookies: an origin the user
 * hasn't used or approved needs their explicit approval, with any secret it
 * would carry named. This applies whatever the approval mode.
 *
 * "Known" origins are learned from sends the assistant had no influence on,
 * and from origins the user approved. Pure, so it can be tested directly.
 */
import type { OutgoingRequest } from '../api/apiRequestRunner';
import type { Sanitizer } from './sanitizer';

/** The origin a URL points at, or null when it is not an absolute http(s) URL. */
export function originOf(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed.origin.toLowerCase();
    } catch {
        return null;
    }
}

export interface EgressInspection {
    /** The destination's origin, or the raw URL when it has none. */
    origin: string;
    known: boolean;
    /** Names of the known secrets the request would carry, anywhere in it. */
    secrets: string[];
}

export function inspectEgress(
    request: OutgoingRequest,
    knownOrigins: ReadonlySet<string>,
    sanitizer: Sanitizer,
): EgressInspection {
    const origin = originOf(request.url);
    const carried = [
        request.url,
        ...Object.entries(request.headers ?? {}).flatMap(([name, value]) => [name, String(value ?? '')]),
        request.body ?? '',
    ];
    const secrets = [...new Set(carried.flatMap(text => sanitizer.findSecrets(text)))].sort();
    return { origin: origin ?? request.url, known: origin !== null && knownOrigins.has(origin), secrets };
}

export function blockedMessage(inspection: EgressInspection): string {
    const carrying = inspection.secrets.length ? ` carrying ${inspection.secrets.join(', ')}` : '';
    return `Orpheus blocked a request to ${inspection.origin}${carrying}: the assistant has influenced this send ` +
        'and you have not used or approved that host. Review the assistant\'s script changes, or approve the host when asked.';
}
