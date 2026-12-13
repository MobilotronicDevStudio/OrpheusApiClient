import { describe, expect, it } from 'vitest';
import { SeededRandom } from '@shared/common/seededRandom';
import { InputGenerators } from '@shared/invariants/inputGenerators';

const many = (generate: () => unknown, n = 2_000) => Array.from({ length: n }, generate);

describe('InputGenerators', () => {
    it('keeps ordinary integers in range, and adds edges on and past both ends', () => {
        const random = new SeededRandom(3);
        const generator = { Kind: 'integer', Min: 1, Max: 10 } as const;
        const values = many(() => InputGenerators.generate(generator, random)) as number[];
        expect(values.every(Number.isInteger)).toBe(true);
        expect(values).toContain(0);
        expect(values).toContain(-1);
        expect(values).toContain(11);
        const inRange = values.filter(value => value >= 1 && value <= 10).length;
        expect(inRange / values.length).toBeGreaterThan(0.75);
    });

    it('rounds decimals to their places, with edges one place too fine', () => {
        const generator = { Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 } as const;
        expect(InputGenerators.edges(generator)).toEqual(expect.arrayContaining([0, -0.01, 0.01, 200, 200.01, 0.005, 0.025]));
        const random = new SeededRandom(8);
        const values = many(() => InputGenerators.generate(generator, random)) as number[];
        const ordinary = values.filter(value => !InputGenerators.edges(generator).includes(value));
        expect(ordinary.every(value => Math.round(value * 100) / 100 === value && value >= 0.01 && value <= 200)).toBe(true);
    });

    it('makes strings up to their length, and odd ones as edges', () => {
        const random = new SeededRandom(4);
        const generator = { Kind: 'string', MaxLength: 5 } as const;
        const values = many(() => InputGenerators.generate(generator, random)) as string[];
        expect(values).toContain('');
        expect(values).toContain('xxxxxx');
        const edges = InputGenerators.edges(generator);
        expect(values.filter(value => !edges.includes(value)).every(value => /^[a-zA-Z0-9]{1,5}$/.test(value))).toBe(true);
    });

    it('held in range, keeps only the edges the input allows', () => {
        const amount = { Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 } as const;
        expect(InputGenerators.edges(amount, true)).toEqual([0.01, 200, 0.02, 199.99]);
        expect(InputGenerators.edges({ Kind: 'integer', Min: -5, Max: 5 }, true)).toEqual([0, -1, 1, -5, 5, -4, 4]);
        expect(InputGenerators.edges({ Kind: 'string', MaxLength: 2 }, true)).not.toContain('xxx');

        const random = new SeededRandom(8);
        const values = many(() => InputGenerators.generate(amount, random, true));
        expect(values.filter(value => InputGenerators.outsideRange(amount, value))).toEqual([]);
        expect(values).toContain(200);
    });

    it('tells a value outside its input from an odd one inside it', () => {
        const amount = { Kind: 'decimal', Min: 0.01, Max: 200, Places: 2 } as const;
        expect([0.025, 0, -1, 200.01, 0.01, 200].map(value => InputGenerators.outsideRange(amount, value))).toEqual([true, true, true, true, false, false]);
        expect(InputGenerators.outsideRange({ Kind: 'integer', Min: 0, Max: 9 }, 1.5)).toBe(true);
        expect(InputGenerators.outsideRange({ Kind: 'string', MaxLength: 2 }, 'abc')).toBe(true);
        expect(InputGenerators.outsideRange({ Kind: 'string', MaxLength: 2 }, '')).toBe(false);
        expect(InputGenerators.outsideRange(amount, '0.025')).toBe(false);
    });

    it('picks one of the given values, with no edges', () => {
        const random = new SeededRandom(5);
        const generator = { Kind: 'oneOf' as const, Values: ['a', 1, null] };
        expect(InputGenerators.edges(generator)).toEqual([]);
        expect(new Set(many(() => InputGenerators.generate(generator, random), 200))).toEqual(new Set(['a', 1, null]));
    });

    it('repeats itself for the same seed', () => {
        const generator = { Kind: 'decimal', Min: 0, Max: 1, Places: 3 } as const;
        const run = () => {
            const random = new SeededRandom(11);
            return many(() => InputGenerators.generate(generator, random), 50);
        };
        expect(run()).toEqual(run());
    });
});
