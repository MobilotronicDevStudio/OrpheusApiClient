import { CliError } from './cliFiles';

/** Reads option values that must be numbers or `name=value` pairs, failing with the option's name. */
export class CliArguments {
    //#region public
    public static positiveInteger(value: string | undefined, option: string): number | undefined {
        if (value === undefined) return undefined;
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1) throw new CliError(`${option} must be a whole number of at least 1, not "${value}".`);
        return number;
    }

    public static wholeNumber(value: string | undefined, option: string): number | undefined {
        if (value === undefined) return undefined;
        const number = Number(value);
        if (!Number.isInteger(number) || number < 0) throw new CliError(`${option} must be a whole number of at least 0, not "${value}".`);
        return number;
    }

    public static positiveNumber(value: string | undefined, option: string): number | undefined {
        if (value === undefined) return undefined;
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) throw new CliError(`${option} must be a number above 0, not "${value}".`);
        return number;
    }

    public static assignment(value: string, option: string): [string, string] {
        const at = value.indexOf('=');
        if (at < 1) throw new CliError(`${option} takes name=value, not "${value}".`);
        return [value.slice(0, at), value.slice(at + 1)];
    }
    //#endregion
}
