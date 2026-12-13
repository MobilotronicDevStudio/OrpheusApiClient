import type { ApiCollection } from '../models/api/apiCollection';
import type { ApiRequest } from '../models/api/apiRequest';
import { CollectionTreeCommon } from '../models/api/collectionTreeCommon';
import type { ExplorationPreset, InvariantSuite, SuiteRule, SuiteStepRef } from '../models/api/invariantSuite';
import { SeededRandom } from '../common/seededRandom';

export interface PresetSettings {
    budget: number;
    /** True when the preset always uses the same seed, so every run sends the same requests. */
    fixedSeed: boolean;
}

/** The built-in rule that breaks on a 5xx response, or a request that gets none. */
export const NO_SERVER_ERRORS_RULE = 'No server errors';

export const EXPLORATION_PRESETS: Record<Exclude<ExplorationPreset, 'custom'>, PresetSettings> = {
    quick: { budget: 500, fixedSeed: false },
    ci: { budget: 2_000, fixedSeed: true },
    deep: { budget: 20_000, fixedSeed: false },
};

/** The seed of the ci preset when the suite doesn't set one. */
export const DEFAULT_CI_SEED = 1;

export interface EffectiveSettings {
    budget: number;
    seed: number;
    stepsPerSequence: number;
    inRangeOnly: boolean;
}

export interface SettingOverrides {
    seed?: number;
    budget?: number;
    stepsPerSequence?: number;
    inRangeOnly?: boolean;
}

const RULE_CALL = /orpheus\.invariant\(\s*(['"`])(.+?)\1/g;

const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

export class InvariantCommon {
    //#region public
    /** The budget, seed, sequence length and range a run uses: the overrides, else the preset, else the suite's own. */
    public static settingsFor(suite: InvariantSuite, overrides: SettingOverrides = {}): EffectiveSettings {
        const { Preset, Budget, Seed, StepsPerSequence, InRangeOnly } = suite.Settings;
        const preset = Preset === 'custom' ? undefined : EXPLORATION_PRESETS[Preset];
        const seed = overrides.seed
            ?? Seed
            ?? (preset?.fixedSeed ? DEFAULT_CI_SEED : SeededRandom.newSeed());
        return {
            budget: overrides.budget ?? preset?.budget ?? Budget,
            seed: seed >>> 0,
            stepsPerSequence: overrides.stepsPerSequence ?? StepsPerSequence,
            inRangeOnly: overrides.inRangeOnly ?? InRangeOnly === true,
        };
    }

    /** What stops the suite from running, in words; empty when it can run. */
    public static problems(collection: ApiCollection, suite: InvariantSuite): string[] {
        const problems: string[] = [];
        const missing = (refs: SuiteStepRef[], what: string) => {
            for (const ref of refs) {
                if (!CollectionTreeCommon.findRequestById(collection, ref.RequestId)) {
                    problems.push(`The ${what} "${ref.Name || ref.RequestId}" is no longer in the collection.`);
                }
            }
        };
        if (!suite.Actions.some(action => action.Weight > 0)) problems.push('The suite has no actions to pick from.');
        missing(suite.Actions, 'action');
        missing(suite.Setup, 'setup request');
        const names = new Set<string>();
        for (const rule of suite.Rules) {
            const name = rule.Name.trim();
            if (!name) problems.push('A rule has no name.');
            else if (names.has(name.toLowerCase())) problems.push(`Two rules are called "${name}".`);
            else if (!rule.Code.trim()) problems.push(`The rule "${name}" has no code to check it.`);
            names.add(name.toLowerCase());
            for (const ref of rule.Reads) {
                if (!CollectionTreeCommon.findRequestById(collection, ref.RequestId)) {
                    problems.push(`The rule "${name}" reads "${ref.Name || ref.RequestId}", which is no longer in the collection.`);
                }
            }
        }

        const pools = new Set(suite.Pools.map(pool => pool.Name));
        for (const input of suite.Inputs) {
            if (input.Generator.Kind === 'fromPool' && !pools.has(input.Generator.Pool)) {
                problems.push(`The input "${input.Name}" takes values from a pool "${input.Generator.Pool}" the suite doesn't have.`);
            }
        }
        for (const pool of suite.Pools) {
            if (!pool.Variables.length) problems.push(`The pool "${pool.Name}" collects no variables.`);
        }
        return problems;
    }

    /** The names of the rules a rules script declares, as far as they are written literally. */
    public static ruleNames(rules: string): string[] {
        return [...new Set([...rules.matchAll(RULE_CALL)].map(match => match[2]))];
    }

    /** Whether the code declares its own rules, as a suite saved before rules stood alone does. */
    public static declaresRules(code: string): boolean {
        return new RegExp(RULE_CALL.source).test(code);
    }

    /** The names a broken rule of the suite can be reported by. */
    public static namesOf(suite: InvariantSuite): string[] {
        return [...new Set(suite.Rules.flatMap(rule => InvariantCommon.declaresRules(rule.Code) ? InvariantCommon.ruleNames(rule.Code) : [rule.Name]))];
    }

    /**
     * The script a rule runs: its code as the body of one invariant, kept on the
     * lines it was written on. A failed expect or a thrown error breaks the rule;
     * a TypeError, ReferenceError or RangeError is a mistake in the code, so it
     * fails the script instead.
     */
    public static scriptOf(rule: SuiteRule): string {
        if (InvariantCommon.declaresRules(rule.Code)) return rule.Code;
        return `let __codeError; orpheus.invariant(${JSON.stringify(rule.Name.trim())}, () => { try {${rule.Code}\n} catch (error) { ` +
            'if (error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError) { __codeError = error; return } ' +
            'throw error } }); if (__codeError) throw __codeError;';
    }

    /** Every request the suite can send, for approving where they go before it starts. */
    public static requestsOf(collection: ApiCollection, suite: InvariantSuite): ApiRequest[] {
        const ids = new Set([...suite.Setup, ...suite.Actions, ...suite.Probes].map(ref => ref.RequestId));
        return [...ids]
            .map(id => CollectionTreeCommon.findRequestById(collection, id)?.request)
            .filter((request): request is ApiRequest => !!request);
    }

    /** The suites a user's key names: by id, else exact name, else name ignoring case. */
    public static matching(collection: ApiCollection, key: string): InvariantSuite[] {
        const suites = collection.InvariantSuites;
        const byId = suites.filter(suite => suite.Id === key);
        if (byId.length) return byId;
        const exact = suites.filter(suite => suite.Name === key);
        if (exact.length) return exact;
        return suites.filter(suite => sameName(suite.Name, key));
    }

    public static isNameTaken(collection: ApiCollection, name: string, exceptId?: string): boolean {
        return collection.InvariantSuites.some(suite => suite.Id !== exceptId && sameName(suite.Name, name));
    }

    /** `base`, or `base 2`, `base 3`… whichever is first free. */
    public static uniqueName(collection: ApiCollection, base: string): string {
        if (!InvariantCommon.isNameTaken(collection, base)) return base;
        let n = 2;
        while (InvariantCommon.isNameTaken(collection, `${base} ${n}`)) n++;
        return `${base} ${n}`;
    }
    //#endregion
}
