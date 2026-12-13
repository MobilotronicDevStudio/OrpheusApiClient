/**
 * `orpheus show`: one request as saved, in the form the in-app assistant's
 * get_request shows its model, with secrets hidden.
 */

import { ModelViews } from '../backend/assistant/tools/modelViews';
import { AgentOutput } from './agentOutput';
import { CliError, CliFiles } from './cliFiles';
import { CliInputs } from './cliInputs';
import { RequestLookup } from './requestLookup';
import { CliCommand } from './cliCommand';

export const SHOW_HELP = `Usage: orpheus show <collection> <request> [options]

Shows how a request is saved, as JSON: method, URL, headers, query, how it
authenticates, its body versions and selected body, and its scripts. Name the
request by its address from "orpheus requests", or its id when shown.

Secret values are hidden: secret and sensitively named variables, auth
credentials and credential headers. Give the environment and globals a
request uses, so their secrets are hidden too.

Options:
${CliInputs.HELP}
      --script-version <name>     Show this script version instead of the selected one
      --json                      Accepted for consistency; the output is always JSON
  -h, --help                      Show this help
`;

const OPTIONS = { ...CliInputs.OPTIONS, 'script-version': { type: 'string' }, json: { type: 'boolean' } } as const;

export class ShowCommand extends CliCommand<typeof OPTIONS> {
    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        if (this.positionals.length !== 2) throw new CliError('Give a collection file and a request.');

        const { collection, storedIds } = CliFiles.loadCollectionWithIds(this.resolve(this.positionals[0]));
        const found = new RequestLookup(collection, storedIds).find(this.positionals[1]);
        const inputs = CliInputs.load(this.values, file => this.resolve(file));

        const request = found.request;
        // As saved, before another script version is picked to show.
        const stored = request.toJSON();
        const version = this.values['script-version'];
        if (version !== undefined) {
            if (!request.Script?.has(version)) {
                throw new CliError(`The request has no script version "${version}". Versions: ${request.Script?.keys().join(', ') || 'none'}.`);
            }
            request.SelectedScriptVersion = version;
        }

        const sanitizer = AgentOutput.sanitizerFor({ collection, ...inputs });
        const output = new AgentOutput(sanitizer);
        const view = ModelViews.request(request, sanitizer, stored) as Record<string, unknown>;
        this.io.out(output.json({ address: found.address, ...(found.id ? { id: found.id } : {}), ...view }));
        return 0;
    }
    //#endregion

    //#region public
    public readonly help = SHOW_HELP;
    //#endregion
}
