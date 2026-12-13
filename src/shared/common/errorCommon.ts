export class ErrorCommon {
    /** The message of a caught value; a non-Error gives `fallback`, or the value as text. */
    public static messageOf(error: unknown, fallback?: string): string {
        if (error instanceof Error) return error.message;
        return fallback ?? String(error);
    }
}
