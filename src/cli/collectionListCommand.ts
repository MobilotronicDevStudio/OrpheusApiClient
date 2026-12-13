import type { ApiCollection } from '../shared/models/api/apiCollection';
import { CliCommand } from './cliCommand';
import { CliError, CliFiles } from './cliFiles';

const OPTIONS = { json: { type: 'boolean' } } as const;

/**
 * A command that lists one kind of thing a collection holds, such as its
 * plans or its suites: as a table, or as JSON with `--json`.
 */
export abstract class CollectionListCommand<S> extends CliCommand<typeof OPTIONS> {
    //#region private
    private static table(rows: string[][]): string {
        const widths = rows[0].map((_, column) => Math.max(...rows.map(row => row[column].length)));
        return rows.map(row => row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd()).join('\n') + '\n';
    }
    //#endregion

    //#region protected
    protected readonly options = OPTIONS;

    /** What is listed, in the plural, as in "has no execution plans". */
    protected abstract readonly listed: string;
    /** The table's headings. */
    protected abstract readonly columns: string[];

    protected abstract summaries(collection: ApiCollection): S[];

    /** One summary's cells, in the order of {@link columns}. */
    protected abstract row(summary: S): string[];

    /** @throws {CliError} without exactly one collection file. */
    protected async execute(): Promise<number> {
        if (this.positionals.length !== 1) throw new CliError('Give exactly one collection file.');

        const collection = CliFiles.loadCollection(this.resolve(this.positionals[0]));
        const summaries = this.summaries(collection);
        if (this.values.json) this.io.out(`${JSON.stringify(summaries, null, 2)}\n`);
        else if (!summaries.length) this.io.out(`${collection.Name} has no ${this.listed}.\n`);
        else this.io.out(CollectionListCommand.table([this.columns, ...summaries.map(summary => this.row(summary))]));
        return 0;
    }
    //#endregion
}
