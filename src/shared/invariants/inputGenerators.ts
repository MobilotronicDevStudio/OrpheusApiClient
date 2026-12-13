import type { SeededRandom } from '../common/seededRandom';
import type { InputGenerator } from '../models/api/invariantSuite';

/** How often a value is an edge case instead of an ordinary one. */
export const EDGE_RATE = 0.25;

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ODD_STRINGS = ['', ' ', 'Ünïcödé €', '😀', "O'Brien", '<b>', 'null', '0'];

type ValueGenerator = Exclude<InputGenerator, { Kind: 'fromPool' }>;

/** Why a generated value is an awkward one, the kind that tends to find bugs. */
export type OddValueKind = 'extraDecimals' | 'belowMin' | 'aboveMax' | 'zero' | 'negative' | 'empty' | 'blank' | 'tooLong' | 'nonAscii';

export interface OddValue {
    kind: OddValueKind;
    /** The bound it crossed, for belowMin, aboveMax, extraDecimals and tooLong. */
    limit?: number;
}

/**
 * Makes up input values. Ordinary values stay in the range the user gave;
 * edge cases sit on and just past its ends, and include the values that
 * break code most often: zero, negatives, one decimal too many, empty and
 * very long strings. Held in range, the edge cases are only those the
 * input allows.
 */
export class InputGenerators {
    //#region private
    private static round(value: number, places: number): number {
        const factor = 10 ** places;
        return Math.round(value * factor) / factor;
    }

    private static decimalPlaces(value: number): number {
        const [mantissa, exponent] = String(value).split('e');
        const places = mantissa.split('.')[1]?.length ?? 0;
        return Math.max(0, places - Number(exponent ?? 0));
    }

    private static unique(values: unknown[]): unknown[] {
        return values.filter((value, index) => values.findIndex(other => Object.is(other, value)) === index);
    }

    private static ordinary(generator: ValueGenerator, random: SeededRandom): unknown {
        switch (generator.Kind) {
            case 'integer':
                return random.int(generator.Min, generator.Max);
            case 'decimal':
                return InputGenerators.round(generator.Min + random.next() * (generator.Max - generator.Min), generator.Places);
            case 'string': {
                const length = random.int(Math.min(1, generator.MaxLength), Math.min(generator.MaxLength, 12));
                let text = '';
                for (let i = 0; i < length; i++) text += LETTERS[random.int(0, LETTERS.length - 1)];
                return text;
            }
            case 'oneOf':
                return random.pick(generator.Values);
            case 'boolean':
                return random.chance(0.5);
        }
    }
    //#endregion

    //#region public
    /** The edge cases for a generator; empty when it has none. */
    public static edges(generator: ValueGenerator, inRangeOnly = false): unknown[] {
        if (inRangeOnly) {
            // Just inside each bound, in place of the edges just past it.
            const step = generator.Kind === 'decimal' ? 10 ** -generator.Places : 1;
            const places = generator.Kind === 'decimal' ? generator.Places : 0;
            const inside = generator.Kind === 'integer' || generator.Kind === 'decimal'
                ? [InputGenerators.round(generator.Min + step, places), InputGenerators.round(generator.Max - step, places)]
                : [];
            return InputGenerators.unique([...InputGenerators.edges(generator), ...inside])
                .filter(value => !InputGenerators.outsideRange(generator, value));
        }
        switch (generator.Kind) {
            case 'integer':
                return InputGenerators.unique([0, -1, 1, generator.Min, generator.Max, generator.Min - 1, generator.Max + 1]);
            case 'decimal': {
                const step = 10 ** -generator.Places;
                return InputGenerators.unique([
                    0,
                    -step,
                    step,
                    generator.Min,
                    generator.Max,
                    InputGenerators.round(generator.Min - step, generator.Places),
                    InputGenerators.round(generator.Max + step, generator.Places),
                    // One decimal more than allowed.
                    InputGenerators.round(step / 2, generator.Places + 1),
                    InputGenerators.round(generator.Min + step * 1.5, generator.Places + 1),
                ]);
            }
            case 'string':
                return [...ODD_STRINGS, 'x'.repeat(generator.MaxLength), 'x'.repeat(generator.MaxLength + 1)];
            case 'oneOf':
            case 'boolean':
                return [];
        }
    }

    /**
     * What makes a value awkward for its input, worked out from the value
     * itself, so it works for saved traces too; null for an ordinary value.
     */
    public static oddness(generator: InputGenerator, value: unknown): OddValue | null {
        switch (generator.Kind) {
            case 'integer':
            case 'decimal': {
                if (typeof value !== 'number') return null;
                const places = generator.Kind === 'decimal' ? generator.Places : 0;
                if (InputGenerators.decimalPlaces(value) > places) return { kind: 'extraDecimals', limit: places };
                if (value === 0) return { kind: 'zero' };
                if (value < generator.Min) return value < 0 && generator.Min >= 0 ? { kind: 'negative' } : { kind: 'belowMin', limit: generator.Min };
                if (value > generator.Max) return { kind: 'aboveMax', limit: generator.Max };
                return value < 0 ? { kind: 'negative' } : null;
            }
            case 'string':
                if (typeof value !== 'string') return null;
                if (value === '') return { kind: 'empty' };
                if (!value.trim()) return { kind: 'blank' };
                if (value.length > generator.MaxLength) return { kind: 'tooLong', limit: generator.MaxLength };
                return /[^\x20-\x7e]/.test(value) ? { kind: 'nonAscii' } : null;
            default:
                return null;
        }
    }

    /** Whether the value breaks a bound the input sets: its range, its decimal places or its length. */
    public static outsideRange(generator: InputGenerator, value: unknown): boolean {
        switch (generator.Kind) {
            case 'integer':
            case 'decimal':
                if (typeof value !== 'number') return false;
                return value < generator.Min || value > generator.Max
                    || InputGenerators.decimalPlaces(value) > (generator.Kind === 'decimal' ? generator.Places : 0);
            case 'string':
                return typeof value === 'string' && value.length > generator.MaxLength;
            default:
                return false;
        }
    }

    public static generate(generator: ValueGenerator, random: SeededRandom, inRangeOnly = false): unknown {
        const edges = InputGenerators.edges(generator, inRangeOnly);
        if (edges.length && random.chance(EDGE_RATE)) return random.pick(edges);
        return InputGenerators.ordinary(generator, random);
    }
    //#endregion
}
