/** Escaping and units the HTML and JUnit reports share. */
export class ReportMarkup {
    //#region public
    public static escapeHtml(value: unknown): string {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Escapes text for XML, and drops the control characters XML 1.0 can't hold
     * at all, which a response or script error could contain.
     */
    public static escapeXml(value: unknown): string {
        return String(value ?? '')
            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    /** Seconds with millisecond precision, the unit JUnit uses. */
    public static junitSeconds(ms: number): string {
        return (ms / 1000).toFixed(3);
    }

    public static duration(ms: number): string {
        return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`;
    }
    //#endregion
}
