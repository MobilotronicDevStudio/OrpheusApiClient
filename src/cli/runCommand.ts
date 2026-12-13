/**
 * `orpheus run`: runs a collection, one folder of it, or one of its execution
 * plans, and reports the results. The exit code is 0 when every request
 * passed and 1 otherwise.
 */

import { findFolder, runCollection } from '../backend/api/collectionRunner';
import { NodeHttpExecutor } from '../backend/api/nodeHttpExecutor';
import { OAuth2Tokens } from '../backend/api/oauth2Tokens';
import { CachingOAuth2Provider } from '../shared/api/cachingOAuth2Provider';
import { ApiEnvironment } from '../shared/models/api/apiEnvironment';
import type { ApiCollection } from '../shared/models/api/apiCollection';
import { CollectionTreeCommon } from '../shared/models/api/collectionTreeCommon';
import type { ExecutionPlan } from '../shared/models/api/executionPlan';
import { ExecutionPlanCommon, type PlanRunOptions } from '../shared/models/api/executionPlanCommon';
import { RunReport } from '../shared/reporting/runReport';
import { iterationCount, type CollectionRunOptions, type CollectionRunResult } from '../shared/types/collectionRunTypes';
import { CliArguments } from './cliArguments';
import { CliCommand } from './cliCommand';
import { CliError, CliFiles } from './cliFiles';
import { ConsoleReporter } from './consoleReporter';
import { AgentOutput } from './agentOutput';
import { ApiGlobals } from '../shared/models/api/apiGlobals';
import type { SecretValue } from '../shared/assistant/sanitizer';

export const RUN_HELP = `Usage: orpheus run <collection> [options]

Runs an Orpheus collection (JSON or YAML) and reports the results.
Exits with 0 when every request passed, 1 when any failed, 2 on a usage error.

Options:
  -e, --environment <file>        Orpheus or Postman environment
      --env-var <name=value>      Set a variable, overriding the environment (repeatable)
  -g, --globals <file>            Global variables
      --folder <path>             Run one folder, e.g. "Orders/Admin"
  -p, --plan <name|id>            Run one of the collection's execution plans
      --plan-var <name=value>     Set a plan variable (repeatable; needs --plan)
      --strict                    With --plan, fail when a step's request or folder is gone
  -n, --iterations <n>            Run the selection n times
  -d, --data <file>               CSV or JSON data file, one iteration per row
      --parallel                  Send requests at the same time
      --serial                    Send requests one after another (the default)
      --concurrency <n>           Requests at once in a parallel run (default 5)
      --delay <ms>                Wait between requests; in a parallel run, the
                                  least time between two starts
      --bail                      Stop at the first failure
      --no-bail                   Keep going after a failure
  -k, --insecure                  Don't verify TLS certificates
      --max-response-size <MB>    Largest response to accept, for every request
  -r, --reporters <list>          cli, json, html, junit (default cli)
      --reporter-json-export <file>
      --reporter-html-export <file>
      --reporter-junit-export <file>
                                  Where to write each report (default orpheus-results.<ext>)
      --export-environment <file> Save the environment after the run
      --export-globals <file>     Save the globals after the run
      --json                      Print the results as JSON instead, secrets hidden
${AgentOutput.BODIES_HELP}
                                  (with --json)
      --no-color                  Plain output
  -h, --help                      Show this help

Variables set with --env-var are left out of --export-environment, so secrets
passed in from CI are not written to disk.

With --plan, the plan's settings and data apply, and the options given here
override them. A plan's environment lives in the app, so pass it with -e.
`;

const REPORTS = {
    json: { extension: 'json', build: (run: CollectionRunResult) => `${JSON.stringify(new RunReport(run).json(), null, 2)}\n` },
    html: { extension: 'html', build: (run: CollectionRunResult) => new RunReport(run).html() },
    junit: { extension: 'xml', build: (run: CollectionRunResult) => new RunReport(run).junit() },
} as const;
type ReportName = keyof typeof REPORTS;

const OPTIONS = {
    environment: { type: 'string', short: 'e' },
    'env-var': { type: 'string', multiple: true },
    globals: { type: 'string', short: 'g' },
    folder: { type: 'string' },
    plan: { type: 'string', short: 'p' },
    'plan-var': { type: 'string', multiple: true },
    strict: { type: 'boolean' },
    iterations: { type: 'string', short: 'n' },
    data: { type: 'string', short: 'd' },
    parallel: { type: 'boolean' },
    serial: { type: 'boolean' },
    concurrency: { type: 'string' },
    delay: { type: 'string' },
    bail: { type: 'boolean' },
    'no-bail': { type: 'boolean' },
    insecure: { type: 'boolean', short: 'k' },
    'max-response-size': { type: 'string' },
    reporters: { type: 'string', short: 'r' },
    'reporter-json-export': { type: 'string' },
    'reporter-html-export': { type: 'string' },
    'reporter-junit-export': { type: 'string' },
    'export-environment': { type: 'string' },
    'export-globals': { type: 'string' },
    'no-color': { type: 'boolean' },
    json: { type: 'boolean' },
    'save-bodies': { type: 'string' },
} as const;

export class RunCommand extends CliCommand<typeof OPTIONS> {
    //#region private
    private reporters: string[] = [];
    private collection!: ApiCollection;
    private globals: Record<string, unknown> | undefined;
    private dataRows: Record<string, unknown>[] | undefined;
    /** The environment the run uses: the one loaded, or one holding only --env-var values. */
    private environment: ApiEnvironment | undefined;
    /** Variables set with --env-var, by name, which are never exported. */
    private readonly passedIn = new Map<string, string>();
    private folderPath: string[] | undefined;
    private plan: ExecutionPlan | undefined;
    private brokenSteps = 0;
    private readonly written: string[] = [];

    private checkArguments(): void {
        if (this.positionals.length !== 1) throw new CliError('Give exactly one collection file to run.');
        if (this.values.json && this.values.reporters?.split(',').some(name => name.trim() === 'cli')) {
            throw new CliError('Give --json or the cli reporter, not both: they both print the results.');
        }
        if (this.values['save-bodies'] !== undefined && !this.values.json) throw new CliError('--save-bodies needs --json.');
        this.reporters = (this.values.reporters ?? (this.values.json ? '' : 'cli')).split(',').map(name => name.trim()).filter(Boolean);
        const unknown = this.reporters.filter(name => name !== 'cli' && !(name in REPORTS));
        if (unknown.length) throw new CliError(`Unknown reporter ${unknown.join(', ')}. Use cli, json, html or junit.`);

        if (this.values.parallel && this.values.serial) throw new CliError('Give --parallel or --serial, not both.');
        if (this.values.bail && this.values['no-bail']) throw new CliError('Give --bail or --no-bail, not both.');
        if (this.values.plan === undefined) {
            if (this.values['plan-var']?.length) throw new CliError('--plan-var needs --plan.');
            if (this.values.strict) throw new CliError('--strict needs --plan.');
        } else if (this.values.folder !== undefined) {
            throw new CliError('Give --plan or --folder, not both: a plan already says what to run.');
        }
    }

    private loadFiles(): void {
        this.collection = CliFiles.loadCollection(this.resolve(this.positionals[0]));
        this.environment = this.values.environment ? CliFiles.loadEnvironment(this.resolve(this.values.environment)) : undefined;
        this.globals = this.values.globals ? CliFiles.loadGlobals(this.resolve(this.values.globals)) : undefined;
        this.dataRows = this.values.data ? CliFiles.loadDataRows(this.resolve(this.values.data)) : undefined;
    }

    private applyEnvVars(): void {
        const assignments = this.values['env-var'] ?? [];
        // With --json, also something for a script's orpheus.environment.set to land in:
        // a value it marks secret is only known, and so hidden, once it is stored.
        if (assignments.length || this.values.json) this.environment ??= new ApiEnvironment('cli', 'Command line');
        for (const value of assignments) {
            const [name, variable] = CliArguments.assignment(value, '--env-var');
            this.environment!.Variables.set(name, variable);
            this.passedIn.set(name, variable);
        }
    }

    /**
     * Picks the plan --plan names, by id or name, and applies --plan-var.
     *
     * @throws {CliError} when no plan, or more than one, answers to the name.
     */
    private selectPlan(): void {
        const key = this.values.plan;
        if (key === undefined) return;

        const matches = ExecutionPlanCommon.matching(this.collection, key);
        if (matches.length !== 1) {
            const listed = (matches.length ? matches : this.collection.ExecutionPlans).map(plan => `  ${plan.Id}  ${plan.Name}`).join('\n');
            const problem = matches.length ? `More than one plan is called "${key}"; give its id.` : `The collection has no plan "${key}".`;
            throw new CliError(listed ? `${problem} Plans:\n${listed}` : `${problem} It has no plans.`);
        }
        this.plan = matches[0];
        for (const value of this.values['plan-var'] ?? []) {
            const [name, variable] = CliArguments.assignment(value, '--plan-var');
            this.plan.Variables.set(name, variable);
        }
        this.brokenSteps = ExecutionPlanCommon.brokenSteps(this.collection, this.plan);
    }

    private warnAboutPlan(): void {
        if (!this.plan) return;
        if (this.plan.EnvironmentId && !this.values.environment) {
            this.io.err(`orpheus: note: plan "${this.plan.Name}" uses an environment from the app; pass it with -e <file>.\n`);
        }
        if (this.brokenSteps) {
            const steps = this.brokenSteps === 1 ? '1 step whose request or folder no longer exists' : `${this.brokenSteps} steps whose request or folder no longer exist`;
            this.io.err(`orpheus: warning: plan "${this.plan.Name}" has ${steps}; ${this.values.strict ? 'failing (--strict)' : 'skipping them'}.\n`);
        }
    }

    private checkFolder(): void {
        this.folderPath = this.values.folder?.split('/').map(name => name.trim()).filter(Boolean);
        if (this.folderPath?.length && !findFolder(this.collection, this.folderPath)) {
            throw new CliError(`The collection has no folder "${this.folderPath.join('/')}".`);
        }
    }

    private applyRequestOverrides(): void {
        const requests = CollectionTreeCommon.requestsUnder(this.collection);
        if (this.values.insecure) for (const request of requests) request.VerifySSL = false;
        const maxResponseMB = CliArguments.positiveNumber(this.values['max-response-size'], '--max-response-size');
        if (maxResponseMB) for (const request of requests) request.MaxResponseMB = maxResponseMB;
    }

    /** The plan's settings, if there is a plan, with every option given on the command line on top. */
    private runOptions(): CollectionRunOptions {
        const base: Partial<PlanRunOptions> = this.plan ? ExecutionPlanCommon.runOptions(this.plan) : {};
        const mode = this.values.parallel ? 'parallel' : this.values.serial ? 'serial' : base.mode ?? 'serial';
        const bail = this.values.bail ? true : this.values['no-bail'] ? false : base.stopOnFirstFailure ?? false;
        return {
            mode,
            concurrency: CliArguments.positiveInteger(this.values.concurrency, '--concurrency') ?? base.concurrency,
            stopOnFirstFailure: bail,
            folderPath: this.folderPath,
            iterations: CliArguments.positiveInteger(this.values.iterations, '--iterations') ?? base.iterations,
            dataRows: this.dataRows ?? base.dataRows,
            delayMs: CliArguments.wholeNumber(this.values.delay, '--delay') ?? base.delayMs,
            plan: base.plan,
            globals: this.globals,
        };
    }

    private title(): string {
        return RunReport.title({ collectionName: this.collection.Name, folderPath: this.folderPath, planName: this.plan?.Name });
    }

    private async runRequests(options: CollectionRunOptions, reporter: ConsoleReporter | undefined): Promise<CollectionRunResult> {
        const title = this.title();
        let started = false;
        const requests = new NodeHttpExecutor();
        const tokens = new OAuth2Tokens();
        try {
            const run = await runCollection(this.collection, this.environment, options, {
                requests,
                scripts: this.io.scripts,
                // There is no window here, so only grants without a browser sign-in work.
                oauth: new CachingOAuth2Provider((config, previous) => tokens.obtain(config, previous)),
            }, progress => {
                if (!started) reporter?.start(title, progress.progress.total);
                started = true;
                reporter?.request(progress);
            });
            if (!started) reporter?.start(title, 0);
            return run;
        } finally {
            requests.destroy();
            tokens.destroy();
        }
    }

    private writeReports(run: CollectionRunResult): void {
        for (const name of this.reporters.filter((name): name is ReportName => name in REPORTS)) {
            const report = REPORTS[name];
            this.write(this.values[`reporter-${name}-export`] ?? `orpheus-results.${report.extension}`, report.build(run));
        }
    }

    /** Saves the environment, with what the run changed, but never a --env-var value. */
    private exportEnvironment(run: CollectionRunResult): void {
        const target = this.values['export-environment'];
        if (!target || !this.environment) return;

        for (const name of run.variableChanges?.secrets?.environment ?? []) {
            if (!this.environment.Secrets.includes(name)) this.environment.Secrets.push(name);
        }
        const saved = this.environment.toJSON();
        for (const name of this.passedIn.keys()) delete saved.Variables[name];
        if (saved.Secrets) saved.Secrets = saved.Secrets.filter((name: string) => !this.passedIn.has(name));
        this.write(target, `${JSON.stringify(saved, null, 2)}\n`);
    }

    private exportGlobals(run: CollectionRunResult): void {
        const target = this.values['export-globals'];
        if (!target) return;
        this.write(target, `${JSON.stringify({ Variables: run.variableChanges?.globals ?? this.globals ?? {} }, null, 2)}\n`);
    }

    /** The secrets the run's files and options hold; `globals` are the run's own when it changed them. */
    private secrets(globals: Record<string, unknown> | undefined = this.globals): SecretValue[] {
        return AgentOutput.secretsOf({
            collection: this.collection,
            environment: this.environment,
            globals: ApiGlobals.fromObject({ Variables: globals ?? {} }),
        });
    }

    /** The results as JSON, cleaned of the secrets from before the run and any the run created. */
    private printJson(run: CollectionRunResult, before: SecretValue[]): void {
        const globals = ApiGlobals.fromObject({ Variables: run.variableChanges?.globals ?? this.globals ?? {} });
        const sources = { collection: this.collection, environment: this.environment, globals };
        AgentOutput.markScriptSecrets(run.variableChanges?.secrets, sources);
        const bodies = this.values['save-bodies'];
        const output = new AgentOutput(AgentOutput.sanitizerFor(sources, before), bodies ? this.resolve(bodies) : undefined);
        this.io.out(output.json({ ...output.run(run), ...(this.written.length ? { written: this.written } : {}) }));
    }

    private write(file: string, content: string): void {
        const resolved = this.resolve(file);
        CliFiles.writeOutput(resolved, content);
        this.written.push(resolved);
    }
    //#endregion

    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {

        this.checkArguments();
        this.loadFiles();
        this.applyEnvVars();
        this.checkFolder();
        this.selectPlan();
        this.applyRequestOverrides();
        const options = this.runOptions();
        this.warnAboutPlan();

        const reporter = this.reporters.includes('cli')
            ? new ConsoleReporter(text => this.io.out(text), this.io.color && !this.values['no-color'], iterationCount(options))
            : undefined;
        // A script may replace a secret; its old value can still be in a response.
        const before = this.values.json ? this.secrets() : [];
        const run = await this.runRequests(options, reporter);

        this.writeReports(run);
        this.exportEnvironment(run);
        this.exportGlobals(run);
        reporter?.finish(run, this.written);
        if (this.values.json) this.printJson(run, before);
        return run.failed > 0 || (this.values.strict && this.brokenSteps > 0) ? 1 : 0;
    }
    //#endregion

    //#region public
    public readonly help = RUN_HELP;
    //#endregion
}
