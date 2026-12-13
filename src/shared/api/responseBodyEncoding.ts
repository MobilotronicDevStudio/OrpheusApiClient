/**
 * Shared logic for deciding how a response body should be represented once
 * it crosses the main-process → renderer IPC boundary, and for actually
 * decoding it in the main process.
 *
 * A response body can only survive that trip intact as either a JS string
 * (UTF-8 text) or a base64-encoded string. Content types that aren't
 * genuinely text (images, PDFs, archives, arbitrary octet-streams, ...)
 * MUST be base64-encoded; decoding them as UTF-8 text is lossy and
 * corrupts the bytes. This module is the single source of truth for that
 * classification so the main-process executors and the renderer's response
 * viewer never disagree about what a given `data` value actually contains.
 */

/**
 * Content types that are safe to decode/display as UTF-8 text.
 * Anything not matching this (and not JSON, which is parsed separately)
 * is treated as binary and base64-encoded instead.
 */
const TEXT_LIKE_CONTENT_TYPE_PATTERN =
    /^text\/|json|xml|javascript|ecmascript|html|css|csv|x-www-form-urlencoded|graphql|svg\+xml/;

/**
 * Determines whether a response body for the given MIME type is safe to
 * decode and display as UTF-8 text (as opposed to base64-encoded binary).
 *
 * An empty/unknown MIME type is treated as text-like to preserve prior
 * behavior for responses that omit a `Content-Type` header.
 */
export function isTextLikeContentType(mimeType: string): boolean {
    if (!mimeType) return true;
    if (mimeType.startsWith('image/')) return false;
    return TEXT_LIKE_CONTENT_TYPE_PATTERN.test(mimeType);
}

export interface DecodedResponseBody<T> {
    data: T;
    isBase64: boolean;
}

export function decodeResponseBody<T = any>(rawBuffer: Buffer, mimeType: string): DecodedResponseBody<T> {
    try {
        if (mimeType.startsWith('image/')) {
            return { data: rawBuffer.toString('base64') as T, isBase64: true };
        }
        if (mimeType.includes('application/json') || mimeType.includes('+json')) {
            return { data: JSON.parse(rawBuffer.toString('utf-8')), isBase64: false };
        }
        if (isTextLikeContentType(mimeType)) {
            return { data: rawBuffer.toString('utf-8') as T, isBase64: false };
        }
        return { data: rawBuffer.toString('base64') as T, isBase64: true };
    } catch {
        return { data: rawBuffer.toString('utf-8') as T, isBase64: false };
    }
}
