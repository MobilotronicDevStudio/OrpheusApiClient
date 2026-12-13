import type { ApiCollection } from '../models/api/apiCollection';
import { CollectionTreeCommon } from '../models/api/collectionTreeCommon';
import type { ExecutionPlan } from '../models/api/executionPlan';
import type { InputGenerator, InvariantSuite, SuitePool } from '../models/api/invariantSuite';

/** Names an environment by id; the id itself when it is not known. */
export type EnvironmentNamer = (id: string) => string;

const on = (value: boolean) => (value ? 'on' : 'off');

/**
 * Suites and plans as lines of text, one setting per line, so a change the
 * assistant proposes reads as a diff. A suite's rules are left out: they get a
 * section of their own, from rules().
 */
export class DefinitionText {
    //#region private
    private static requestName(collection: ApiCollection, id: string, fallback?: string): string {
        return CollectionTreeCommon.findRequestById(collection, id)?.request.Name ?? `${fallback ?? id} (missing)`;
    }

    private static generatorText(generator: InputGenerator, pools: SuitePool[]): string {
        switch (generator.Kind) {
            case 'integer': return `whole number ${generator.Min} to ${generator.Max}`;
            case 'decimal': return `decimal ${generator.Min} to ${generator.Max}, ${generator.Places} places`;
            case 'string': return `text up to ${generator.MaxLength} characters`;
            case 'oneOf': return `one of ${generator.Values.map(value => JSON.stringify(value)).join(', ')}`;
            case 'boolean': return 'true or false';
            case 'fromPool': {
                const variables = pools.find(pool => pool.Name === generator.Pool)?.Variables ?? [];
                return `a value set earlier for ${variables.length ? variables.join(' or ') : generator.Pool}`;
            }
        }
    }
    //#endregion

    //#region public
    public static suite(suite: InvariantSuite, collection: ApiCollection, environmentName: EnvironmentNamer): string {
        const { Settings: settings } = suite;
        const lines = [`Name: ${suite.Name}`];
        if (suite.Description) lines.push(`Description: ${suite.Description}`);
        for (const action of suite.Actions) {
            lines.push(`Request: ${DefinitionText.requestName(collection, action.RequestId, action.Name)} (weight ${action.Weight})`);
        }
        for (const input of suite.Inputs) lines.push(`Value ${input.Name}: ${DefinitionText.generatorText(input.Generator, suite.Pools)}`);
        lines.push(`The server never fails: ${on(suite.NoServerErrors)}`);
        for (const ref of suite.Setup) lines.push(`Start each run with: ${DefinitionText.requestName(collection, ref.RequestId, ref.Name)}`);
        lines.push(`Preset: ${settings.Preset}`);
        if (settings.Preset === 'custom') lines.push(`Budget: ${settings.Budget}`);
        lines.push(`Steps per sequence: ${settings.StepsPerSequence}`);
        if (settings.Seed !== undefined) lines.push(`Seed: ${settings.Seed}`);
        lines.push(`Stay in range: ${on(settings.InRangeOnly === true)}`);
        if (settings.EnvironmentId) lines.push(`Environment: ${environmentName(settings.EnvironmentId)}`);
        return lines.join('\n');
    }

    /** Each rule as a heading line, with what it reads, then its code. */
    public static rules(suite: InvariantSuite, collection: ApiCollection): string {
        return suite.Rules.map(rule => {
            const reads = rule.Reads.map(ref => DefinitionText.requestName(collection, ref.RequestId, ref.Name));
            const heading = `// Rule: ${rule.Name}${reads.length ? ` (reads ${reads.join(', ')})` : ''}`;
            return [heading, rule.Code.trimEnd()].join('\n');
        }).join('\n\n');
    }

    public static plan(plan: ExecutionPlan, collection: ApiCollection, environmentName: EnvironmentNamer): string {
        const { Settings: settings } = plan;
        const lines = [`Name: ${plan.Name}`];
        if (plan.Description) lines.push(`Description: ${plan.Description}`);
        plan.Steps.forEach((step, index) => {
            let target: string;
            if (step.Kind === 'request') {
                target = DefinitionText.requestName(collection, step.RequestId, step.Name);
            } else {
                const found = CollectionTreeCommon.findFolderById(collection, step.FolderId);
                target = found
                    ? `folder ${[...found.ancestry, found.folder].map(folder => folder.Name).join(' / ')}`
                    : `folder ${step.Name ?? step.FolderId} (missing)`;
            }
            const repeat = step.Repeat > 1 ? ` ×${step.Repeat}` : '';
            lines.push(`Step ${index + 1}: ${target}${repeat}${step.Enabled ? '' : ', disabled'}`);
        });
        lines.push(`Mode: ${settings.Mode}${settings.Mode === 'parallel' ? `, ${settings.Concurrency} at a time` : ''}`);
        lines.push(`Iterations: ${settings.Iterations}`);
        lines.push(`Stop on first failure: ${on(settings.StopOnFirstFailure)}`);
        lines.push(`Delay: ${settings.DelayMs} ms`);
        if (plan.EnvironmentId) lines.push(`Environment: ${environmentName(plan.EnvironmentId)}`);
        plan.Variables.forEach((name, value) => lines.push(`Variable ${name} = ${typeof value === 'string' ? value : JSON.stringify(value)}`));
        plan.DataRows.forEach((row, index) => lines.push(`Data row ${index + 1}: ${JSON.stringify(row)}`));
        return lines.join('\n');
    }
    //#endregion
}
