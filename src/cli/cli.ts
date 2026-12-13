/**
 * The `orpheus` command line: runs collections without the app, for CI and
 * scripts.
 */

import type { CliIo } from './cliCommand';
import { CliError } from './cliFiles';
import { RunCommand } from './runCommand';
import { PlansCommand } from './plansCommand';
import { ExploreCommand } from './exploreCommand';
import { SuitesCommand } from './suitesCommand';
import { ListCommand } from './listCommand';
import { RequestsCommand } from './requestsCommand';
import { ShowCommand } from './showCommand';
import { SendCommand } from './sendCommand';
import { CheckCommand } from './checkCommand';
import { AgentGuideCommand } from './agentGuideCommand';

/** Set by the build; `dev` when running from source. */
declare const __ORPHEUS_VERSION__: string | undefined;
export const CLI_VERSION = typeof __ORPHEUS_VERSION__ === 'string' ? __ORPHEUS_VERSION__ : 'dev';

const HELP = `Usage: orpheus <command> [options]

Commands:
  list [folder]      Find the collections, environments and globals in a folder
  requests <collection>
                     List a collection's requests
  show <collection> <request>
                     Show how a request is defined
  send <collection> <request>
                     Send one request and show the response
  run <collection>   Run a collection and report the results
  plans <collection> List a collection's execution plans
  explore <collection>
                     Look for requests that break an invariant suite's rules
  suites <collection>
                     List a collection's invariant suites
  check <collection> Report what would go wrong when a collection runs
  agent-guide        Show how coding agents should use these commands, or
                     add that to a project's AGENTS.md or CLAUDE.md
  help [command]     Show help
  version            Show the version

Run "orpheus <command> --help" for a command's options.
`;

/** What a command class gives the dispatcher: its help, and a run. */
type CommandClass = new (io: CliIo) => { readonly help: string; run(args: string[]): Promise<number> };

/** The commands, by the name typed after `orpheus`. */
const COMMANDS: Record<string, CommandClass> = {
    list: ListCommand,
    requests: RequestsCommand,
    show: ShowCommand,
    send: SendCommand,
    run: RunCommand,
    plans: PlansCommand,
    explore: ExploreCommand,
    suites: SuitesCommand,
    check: CheckCommand,
    'agent-guide': AgentGuideCommand,
};

/** The `orpheus` program: hands each command line to its command, and turns failures into exit codes. */
export class Cli {
    //#region private
    private readonly io: CliIo;

    private static commandNamed(name: string | undefined): CommandClass | undefined {
        return name !== undefined && Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
    }

    private async dispatch(command: string | undefined, rest: string[]): Promise<number> {
        switch (command) {
            case 'version':
            case '--version':
            case '-v':
                this.io.out(`${CLI_VERSION}
`);
                return 0;
            case undefined:
            case 'help':
            case '--help':
            case '-h': {
                const Topic = Cli.commandNamed(rest[0]);
                this.io.out(Topic ? new Topic(this.io).help : HELP);
                return 0;
            }
        }
        const Command = Cli.commandNamed(command);
        if (!Command) throw new CliError(`Unknown command "${command}".`);
        return new Command(this.io).run(rest);
    }
    //#endregion

    //#region constructor
    constructor(io: CliIo) {
        this.io = io;
    }
    //#endregion

    //#region public
    /** Runs a command line, without the program name; returns the exit code. */
    public async run(args: string[]): Promise<number> {
        const [command, ...rest] = args;
        try {
            return await this.dispatch(command, rest);
        } catch (error) {
            // parseArgs reports unknown or malformed options with these codes.
            const code = (error as NodeJS.ErrnoException).code ?? '';
            if (error instanceof CliError || code.startsWith('ERR_PARSE_ARGS')) {
                this.io.err(`orpheus: ${(error as Error).message}
Run "orpheus help" for usage.
`);
                return 2;
            }
            this.io.err(`orpheus: ${error instanceof Error ? error.stack ?? error.message : String(error)}
`);
            return 2;
        }
    }
    //#endregion
}
