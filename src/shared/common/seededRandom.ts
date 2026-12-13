/**
 * A repeatable source of random numbers: the same seed always gives the same
 * sequence, so an exploration can be run again exactly. Uses sfc32, seeded
 * through splitmix32.
 */
export class SeededRandom {
    //#region private
    private a = 0;
    private b = 0;
    private c = 0;
    private d = 0;

    private initialize(seed: number): void {
        let state = seed >>> 0;
        const next = () => {
            state = (state + 0x9e3779b9) >>> 0;
            let z = state;
            z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
            z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
            return (z ^ (z >>> 16)) >>> 0;
        };
        this.a = next();
        this.b = next();
        this.c = next();
        this.d = next();
        for (let i = 0; i < 12; i++) this.next();
    }
    //#endregion

    //#region constructor
    constructor(seed: number) {
        this.seed = seed >>> 0;
        this.initialize(this.seed);
    }
    //#endregion

    //#region public
    public readonly seed: number;

    /** A seed for when none was given. */
    public static newSeed(): number {
        return Math.floor(Math.random() * 0x1_0000_0000) >>> 0;
    }

    /** A number in [0, 1). */
    public next(): number {
        const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;
        this.d = (this.d + 1) >>> 0;
        this.a = this.b ^ (this.b >>> 9);
        this.b = (this.c + (this.c << 3)) >>> 0;
        this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
        this.c = (this.c + t) >>> 0;
        return t / 0x1_0000_0000;
    }

    /** A whole number from min to max, both included. */
    public int(min: number, max: number): number {
        return min + Math.floor(this.next() * (max - min + 1));
    }

    public chance(probability: number): boolean {
        return this.next() < probability;
    }

    /** @throws {Error} when the list is empty. */
    public pick<T>(items: readonly T[]): T {
        if (!items.length) throw new Error('Nothing to pick from.');
        return items[this.int(0, items.length - 1)];
    }

    /** Picks by weight; items weighing 0 or less are never picked. Undefined when none weighs more. */
    public weighted<T>(items: readonly T[], weightOf: (item: T) => number): T | undefined {
        const total = items.reduce((sum, item) => sum + Math.max(0, weightOf(item)), 0);
        if (total <= 0) return undefined;
        let point = this.next() * total;
        for (const item of items) {
            point -= Math.max(0, weightOf(item));
            if (point < 0) return item;
        }
        return items[items.length - 1];
    }

    /** A separate sequence derived from this one, so drawing from it leaves this one's order alone. */
    public fork(): SeededRandom {
        return new SeededRandom(this.int(0, 0xffff_ffff));
    }
    //#endregion
}
