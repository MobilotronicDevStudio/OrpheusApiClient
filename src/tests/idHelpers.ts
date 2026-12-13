/** Saved data with every generated `Id` replaced, so snapshots stay stable. */
export function maskIds(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(maskIds);
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'Id' ? '<id>' : maskIds(item)]));
    }
    return value;
}
