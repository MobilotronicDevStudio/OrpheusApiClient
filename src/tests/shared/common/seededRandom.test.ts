import { describe, expect, it } from 'vitest';
import { SeededRandom } from '@shared/common/seededRandom';

const draw = (random: SeededRandom, n: number) => Array.from({ length: n }, () => random.next());

describe('SeededRandom', () => {
    it('gives the same sequence for the same seed, and another for another', () => {
        expect(draw(new SeededRandom(42), 20)).toEqual(draw(new SeededRandom(42), 20));
        expect(draw(new SeededRandom(42), 20)).not.toEqual(draw(new SeededRandom(43), 20));
    });

    it('stays in [0, 1) and spreads over it', () => {
        const values = draw(new SeededRandom(1), 10_000);
        expect(values.every(value => value >= 0 && value < 1)).toBe(true);
        const buckets = [0, 0, 0, 0];
        for (const value of values) buckets[Math.floor(value * 4)]++;
        for (const bucket of buckets) expect(bucket).toBeGreaterThan(2_200);
    });

    it('draws whole numbers with both ends included', () => {
        const random = new SeededRandom(5);
        const seen = new Set(Array.from({ length: 500 }, () => random.int(-2, 2)));
        expect([...seen].sort()).toEqual([-1, -2, 0, 1, 2]);
    });

    it('picks by weight, never a weight of 0', () => {
        const random = new SeededRandom(9);
        const items = [{ name: 'a', weight: 3 }, { name: 'b', weight: 1 }, { name: 'never', weight: 0 }];
        const counts: Record<string, number> = { a: 0, b: 0, never: 0 };
        for (let i = 0; i < 4_000; i++) counts[random.weighted(items, item => item.weight)!.name]++;
        expect(counts.never).toBe(0);
        expect(counts.a / counts.b).toBeGreaterThan(2.5);
        expect(counts.a / counts.b).toBeLessThan(3.5);
        expect(random.weighted(items.slice(2), item => item.weight)).toBeUndefined();
    });

    it('forks a separate sequence that leaves the parent repeatable', () => {
        const a = new SeededRandom(7);
        const b = new SeededRandom(7);
        draw(a.fork(), 50);
        b.fork();
        expect(a.next()).toBe(b.next());
    });

    it('refuses to pick from nothing', () => {
        expect(() => new SeededRandom(1).pick([])).toThrow();
    });
});
