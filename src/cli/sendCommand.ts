/**
 * `orpheus send`: sends one saved request, as the app's Send button does, and
 * prints the response with secrets hidden. The exit code is 0 when the
 * request succeeded and its tests passed, 1 otherwise.
 */

import { NodeHttpExecutor } from '../backend/api/nodeHttpExecutor';
import { OAuth2Tokens } from '../backend/api/oauth2Tokens';
import { ApiRequestRunner } from '../shared/api/apiRequestRunner';
import { CachingOAuth2Provider } from '../shared/api/cachingOAuth2Provider';
import { CookieJar } from '../shared/api/cookieJar';
import type { ShapedResponse } from '../shared/assistant/responseShaper';
import { ApiEnvironment } from '../shared/models/api/apiEnvironment';
import { ApiRequest } from '../shared/models/api/apiRequest';
import { CollectionTreeCommon } from '../shared/models/api/collectionTreeCommon';
import { AgentOutput } from './agentOutput';
import { CliCommand } from './cliCommand';
import { CliError, CliFiles } from './cliFiles';
import { CliInputs } from './cliInputs';
import { RequestLookup } from './requestLookup';

export const SEND_HELP = `Usage: orpheus send <collection> <request> [options]

Sends one saved request, as the app's Send button does: with the auth it
inherits from its folders and collection, its pre-request and test scripts,
and cookies. Name the request by its address from "orpheus requests", or its
id when shown. Exits with 0 when the request succeeded and its tests passed,
1 when not, 2 on a usage error.

Secret values are hidden in what is printed: variables the environment marks
secret or whose name says credential (token, password, key and the like),
--env-var ones included, auth credentials, and values a script marks
secret. A body too large to print whole is shortened; pass
--save-bodies to write it to a file.

Options:
${CliInputs.HELP}
      --body-version <name>       Send this body version instead of the selected one
      --script-version <name>     Run this script version instead of the selected one
  -k, --insecure                  Don't verify TLS certificates
${AgentOutput.BODIES_HELP}
      --json                      Print the response as JSON
  -h, --help                      Show this help

Only OAuth 2.0 grants that need no browser sign-in work here.
`;

const OPTIONS = {
    ...CliInputs.OPTIONS,
    'body-version': { type: 'string' },
    'script-version': { type: 'string' },
    insecure: { type: 'boolean', short: 'k' },
    'save-bodies': { type: 'string' },
    json: { type: 'boolean' },
} as const;

export class SendCommand extends CliCommand<typeof OPTIONS> {
    //#region private
    /** A copy of the request with another body or script version picked, so the file's own choice is untouched. */
    private static versionToSend(request: ApiRequest, bodyVersion: string | undefined, scriptVersion: string | undefined): ApiRequest {
        let toSend = request;
        const copy = () => (toSend === request ? ApiRequest.fromJSON(request.toJSONString()) : toSend);
        if (bodyVersion !== undefined && bodyVersion !== request.SelectedBodyVersion) {
            if (!request.Body?.has(bodyVersion)) {
                throw new CliError(`The request has no body version "${bodyVersion}". Versions: ${request.Body?.keys().join(', ') || 'none'}.`);
            }
            toSend = copy();
            toSend.SelectedBodyVersion = bodyVersion;
        }
        if (scriptVersion !== undefined && scriptVersion !== request.SelectedScriptVersion) {
            if (!request.Script?.has(scriptVersion)) {
                throw new CliError(`The request has no script version "${scriptVersion}". Versions: ${request.Script?.keys().join(', ') || 'none'}.`);
            }
            toSend = copy();
            toSend.SelectedScriptVersion = scriptVersion;
        }
        return toSend;
    }

    private print(shaped: Omit<ShapedResponse, 'body'> & { body?: unknown }, output: AgentOutput): void {
        const lines: string[] = [];
        const duration = shaped.durationMs !== undefined ? `  ${shaped.durationMs} ms` : '';
        lines.push(`${shaped.status} ${shaped.statusText}${duration}`.trim());
        if (shaped.error) lines.push(`Error: ${shaped.error}`);
        if (shaped.scriptError) lines.push(`Script error: ${shaped.scriptError}`);
        for (const test of shaped.tests ?? []) lines.push(`${test.passed ? 'pass' : 'FAIL'}  ${test.name}${test.error ? ` (${test.error})` : ''}`);
        for (const line of shaped.scriptLogs ?? []) lines.push(`log: ${line}`);

        const body = shaped.body as Record<string, unknown> | undefined;
        if (body) {
            lines.push('');
            if ('content' in body) {
                lines.push(typeof body.content === 'string' ? body.content : JSON.stringify(body.content, null, 2));
            } else if (body.savedTo) {
                lines.push(`(${body.bytes ?? 'A large'} bytes of ${body.kind}, written to ${String(body.savedTo)})`);
            } else if (body.kind === 'binary') {
                lines.push(`(${body.bytes ?? 'some'} bytes of binary content${body.contentType ? `, ${String(body.contentType)}` : ''})`);
            } else {
                lines.push(`(${body.bytes ?? 'A large'} bytes of ${body.kind}, too large to print. Pass --save-bodies <folder> to write it to a file. Its start:)`);
                lines.push(typeof body.preview === 'string' ? body.preview : JSON.stringify(body.preview, null, 2));
            }
        }
        this.io.out(`${output.text(lines.join('\n'))}\n`);
    }
    //#endregion

    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        if (this.positionals.length !== 2) throw new CliError('Give a collection file and a request.');

        const { collection, storedIds } = CliFiles.loadCollectionWithIds(this.resolve(this.positionals[0]));
        const found = new RequestLookup(collection, storedIds).find(this.positionals[1]);
        const inputs = CliInputs.load(this.values, file => this.resolve(file));
        // Something for a script's orpheus.environment.set to land in: a value it marks
        // secret is only known, and so hidden, once it is stored somewhere.
        inputs.environment ??= new ApiEnvironment('cli', 'Command line');
        const toSend = SendCommand.versionToSend(found.request, this.values['body-version'], this.values['script-version']);
        if (this.values.insecure) toSend.VerifySSL = false;

        const cookieJar = new CookieJar();
        const sources = { collection, ...inputs, cookieJar };
        // A script may replace a secret; its old value can still be in the response.
        const before = AgentOutput.secretsOf(sources);

        const requests = new NodeHttpExecutor();
        const tokens = new OAuth2Tokens();
        let response;
        try {
            response = await new ApiRequestRunner(requests, this.io.scripts).run(toSend, inputs.environment, {
                collection,
                folderPath: CollectionTreeCommon.foldersAbove(collection, found.request),
                globals: inputs.globals.Variables,
                // There is no window here, so only grants without a browser sign-in work.
                oauth: new CachingOAuth2Provider((config, previous) => tokens.obtain(config, previous)),
                cookieJar,
            });
        } finally {
            requests.destroy();
            tokens.destroy();
        }

        AgentOutput.markScriptSecrets(response.secretVariables, sources);
        const output = new AgentOutput(AgentOutput.sanitizerFor(sources, before), this.values['save-bodies'] ? this.resolve(this.values['save-bodies']) : undefined);
        const shaped = output.response(response, found.address);
        if (this.values.json) this.io.out(output.json({ request: found.address, ...shaped }));
        else this.print(shaped, output);
        return shaped.ok ? 0 : 1;
    }
    //#endregion

    //#region public
    public readonly help = SEND_HELP;
    //#endregion
}
