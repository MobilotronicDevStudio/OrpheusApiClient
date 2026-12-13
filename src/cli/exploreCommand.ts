/**
 * `orpheus explore`: runs an invariant suite, sending random sequences of a
 * collection's requests and checking its rules after every step. The exit
 * code is 0 when no rule broke, 1 when one did, and 2 when the suite can't
 * run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { exploreSuite } from '../backend/api/invariantExplorer';
import { NodeHttpExecutor } from '../backend/api/nodeHttpExecutor';
import { OAuth2Tokens } from '../backend/api/oauth2Tokens';
import { CachingOAuth2Provider } from '../shared/api/cachingOAuth2Provider';
import { IdCommon } from '../shared/common/idCommon';
import { ApiEnvironment } from '../shared/models/api/apiEnvironment';
import type { ApiCollection } from '../shared/models/api/apiCollection';
import { CollectionTreeCommon } from '../shared/models/api/collectionTreeCommon';
import type { ExplorationPreset, InvariantSuite } from '../shared/models/api/invariantSuite';
import { FailureSummary } from '../shared/invariants/failureSummary';
import { InvariantCommon } from '../shared/invariants/invariantCommon';
import { ExplorationReport } from '../shared/reporting/explorationReport';
import type { ExplorationPhase, ExplorationResult, ExplorationStepReport } from '../shared/types/explorationTypes';
import { CliArguments } from './cliArguments';
import { CliCommand } from './cliCommand';
import { CliError, CliFiles } from './cliFiles';
import { ConsoleReporter } from './consoleReporter';
import { ConsolePaint } from './consolePaint';

export const EXPLORE_HELP = `Usage: orpheus explore <collection> [options]

Runs an invariant suite: sends random sequences of the collection's requests
and checks the suite's rules after every step. When a rule breaks, the
sequence is cut down to the shortest one that still breaks it.
Exits with 0 when no rule broke, 1 when one did, 2 when the suite can't run.

Options:
  -s, --suite <name|id>           The suite to run (not needed when there is one)
  -e, --environment <file>        Orpheus or Postman environment
      --env-var <name=value>      Set a variable, overriding the environment (repeatable)
  -g, --globals <file>            Global variables
      --preset <name>             quick, ci or deep, instead of the suite's own
      --seed <n>                  Start from this seed, to repeat a run exactly
      --budget <calls>            Most requests to send while exploring
      --steps <n>                 Most actions in one sequence
      --in-range                  Make up only values the inputs allow
      --replay-only               Only check the suite's saved failures again
      --save-failures             Save a new failure in the collection file
      --allow-exploration         Explore with an environment that doesn't allow it
  -k, --insecure                  Don't verify TLS certificates
      --junit <file>              Also write the result as JUnit XML, for CI
      --json                      Print the result as JSON
      --no-color                  Plain output
  -h, --help                      Show this help

Exploring sends many random requests, and some of them change data. It only
runs with an environment the app marked "Allow exploration", or with
--allow-exploration. Use an environment whose data you can lose.
`;

const PRESETS: ExplorationPreset[] = ['quick', 'ci', 'deep'];

const PHASE_NOTES: Record<ExplorationPhase, string> = {
    replaying: 'Checking saved failures…',
    exploring: 'Exploring…',
    shrinking: 'A rule broke. Cutting the sequence down…',
    confirming: 'Replaying it to confirm…',
};

const OPTIONS = {
    suite: { type: 'string', short: 's' },
    environment: { type: 'string', short: 'e' },
    'env-var': { type: 'string', multiple: true },
    globals: { type: 'string', short: 'g' },
    preset: { type: 'string' },
    seed: { type: 'string' },
    budget: { type: 'string' },
    steps: { type: 'string' },
    'in-range': { type: 'boolean' },
    'replay-only': { type: 'boolean' },
    'save-failures': { type: 'boolean' },
    'allow-exploration': { type: 'boolean' },
    insecure: { type: 'boolean', short: 'k' },
    junit: { type: 'string' },
    json: { type: 'boolean' },
    'no-color': { type: 'boolean' },
} as const;

export class ExploreCommand extends CliCommand<typeof OPTIONS> {
    //#region private
    private file!: string;
    private collection!: ApiCollection;
    private suite!: InvariantSuite;
    private environment: ApiEnvironment | undefined;
    private globals: Record<string, unknown> | undefined;
    private paint!: ConsolePaint;

    private static count(n: number, noun: string): string {
        return `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
    }

    private static formatValue(value: unknown): string {
        return typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value) ?? String(value);
    }

    private load(): void {
        if (this.positionals.length !== 1) throw new CliError('Give exactly one collection file to explore.');
        this.file = this.resolve(this.positionals[0]);
        this.collection = CliFiles.loadCollection(this.file);
        this.environment = this.values.environment ? CliFiles.loadEnvironment(this.resolve(this.values.environment)) : undefined;
        this.globals = this.values.globals ? CliFiles.loadGlobals(this.resolve(this.values.globals)) : undefined;

        const assignments = this.values['env-var'] ?? [];
        if (assignments.length) this.environment ??= new ApiEnvironment('cli', 'Command line');
        for (const value of assignments) {
            const [name, variable] = CliArguments.assignment(value, '--env-var');
            this.environment!.Variables.set(name, variable);
        }
    }

    /** @throws {CliError} when no suite, or more than one, answers to --suite. */
    private selectSuite(): void {
        const suites = this.collection.InvariantSuites;
        const key = this.values.suite;
        const matches = key === undefined ? suites : InvariantCommon.matching(this.collection, key);
        if (matches.length === 1) {
            this.suite = matches[0];
            return;
        }
        const listed = (matches.length ? matches : suites).map(suite => `  ${suite.Id}  ${suite.Name}`).join('\n');
        const problem = key === undefined
            ? (suites.length ? 'The collection has more than one suite; give one with --suite.' : 'The collection has no invariant suites.')
            : matches.length ? `More than one suite is called "${key}"; give its id.` : `The collection has no suite "${key}".`;
        throw new CliError(listed ? `${problem} Suites:\n${listed}` : problem);
    }

    /** @throws {CliError} unless the environment allows exploring, or --allow-exploration says to anyway. */
    private checkAllowed(): void {
        if (this.environment?.AllowExploration || this.values['allow-exploration']) return;
        throw new CliError(
            "The environment doesn't allow exploration. Exploring sends many random requests, and some of them change data. "
            + 'Turn on "Allow exploration" for the environment in the app, or pass --allow-exploration if its data can be lost.',
        );
    }

    private applyOverrides(): void {
        const preset = this.values.preset;
        if (preset !== undefined) {
            if (!PRESETS.includes(preset as ExplorationPreset)) throw new CliError(`--preset must be quick, ci or deep, not "${preset}".`);
            this.suite.Settings.Preset = preset as ExplorationPreset;
        }
        if (this.values.insecure) for (const request of CollectionTreeCommon.requestsUnder(this.collection)) request.VerifySSL = false;
    }

    private async explore(): Promise<ExplorationResult> {
        const requests = new NodeHttpExecutor();
        const tokens = new OAuth2Tokens();
        let phase: ExplorationPhase | undefined;
        try {
            return await exploreSuite(this.collection, this.environment, {
                suiteId: this.suite.Id,
                seed: CliArguments.wholeNumber(this.values.seed, '--seed'),
                budget: CliArguments.positiveInteger(this.values.budget, '--budget'),
                stepsPerSequence: CliArguments.positiveInteger(this.values.steps, '--steps'),
                ...(this.values['in-range'] ? { inRangeOnly: true } : {}),
                replayOnly: this.values['replay-only'],
                overrideEnvironment: this.values['allow-exploration'] === true,
                globals: this.globals,
            }, {
                requests,
                scripts: this.io.scripts,
                oauth: new CachingOAuth2Provider((config, previous) => tokens.obtain(config, previous)),
            }, progress => {
                if (this.values.json || progress.phase === phase) return;
                phase = progress.phase;
                this.io.out(this.paint.dim(`${PHASE_NOTES[phase]}\n`));
            });
        } finally {
            requests.destroy();
            tokens.destroy();
        }
    }

    private stepLine(step: ExplorationStepReport, index: number): string {
        const inputs = Object.entries(step.inputs).map(([name, value]) => `${name}=${ExploreCommand.formatValue(value)}`).join(' ');
        const status = step.status === 0 ? this.paint.red(step.error ?? 'failed') : step.status >= 400 ? this.paint.yellow(String(step.status)) : String(step.status);
        const label = step.kind === 'setup' ? this.paint.dim(`${step.name} (setup)`) : this.paint.bold(step.name);
        return `  ${String(index + 1).padStart(2)}  ${label}${inputs ? `  ${inputs}` : ''}  ${status}`;
    }

    private print(result: ExplorationResult): void {
        const { paint } = this;
        const out = (text = '') => this.io.out(`${text}\n`);
        const stats = `${ExploreCommand.count(result.calls, 'call')}, ${ExploreCommand.count(result.sequences, 'sequence')}, `
            + `${ExploreCommand.count(result.rulesChecked, 'rule')} checked in ${ConsoleReporter.duration(result.durationMs)}`;

        for (const replayed of result.replayed) {
            out(replayed.stillBroken
                ? `${paint.red('STILL BROKEN')}  saved failure of "${replayed.rule}": ${replayed.message ?? ''}`
                : `${paint.green('FIXED')}  saved failure of "${replayed.rule}" no longer breaks it`);
        }
        if (result.outcome === 'error') {
            out(`${paint.red('ERROR')}  ${result.error}`);
            return;
        }

        const failure = result.failure;
        if (failure) {
            const words = FailureSummary.words(failure, FailureSummary.of(failure, this.suite.Inputs));
            out();
            out(`${paint.red('BROKEN')}  ${paint.bold(failure.rule)}`);
            out(`        ${words.headline}`);
            out(`        ${words.context}`);
            for (const line of words.odd) out(`        ${paint.yellow(line)}`);
            if (words.range) out(`        ${words.range}`);
            out(paint.dim(`        ${words.confidence} ${words.shrink}`));
            out();
            failure.report.forEach((step, index) => out(this.stepLine(step, index)));
            out();
        } else if (!result.replayed.some(replayed => replayed.stillBroken)) {
            out(`${paint.green('PASSED')}  no rule broke`);
        }
        const seed = result.sequences ? ` Seed ${result.seed}: pass --seed ${result.seed} to send the same requests again.` : '';
        out(paint.dim(`${stats}.${seed}`));
    }

    /** Saves a new failure into the collection file, read again so nothing this run changed in memory goes with it. */
    private saveFailure(result: ExplorationResult): void {
        if (!this.values['save-failures'] || !result.failure) return;
        if (path.extname(this.file).toLowerCase() !== '.json') throw new CliError('--save-failures only writes JSON collection files.');
        const fresh = CliFiles.loadCollection(this.file);
        const suite = fresh.InvariantSuites.find(candidate => candidate.Id === this.suite.Id);
        if (!suite) throw new CliError(`The suite "${this.suite.Name}" is no longer in ${this.file}.`);
        suite.SavedFailures.push({
            Id: IdCommon.newId(),
            Rule: result.failure.rule,
            Steps: result.failure.steps,
            Seed: result.seed,
            FoundAt: new Date().toISOString(),
        });
        const eol = fs.readFileSync(this.file, 'utf8').includes('\r\n') ? '\r\n' : '\n';
        CliFiles.writeOutput(this.file, `${fresh.toJSONString().split('\n').join(eol)}${eol}`);
        if (!this.values.json) this.io.out(this.paint.dim(`Saved the failure in ${this.file}.\n`));
    }
    //#endregion

    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        this.paint = new ConsolePaint(this.io.color && !this.values['no-color']);
        this.load();
        this.selectSuite();
        this.checkAllowed();
        this.applyOverrides();
        const problems = InvariantCommon.problems(this.collection, this.suite);
        if (problems.length) throw new CliError(problems.join(' '));

        const result = await this.explore();
        if (this.values.json) this.io.out(`${JSON.stringify(result, null, 2)}\n`);
        else this.print(result);
        if (this.values.junit) CliFiles.writeOutput(this.resolve(this.values.junit), new ExplorationReport(result, this.suite.Inputs).junit());
        if (result.outcome === 'error') return 2;
        this.saveFailure(result);
        return result.outcome === 'broken' ? 1 : 0;
    }
    //#endregion

    //#region public
    public readonly help = EXPLORE_HELP;
    //#endregion
}
