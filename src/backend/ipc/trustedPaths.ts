/**
 * The files the renderer may overwrite or delete by path. A path is trusted
 * when it is inside the app's data folder, the user picked it in a dialog, or
 * one of the app's own index files lists it. Paths that arrive inside a
 * document (a shared collection, say) are none of these.
 */
import path from 'node:path';

export class TrustedPaths {
    //#region private
    private readonly approved = new Set<string>();

    private key(file: string): string {
        const resolved = path.resolve(file);
        return this.platform === 'win32' ? resolved.toLowerCase() : resolved;
    }
    //#endregion

    //#region constructor
    constructor(private readonly dataDir: () => string, private readonly platform = process.platform) {}
    //#endregion

    //#region public
    approve(file: string | undefined | null): void {
        if (typeof file === 'string' && file) this.approved.add(this.key(file));
    }

    isTrusted(file: unknown): file is string {
        if (typeof file !== 'string' || !file) return false;
        const key = this.key(file);
        if (this.approved.has(key)) return true;
        const relative = path.relative(this.key(this.dataDir()), key);
        return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    }
    //#endregion
}
