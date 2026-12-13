/**
 * The colour that identifies a collection in the sidebar, the tabs and the
 * breadcrumb. A collection the user hasn't given one gets a stable colour
 * from its id, so it looks the same on every launch without being saved.
 */

/** Colours picked to read on both the dark and the light theme. */
export const COLLECTION_COLORS = [
    '#5b9be0',
    '#e8a24a',
    '#4ec994',
    '#c586c0',
    '#e06c75',
    '#56b6c2',
    '#d7ba7d',
    '#9d8df1',
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Whether a value is a `#rrggbb` colour, as a collection file must store it. */
export function isCollectionColor(value: unknown): value is string {
    return typeof value === 'string' && HEX_COLOR.test(value);
}

/** The collection's own colour, or the palette colour its id falls on. */
export function collectionColor(collection: { Id: string; Color?: string }): string {
    if (isCollectionColor(collection.Color)) return collection.Color;
    let hash = 0;
    for (const char of collection.Id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return COLLECTION_COLORS[hash % COLLECTION_COLORS.length];
}
