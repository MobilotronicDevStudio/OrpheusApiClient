import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import type { ScriptExecutor } from '../shared/scripting/scriptContext';

export interface CliIo {
    out(text: string): void;
    err(text: string): void;
    color: boolean;
    /** Relative paths resolve against this folder. */
    cwd: string;
    /** Runs the collection's scripts. */
    scripts: ScriptExecutor;
}

const HELP_OPTION = { help: { type: 'boolean', short: 'h' } } as const;

/** The values `parseArgs` gives for these options, with `--help` added. */
export type CliValues<O extends ParseArgsOptionsConfig> =
    ReturnType<typeof parseArgs<{ options: O & typeof HELP_OPTION; allowPositionals: true }>>['values'];

/**
 * One `orpheus` command. The base parses the arguments and answers `--help`;
 * each command declares its options and help, and does its work in
 * {@link execute}. A command object runs once.
 */
export abstract class CliCommand<O extends ParseArgsOptionsConfig = ParseArgsOptionsConfig> {
    //#region protected
    protected readonly io: CliIo;
    protected values!: CliValues<O>;
    protected positionals: string[] = [];

    /** The command's options, without `--help`, which every command has. */
    protected abstract readonly options: O;

    /** Does the command's work, with the arguments parsed; returns the exit code. */
    protected abstract execute(): Promise<number>;

    /** A path the user gave, resolved against the folder the command runs in. */
    protected resolve(file: string): string {
        return path.resolve(this.io.cwd, file);
    }
    //#endregion

    //#region constructor
    constructor(io: CliIo) {
        this.io = io;
    }
    //#endregion

    //#region public
    /** What `--help` and `orpheus help <command>` show. */
    public abstract readonly help: string;

    public async run(args: string[]): Promise<number> {
        const parsed = parseArgs({ args, allowPositionals: true, options: { ...this.options, ...HELP_OPTION } });
        this.values = parsed.values as CliValues<O>;
        this.positionals = parsed.positionals;
        if ((parsed.values as { help?: boolean }).help) {
            this.io.out(this.help);
            return 0;
        }
        return this.execute();
    }
    //#endregion
}
