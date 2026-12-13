/**
 * `orpheus check`: reads a collection file and reports what would go wrong
 * when it runs, without sending anything. Meant for after an edit, by hand
 * or by an agent. Exits with 0 when nothing is wrong, 1 when something is,
 * 2 when the file can't be read at all.
 */

import { VariableFlow } from '../shared/api/variableFlow';
import { InvariantCommon } from '../shared/invariants/invariantCommon';
import { ExecutionPlanCommon } from '../shared/models/api/executionPlanCommon';
import type { ApiCollection } from '../shared/models/api/apiCollection';
import { AgentOutput } from './agentOutput';
import { CliCommand } from './cliCommand';
import { CliError, CliFiles } from './cliFiles';
import { CliInputs, type RunInputs } from './cliInputs';
import { RequestLookup, type FoundRequest } from './requestLookup';

export const CHECK_HELP = `Usage: orpheus check <collection> [options]

Reads a collection and reports what would go wrong when it runs, without
sending anything. Run it after editing a collection file.

Errors (exit code 1):
  - an execution plan step whose request or folder is gone
  - an invariant suite that can't run, and why

Warnings (exit code 0):
  - a variable a request uses that nothing defines: not the collection, the
    request, a script, a plan or suite, nor the environment and globals given
  - two requests at the same path, which must then be named by position or id

A file that isn't valid JSON or YAML, or isn't an Orpheus collection, is a
usage error (exit code 2).

Options:
${CliInputs.HELP}
      --json                      Print the findings as JSON
  -h, --help                      Show this help
`;

export interface CheckFindings {
    collection: string;
    requests: number;
    errors: string[];
    warnings: string[];
}

const OPTIONS = { ...CliInputs.OPTIONS, json: { type: 'boolean' } } as const;

export class CheckCommand extends CliCommand<typeof OPTIONS> {
    //#region private
    /** Plans and suites that can't run as they are. */
    private static errorsIn(collection: ApiCollection): string[] {
        const errors: string[] = [];
        for (const plan of collection.ExecutionPlans) {
            const broken = ExecutionPlanCommon.brokenSteps(collection, plan);
            if (broken) errors.push(`Plan "${plan.Name}": ${broken === 1 ? '1 step whose request or folder is gone' : `${broken} steps whose request or folder is gone`}.`);
        }
        for (const suite of collection.InvariantSuites) {
            for (const problem of InvariantCommon.problems(collection, suite)) errors.push(`Suite "${suite.Name}": ${problem}`);
        }
        return errors;
    }

    /** Variables nothing defines, and requests that share an address. */
    private warningsIn(collection: ApiCollection, inputs: RunInputs, requests: FoundRequest[]): string[] {
        const warnings: string[] = [];
        const defined = new Set<string>([
            ...collection.Variables.keys(),
            ...(inputs.environment?.Variables.keys() ?? []),
            ...inputs.globals.Variables.keys(),
            ...collection.ExecutionPlans.flatMap(plan => [...plan.Variables.keys(), ...plan.DataRows.flatMap(row => Object.keys(row))]),
            ...collection.InvariantSuites.flatMap(suite => suite.Inputs.map(input => input.Name)),
        ]);
        const users = new Map<string, string[]>();
        for (const { request, address } of requests) {
            const flow = VariableFlow.of(request);
            for (const write of flow.sets) defined.add(write.name);
            for (const name of request.Variables.keys()) defined.add(name);
            for (const name of flow.uses) users.set(name, [...(users.get(name) ?? []), address]);
        }
        const undefinedNames = [...users.keys()].filter(name => !defined.has(name) && !name.startsWith('$'));
        for (const name of undefinedNames) {
            const by = users.get(name)!;
            warnings.push(`Nothing defines "${name}", which ${by.length === 1 ? by[0] : `${by.length} requests (${by.slice(0, 3).join(', ')}${by.length > 3 ? ', …' : ''})`} ${by.length === 1 ? 'uses' : 'use'}.`);
        }
        if (undefinedNames.length && !this.values.environment) {
            warnings.push('No environment was given: pass the one the collection runs with (-e), so its variables count.');
        }
        const shared = new Set(requests.filter(entry => /#\d+$/.test(entry.address)).map(entry => entry.address.replace(/#\d+$/, '')));
        for (const address of shared) warnings.push(`More than one request is at "${address}": name them "${address}#1", "${address}#2", and so on.`);
        return warnings;
    }

    private print(findings: CheckFindings, output: AgentOutput): void {
        if (this.values.json) {
            this.io.out(output.json(findings));
            return;
        }
        const { collection, requests, errors, warnings } = findings;
        const lines = [`${collection}: ${requests} ${requests === 1 ? 'request' : 'requests'}, ${errors.length ? `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}` : 'no errors'}, ${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}.`];
        for (const error of errors) lines.push(`error: ${error}`);
        for (const warning of warnings) lines.push(`warning: ${warning}`);
        this.io.out(`${output.text(lines.join('\n'))}\n`);
    }
    //#endregion

    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        if (this.positionals.length !== 1) throw new CliError('Give exactly one collection file.');

        const { collection, storedIds } = CliFiles.loadCollectionWithIds(this.resolve(this.positionals[0]));
        const inputs = CliInputs.load(this.values, file => this.resolve(file));
        const requests = new RequestLookup(collection, storedIds).all();
        const errors = CheckCommand.errorsIn(collection);
        const warnings = this.warningsIn(collection, inputs, requests);

        const findings: CheckFindings = { collection: collection.Name, requests: requests.length, errors, warnings };
        this.print(findings, new AgentOutput(AgentOutput.sanitizerFor({ collection, ...inputs })));
        return errors.length ? 1 : 0;
    }
    //#endregion

    //#region public
    public readonly help = CHECK_HELP;
    //#endregion
}
