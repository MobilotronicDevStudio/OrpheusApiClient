/**
 * Line diff for showing the assistant's script changes.
 *
 * A longest-common-subsequence diff over lines, which is plenty for scripts.
 * Beyond {@link MAX_DIFF_CELLS} the table would get large, so the change is
 * shown as a whole replacement instead.
 */

export interface DiffLine {
    kind: 'same' | 'added' | 'removed';
    text: string;
}

const MAX_DIFF_CELLS = 4_000_000;

function splitLines(text: string): string[] {
    return text ? text.replace(/\r\n/g, '\n').split('\n') : [];
}

export function diffLines(before: string, after: string): DiffLine[] {
    const a = splitLines(before);
    const b = splitLines(after);

    if (a.length * b.length > MAX_DIFF_CELLS) {
        return [
            ...a.map(text => ({ kind: 'removed' as const, text })),
            ...b.map(text => ({ kind: 'added' as const, text })),
        ];
    }

    // lcs[i][j]: length of the common subsequence of a[i..] and b[j..].
    const lcs: Uint32Array[] = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }

    const lines: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            lines.push({ kind: 'same', text: a[i] });
            i++;
            j++;
        } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
            lines.push({ kind: 'removed', text: a[i++] });
        } else {
            lines.push({ kind: 'added', text: b[j++] });
        }
    }
    while (i < a.length) lines.push({ kind: 'removed', text: a[i++] });
    while (j < b.length) lines.push({ kind: 'added', text: b[j++] });
    return lines;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
    return {
        added: lines.filter(line => line.kind === 'added').length,
        removed: lines.filter(line => line.kind === 'removed').length,
    };
}
