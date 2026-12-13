export class IdCommon {
    /**
     * A new random identifier: `crypto.randomUUID` where available (renderer
     * and modern Node), else a random fallback, so shared code never throws
     * in a stripped-down context.
     */
    public static newId(): string {
        const cryptoRef = (globalThis as any).crypto;
        if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
        return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    public static isId(value: unknown): value is string {
        return typeof value === 'string' && value.trim().length > 0;
    }
}
