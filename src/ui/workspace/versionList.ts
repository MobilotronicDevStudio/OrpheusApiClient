import { VersionNameCommon } from './versionNameCommon';

interface Named {
    name: string;
}

export interface VersionSet<V extends Named> {
    versions: V[];
    selected: string;
}

export interface VersionListOptions<V extends Named> {
    /**
     * Whether one version must always remain. Such a list shows its first
     * version when the selected name matches none.
     */
    keepOne: boolean;
    newName: () => string;
    create: (name: string, current: V | null) => V;
}

/**
 * The edits a user makes to one kind of named version: choose, add, rename
 * and remove. The same rules serve body versions and script versions.
 */
export class VersionList<V extends Named> {
    //#region private
    private readonly options: VersionListOptions<V>;
    //#endregion

    //#region constructor
    constructor(options: VersionListOptions<V>) {
        this.options = options;
    }
    //#endregion

    //#region public
    public get keepOne(): boolean { return this.options.keepOne; }

    public current(set: VersionSet<V>): V | null {
        const selected = set.versions.find(v => v.name === set.selected);
        return selected ?? (this.options.keepOne ? set.versions[0] ?? null : null);
    }

    public choices(set: VersionSet<V>): { label: string; value: string }[] {
        return set.versions.map(v => ({ label: v.name, value: v.name }));
    }

    public canRemove(set: VersionSet<V>): boolean {
        return set.versions.length > (this.options.keepOne ? 1 : 0);
    }

    public add(set: VersionSet<V>): void {
        const name = VersionNameCommon.uniqueName(set.versions.map(v => v.name), this.options.newName());
        set.versions.push(this.options.create(name, this.current(set)));
        set.selected = name;
    }

    /** Removes the current version and shows the one before it. */
    public remove(set: VersionSet<V>): void {
        const index = set.versions.indexOf(this.current(set) as V);
        if (index < 0 || !this.canRemove(set)) return;
        set.versions.splice(index, 1);
        set.selected = set.versions[Math.max(0, index - 1)]?.name ?? '';
    }

    /**
     * Renames the current version. A name another version already has is not
     * applied, since saving would keep only one of them; an empty one is
     * allowed while typing and replaced on save.
     */
    public rename(set: VersionSet<V>, name: string): void {
        const version = this.current(set);
        if (!version || VersionNameCommon.isTaken(set.versions, version, name)) return;
        version.name = name;
        set.selected = name;
    }

    /** The versions as saved: blank names replaced with unique ones. */
    public saved(set: VersionSet<V>): VersionSet<V> {
        return VersionNameCommon.fillBlankNames(set.versions, set.selected, this.options.newName());
    }
    //#endregion
}
