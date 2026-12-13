export class Dictionary<TKey extends string | number | symbol, TValue> {
    //#region public
    public items: Record<TKey, TValue> = {} as Record<TKey, TValue>;

    get size(): number {
        return Object.keys(this.items).length;
    }

    set(key: TKey, value: TValue): void {
        this.items[key] = value;
    }

    get(key: TKey): TValue | undefined {
        return this.items[key];
    }

    has(key: TKey): boolean {
        return key in this.items;
    }

    remove(key: TKey): boolean {
        if (this.has(key)) {
            delete this.items[key];
            return true;
        }
        return false;
    }

    clear(): void {
        this.items = {} as Record<TKey, TValue>;
    }

    keys(): TKey[] {
        return Object.keys(this.items) as TKey[];
    }

    values(): TValue[] {
        return Object.values(this.items);
    }

    forEach(callback: (key: TKey, value: TValue) => void): void {
        for (const key in this.items) {
            if (this.items.hasOwnProperty(key)) {
            callback(key as TKey, this.items[key]);
            }
        }
    }

    entries(): [TKey, TValue][] {
        return Object.entries(this.items) as [TKey, TValue][];
    }
    //#endregion
}