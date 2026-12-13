import type { ApiRequest } from '../models/api/apiRequest';

/** Session identities for request objects; never persisted. */
const requestUids = new WeakMap<object, string>();
let nextRequestUid = 1;

/**
 * A stable identity for a request object for as long as the app runs.
 * Requests have no id of their own, and positions shift when requests are
 * moved or deleted.
 */
export function requestUid(request: ApiRequest): string {
    // Reactive proxies and their targets must agree, so key by the raw object
    // when the caller hands us a Vue proxy.
    const raw = (request as unknown as { __v_raw?: object }).__v_raw ?? request;
    let uid = requestUids.get(raw);
    if (!uid) {
        uid = `r${nextRequestUid++}`;
        requestUids.set(raw, uid);
    }
    return uid;
}

export function isRequestUid(id: string): boolean {
    return /^r\d+$/.test(id);
}
