import type { ExplorationStepReport } from '@shared/types/explorationTypes';

const SHOWN_VALUE_LENGTH = 60;

/** How the suite tab words an exploration's numbers and values. */
export class ExplorationView {
    //#region public
    /** Short and rounded, the way an estimate reads: 850 ms, 12 s, 3 min. */
    public static formatDuration(ms: number): string {
        if (ms < 1000) return `${Math.round(ms)} ms`;
        if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
        if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
        return `${(ms / 3_600_000).toFixed(1)} h`;
    }

    /** A generated value as one short line: text in quotes, anything else as JSON. */
    public static valueText(value: unknown): string {
        const text = value === undefined ? 'undefined' : JSON.stringify(value) ?? String(value);
        return text.length > SHOWN_VALUE_LENGTH ? `${text.slice(0, SHOWN_VALUE_LENGTH)}…` : text;
    }

    /** A response body as the trace shows it when opened. */
    public static dataText(data: unknown): string {
        if (data === undefined) return '';
        return typeof data === 'string' ? data.trim() : JSON.stringify(data, null, 2);
    }

    /** The title of a response that is an HTML page, such as a server's error page; null for anything else. */
    public static htmlTitle(data: unknown): string | null {
        if (typeof data !== 'string' || !/<html[\s>]/i.test(data)) return null;
        const title = /<title[^>]*>([^<]*)<\/title>/i.exec(data)?.[1].replace(/\s+/g, ' ').trim();
        return title || null;
    }

    public static statusType(step: Pick<ExplorationStepReport, 'status' | 'error'>): 'success' | 'warning' | 'error' {
        if (step.error || step.status === 0 || step.status >= 500) return 'error';
        return step.status >= 400 ? 'warning' : 'success';
    }
    //#endregion
}
