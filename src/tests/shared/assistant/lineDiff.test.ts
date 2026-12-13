import { describe, expect, it } from 'vitest';
import { diffLines, diffStats } from '@shared/assistant/lineDiff';

const render = (before: string, after: string) =>
    diffLines(before, after).map(line => `${line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}${line.text}`);

describe('diffLines', () => {
    it('marks a whole new script as added', () => {
        expect(render('', 'a\nb')).toEqual(['+a', '+b']);
    });

    it('marks a removed script as removed', () => {
        expect(render('a\nb', '')).toEqual(['-a', '-b']);
    });

    it('keeps unchanged lines and shows only what changed', () => {
        expect(render('one\ntwo\nthree', 'one\n2\nthree\nfour')).toEqual([' one', '-two', '+2', ' three', '+four']);
    });

    it('ignores Windows line endings', () => {
        expect(render('a\r\nb', 'a\nb')).toEqual([' a', ' b']);
    });

    it('counts changes', () => {
        expect(diffStats(diffLines('a\nb\nc', 'a\nx\nc\nd'))).toEqual({ added: 2, removed: 1 });
    });

    it('falls back to a full replacement for very large inputs', () => {
        const big = Array.from({ length: 2100 }, (_, i) => `line ${i}`).join('\n');
        const lines = diffLines(big, `${big}\nextra`);
        expect(diffStats(lines)).toEqual({ added: 2101, removed: 2100 });
    });
});
