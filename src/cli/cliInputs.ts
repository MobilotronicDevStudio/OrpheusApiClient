/**
 * The variables a command sends with: an environment file, values given with
 * --env-var, and a globals file. Shared by the commands that send requests.
 */

import { ApiEnvironment } from '../shared/models/api/apiEnvironment';
import { ApiGlobals } from '../shared/models/api/apiGlobals';
import { CliArguments } from './cliArguments';
import { CliFiles } from './cliFiles';

export interface InputOptions {
    environment?: string;
    'env-var'?: string[];
    globals?: string;
}

export interface RunInputs {
    /** The environment loaded, or one holding only --env-var values; undefined when neither was given. */
    environment: ApiEnvironment | undefined;
    globals: ApiGlobals;
    /** Values given with --env-var, by name. */
    passedIn: Map<string, string>;
}

export class CliInputs {
    //#region public
    /** The option definitions, for parseArgs. */
    public static readonly OPTIONS = {
        environment: { type: 'string', short: 'e' },
        'env-var': { type: 'string', multiple: true },
        globals: { type: 'string', short: 'g' },
    } as const;

    public static readonly HELP = `  -e, --environment <file>        Orpheus or Postman environment
      --env-var <name=value>      Set a variable, overriding the environment (repeatable)
  -g, --globals <file>            Global variables`;

    /** Loads the environment and globals, then applies --env-var on top. */
    public static load(values: InputOptions, resolve: (file: string) => string): RunInputs {
        let environment = values.environment ? CliFiles.loadEnvironment(resolve(values.environment)) : undefined;
        const globals = ApiGlobals.fromObject({ Variables: values.globals ? CliFiles.loadGlobals(resolve(values.globals)) : {} });
        const passedIn = new Map<string, string>();
        for (const value of values['env-var'] ?? []) {
            const [name, variable] = CliArguments.assignment(value, '--env-var');
            environment ??= new ApiEnvironment('cli', 'Command line');
            environment.Variables.set(name, variable);
            passedIn.set(name, variable);
        }
        return { environment, globals, passedIn };
    }
    //#endregion
}
