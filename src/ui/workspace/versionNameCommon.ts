interface Named {
    name: string;
}

/**
 * The naming rules for a request's versions. A request saves its versions
 * keyed by name, so two versions must never share one: the later would
 * overwrite the earlier.
 */
export class VersionNameCommon {
    public static isTaken(versions: readonly Named[], version: Named, name: string): boolean {
        return versions.some(v => v !== version && v.name === name);
    }

    /** A name no version has yet: the base, else the base with a number. */
    public static uniqueName(names: Iterable<string>, base: string): string {
        const taken = new Set(names);
        let name = base;
        for (let counter = 2; taken.has(name); counter++) name = `${base} ${counter}`;
        return name;
    }

    /**
     * The versions as saved: names trimmed, and blank ones replaced with
     * unique names. A blank name is allowed while the user types.
     */
    public static fillBlankNames<V extends Named>(versions: readonly V[], selected: string, base: string): { versions: V[]; selected: string } {
        const taken = new Set(versions.map(v => v.name.trim()).filter(Boolean));
        let savedSelected = selected;
        const named = versions.map(v => {
            let name = v.name.trim();
            if (!name) {
                name = VersionNameCommon.uniqueName(taken, base);
                taken.add(name);
            }
            if (v.name === selected) savedSelected = name;
            return { ...v, name };
        });
        return { versions: named, selected: savedSelected };
    }
}
