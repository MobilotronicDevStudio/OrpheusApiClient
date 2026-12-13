/**
 * `orpheus requests`: a collection's requests, one per line, each with the
 * address `show` and `send` take.
 */

import { ApiGlobals } from '../shared/models/api/apiGlobals';
import { CollectionTreeCommon } from '../shared/models/api/collectionTreeCommon';
import { AgentOutput } from './agentOutput';
import { CliCommand } from './cliCommand';
import { CliError, CliFiles } from './cliFiles';
import { RequestLookup } from './requestLookup';

export const REQUESTS_HELP = `Usage: orpheus requests <collection> [options]

Lists a collection's requests: method, address and URL as written, with
{{placeholders}} unresolved. Pass the address (or the id, when shown) to
"orpheus show" and "orpheus send". When two requests share a path, the
address ends in "#" and its position, such as "Orders/Get order#2".

Options:
      --folder <path>   Only the requests in one folder, e.g. "Orders/Admin"
      --json            Print the list as JSON
  -h, --help            Show this help
`;

const OPTIONS = { folder: { type: 'string' }, json: { type: 'boolean' } } as const;

export class RequestsCommand extends CliCommand<typeof OPTIONS> {
    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        if (this.positionals.length !== 1) throw new CliError('Give exactly one collection file.');

        const { collection, storedIds } = CliFiles.loadCollectionWithIds(this.resolve(this.positionals[0]));
        const folderPath = this.values.folder?.split('/').map(name => name.trim()).filter(Boolean) ?? [];
        if (folderPath.length && !CollectionTreeCommon.containerAt(collection, folderPath)) {
            throw new CliError(`The collection has no folder "${folderPath.join('/')}".`);
        }
        const inFolder = (folders: string[]) => folderPath.every((name, index) => folders[index] === name);
        const output = new AgentOutput(AgentOutput.sanitizerFor({ collection, environment: undefined, globals: new ApiGlobals() }));
        const requests = new RequestLookup(collection, storedIds).all()
            .filter(entry => inFolder(entry.folderPath))
            .map(entry => ({
                address: entry.address,
                method: entry.request.Verb,
                url: entry.request.URL,
                ...(entry.id ? { id: entry.id } : {}),
            }));

        if (this.values.json) {
            this.io.out(output.json({ collection: collection.Name, requests }));
            return 0;
        }
        if (!requests.length) {
            this.io.out('No requests.\n');
            return 0;
        }
        const methodWidth = Math.max(...requests.map(r => r.method.length));
        const addressWidth = Math.max(...requests.map(r => r.address.length));
        this.io.out(output.text(requests.map(r => `${r.method.padEnd(methodWidth)}  ${r.address.padEnd(addressWidth)}  ${r.url}`).join('\n')) + '\n');
        return 0;
    }
    //#endregion

    //#region public
    public readonly help = REQUESTS_HELP;
    //#endregion
}
