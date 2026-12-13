/**
 * `orpheus list`: finds the collections, environments and globals files in a
 * project folder, so a person or an agent knows what there is to run.
 */

import fs from 'node:fs';
import { CliCommand } from './cliCommand';
import { CliError } from './cliFiles';
import { ProjectFiles, type ListedVariables, type ProjectListing } from './projectFiles';

export const LIST_HELP = `Usage: orpheus list [folder] [options]

Finds the Orpheus collections, environments and globals files in a folder and
its subfolders (the current folder by default). Shows variable names, never
their values. Folders whose name starts with "." and node_modules are skipped.

Options:
      --json      Print the list as JSON
  -h, --help      Show this help
`;

const OPTIONS = { json: { type: 'boolean' } } as const;

export class ListCommand extends CliCommand<typeof OPTIONS> {
    //#region private
    private static names(list: string[]): string {
        return list.length ? list.join(', ') : 'none';
    }

    private print(listing: ProjectListing): void {
        const lines: string[] = [];
        const section = (title: string, entries: string[][]) => {
            if (!entries.length) return;
            lines.push(title, ...entries.flat(), '');
        };
        const quote = (file: string) => (file.includes(' ') ? `"${file}"` : file);
        section('Collections', listing.collections.map(c => [
            `  ${c.name}  ${quote(c.file)}`,
            `    ${c.requests} ${c.requests === 1 ? 'request' : 'requests'}; plans: ${ListCommand.names(c.plans)}; suites: ${ListCommand.names(c.suites)}`,
        ]));
        const variables = (v: ListedVariables) =>
            `    variables: ${ListCommand.names(v.variables)}${v.secretVariables.length ? ` (secret: ${v.secretVariables.join(', ')})` : ''}`;
        section('Environments', listing.environments.map(e => [`  ${e.name}  ${quote(e.file)}`, variables(e)]));
        section('Globals', listing.globals.map(g => [`  ${quote(g.file)}`, variables(g)]));
        section('Not usable', listing.skipped.map(s => [`  ${quote(s.file)}: ${s.reason}`]));
        if (!lines.length) lines.push('No Orpheus collections, environments or globals files here.', '');
        this.io.out(`${lines.join('\n')}`);
    }
    //#endregion

    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        if (this.positionals.length > 1) throw new CliError('Give at most one folder.');
        const folder = this.resolve(this.positionals[0] ?? '.');
        if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new CliError(`${folder} is not a folder.`);

        const listing = new ProjectFiles(folder).list();
        if (this.values.json) this.io.out(`${JSON.stringify(listing, null, 2)}
`);
        else this.print(listing);
        return 0;
    }
    //#endregion

    //#region public
    public readonly help = LIST_HELP;
    //#endregion
}
