import type { ApiResponse } from '@shared/api/apiRequestRunner';
import type { ScriptTestResult } from '@shared/scripting/scriptContext';

export type BodyLanguage = 'json' | 'xml' | 'text';

export type StatusTone = 'success' | 'warning' | 'error' | 'default';

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
    'application/json': '.json',
    'application/xml': '.xml',
    'text/xml': '.xml',
    'text/html': '.html',
    'text/plain': '.txt',
    'text/csv': '.csv',
    'application/pdf': '.pdf',
    'application/zip': '.zip',
    'application/octet-stream': '.bin',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
};

/** What the response viewer shows of a response: its body as text, its size, its file name. */
export class ResponseViewCommon {
    //#region private
    private static hasBody(response: ApiResponse): boolean {
        return response.data !== undefined && response.data !== null;
    }

    private static extensionFor(mimeType: string): string {
        if (EXTENSION_BY_MIME_TYPE[mimeType]) return EXTENSION_BY_MIME_TYPE[mimeType];
        if (mimeType.startsWith('image/')) return `.${mimeType.split('/')[1]}`;
        return '';
    }
    //#endregion

    //#region public
    public static contentTypeOf(response: ApiResponse | null): string {
        if (!response?.headers) return '';
        return (response.headers['content-type'] ?? '').toLowerCase();
    }

    public static languageOf(contentType: string): BodyLanguage {
        if (contentType.includes('application/json') || contentType.includes('+json')) return 'json';
        if (contentType.includes('/xml') || contentType.includes('+xml')) return 'xml';
        return 'text';
    }

    public static isImage(contentType: string): boolean {
        return contentType.startsWith('image/');
    }

    /**
     * Whether the body is binary that is not an image: base64-encoded by the
     * main process because its content type isn't safe to decode as text.
     * It gets a "download to view" placeholder instead of being shown as text.
     */
    public static isBinary(response: ApiResponse | null, contentType: string): boolean {
        return !!response?.bodyIsBase64 && !ResponseViewCommon.isImage(contentType);
    }

    /** Whether the body is parsed JSON, which a contract test can be inferred from. */
    public static hasJsonBody(response: ApiResponse | null): boolean {
        const data = response?.data;
        return !response?.bodyIsBase64 && data !== null && typeof data === 'object';
    }

    public static rawBody(response: ApiResponse | null): string {
        if (!response || !ResponseViewCommon.hasBody(response)) return '';
        if (typeof response.data === 'string') return response.data;
        return JSON.stringify(response.data);
    }

    public static prettyBody(response: ApiResponse | null, contentType: string): string {
        if (!response || !ResponseViewCommon.hasBody(response)) return '';
        if (ResponseViewCommon.languageOf(contentType) !== 'json') return ResponseViewCommon.rawBody(response);
        try {
            const parsed = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
            return JSON.stringify(parsed, null, 2);
        } catch {
            return ResponseViewCommon.rawBody(response);
        }
    }

    public static imageDataUrl(response: ApiResponse | null, contentType: string): string {
        if (!ResponseViewCommon.isImage(contentType) || !response?.data) return '';
        const mimeType = contentType.split(';')[0].trim();
        const base64Data = typeof response.data === 'string' ? response.data : '';
        return `data:${mimeType};base64,${base64Data}`;
    }

    /** The body's size in bytes: as the main process counted it, else measured from the text. */
    public static bodySize(response: ApiResponse | null): number {
        if (response?.bodySizeBytes !== undefined) return response.bodySizeBytes;
        const text = ResponseViewCommon.rawBody(response);
        return text ? new Blob([text]).size : 0;
    }

    public static formatSize(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    /**
     * The file name to offer when saving the body: the server's
     * Content-Disposition name, else a generic name with an extension guessed
     * from the content type.
     */
    public static suggestedFileName(response: ApiResponse | null, contentType: string): string {
        const headers = response?.headers ?? {};
        const disposition = headers['content-disposition'] ?? headers['Content-Disposition'];
        const match = disposition ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition) : null;
        if (match?.[1]) {
            try {
                return decodeURIComponent(match[1]);
            } catch {
                return match[1];
            }
        }
        return `response${ResponseViewCommon.extensionFor(contentType)}`;
    }

    /** The status tag's colour: 2xx success, 3xx warning, 4xx, 5xx and no response at all error. */
    public static statusTone(status: number): StatusTone {
        if (status >= 200 && status < 300) return 'success';
        if (status >= 300 && status < 400) return 'warning';
        if (status >= 400 || status === 0) return 'error';
        return 'default';
    }

    /** Every test both scripts reported, pre-request ones first. */
    public static testsOf(response: ApiResponse | null): ScriptTestResult[] {
        return [
            ...(response?.preRequestScriptResult?.tests ?? []),
            ...(response?.testScriptResult?.tests ?? []),
        ];
    }
    //#endregion
}
