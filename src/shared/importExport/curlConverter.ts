/**
 * Parses raw cURL command(s) and returns an ApiCollection.
 * Supports a subset of common cURL flags:
 *   -X / --request   HTTP method
 *   -H / --header    request header
 *   -d / --data / --data-raw / --data-ascii / --data-binary  request body
 *   -u / --user      basic auth (user:password)
 *   -G / --get       force GET (query params appended)
 *   --url            explicit URL argument
 *   --compressed, -s, -v, -L, -f, -k / --insecure  (silently ignored)
 */

import { ApiCollection } from '../models/api/apiCollection';
import { ApiRequest } from '../models/api/apiRequest';
import { ApiHttpVerb } from '../models/api/apiHttpVerb';
import { ImportedBody } from './importedBody';
import {
    NoneAuthConfig,
    BasicAuthConfig,
    BearerAuthConfig,
} from '../authentication/authConfig';
import { ValueOrVariable } from '../common/valueOrVariable';
import { ConverterCommon } from './converterCommon';

const IGNORED_FLAGS = new Set([
    '--compressed', '-s', '-v', '-L', '-f', '-k', '--insecure',
]);

const DATA_FLAGS = new Set(['-d', '--data', '--data-raw', '--data-ascii', '--data-binary']);

interface CurlCommandOptions {
    /** The command's tokens, `curl` first. */
    tokens: string[];
}

class CurlCommand {
    //#region private
    private readonly tokens: string[];
    private readonly request = new ApiRequest();
    private explicitMethod: string | undefined;
    private hasData = false;
    private forceGet = false;
    private readonly bodyParts: string[] = [];

    private initialize(): void {
        this.request.Name = 'Imported Request';
        this.request.Auth = new NoneAuthConfig();
    }

    private readFlags(): void {
        // Token 0 is 'curl'.
        for (let i = 1; i < this.tokens.length; i++) {
            i = this.readFlag(i);
        }
    }

    /** Reads the flag at an index, and returns the index of the last token it used. */
    private readFlag(i: number): number {
        const tok = this.tokens[i];

        if (tok === '-X' || tok === '--request') {
            this.explicitMethod = this.tokens[++i];
        } else if (tok === '--url') {
            this.request.URL = this.tokens[++i];
        } else if (tok === '-H' || tok === '--header') {
            this.readHeader(this.tokens[++i]);
        } else if (DATA_FLAGS.has(tok)) {
            this.bodyParts.push(this.tokens[++i]);
            this.hasData = true;
        } else if (tok === '-u' || tok === '--user') {
            this.readUser(this.tokens[++i]);
        } else if (tok === '-G' || tok === '--get') {
            this.forceGet = true;
        } else if (IGNORED_FLAGS.has(tok)) {
            // nothing to read
        } else if (!tok.startsWith('-')) {
            // positional: the URL, unless one was given already
            if (!this.request.URL) this.request.URL = tok;
        } else if (tok.startsWith('--') && i + 1 < this.tokens.length && !this.tokens[i + 1].startsWith('-')) {
            // an unknown long option is assumed to take a value, which is skipped
            i++;
        }

        return i;
    }

    private readHeader(header: string): void {
        const colonIdx = header.indexOf(':');
        if (colonIdx <= 0) return;

        const key = header.slice(0, colonIdx).trim();
        const value = header.slice(colonIdx + 1).trim();
        if (key.toLowerCase() === 'authorization' && this.readAuthorization(value)) return;
        this.request.Headers.set(key, value);
    }

    /** Turns a Bearer or Basic Authorization header into the request's auth. Returns false to keep it as a header. */
    private readAuthorization(value: string): boolean {
        if (value.toLowerCase().startsWith('bearer ')) {
            this.request.Auth = new BearerAuthConfig(ValueOrVariable.fromValue(value.slice(7).trim()));
            return true;
        }
        if (!value.toLowerCase().startsWith('basic ')) return false;

        let decoded: string;
        try {
            decoded = atob(value.slice(6).trim());
        } catch {
            return false;
        }
        // A Basic header that decodes without a colon is dropped, as before.
        const sepIdx = decoded.indexOf(':');
        if (sepIdx >= 0) this.setBasicAuth(decoded.slice(0, sepIdx), decoded.slice(sepIdx + 1));
        return true;
    }

    private readUser(credentials: string): void {
        const sepIdx = credentials.indexOf(':');
        if (sepIdx >= 0) this.setBasicAuth(credentials.slice(0, sepIdx), credentials.slice(sepIdx + 1));
    }

    private setBasicAuth(user: string, password: string): void {
        this.request.Auth = new BasicAuthConfig(ValueOrVariable.fromValue(user), ValueOrVariable.fromValue(password));
    }

    private chooseVerb(): void {
        if (this.explicitMethod) {
            this.request.Verb = ConverterCommon.parseVerb(this.explicitMethod);
        } else if (this.hasData && !this.forceGet) {
            this.request.Verb = ApiHttpVerb.POST;
        } else {
            this.request.Verb = ApiHttpVerb.GET;
        }
    }

    private moveQueryToParams(): void {
        let url: URL;
        try {
            url = new URL(this.request.URL);
        } catch {
            return; // not a full URL (e.g. relative): kept as written
        }
        url.searchParams.forEach((value, key) => this.request.QueryParams.set(key, value));
        this.request.URL = `${url.origin}${url.pathname}${url.hash}`;
    }

    private attachBody(): void {
        if (this.bodyParts.length === 0) return;
        this.request.Body = ImportedBody.create(this.bodyParts.join('&'));
        this.request.SelectedBodyVersion = ImportedBody.VERSION_NAME;
    }

    /** Names the request after the last segment of its URL path. */
    private nameFromUrl(): void {
        if (!this.request.URL) return;
        try {
            const segments = new URL(this.request.URL).pathname.split('/').filter(Boolean);
            this.request.Name = segments.length > 0
                ? `${this.request.Verb} /${segments[segments.length - 1]}`
                : `${this.request.Verb} ${this.request.URL}`;
        } catch {
            this.request.Name = `${this.request.Verb} request`;
        }
    }
    //#endregion

    //#region constructor
    constructor(options: CurlCommandOptions) {
        this.tokens = options.tokens;
        this.initialize();
    }
    //#endregion

    //#region public
    public toRequest(): ApiRequest {
        this.readFlags();
        this.chooseVerb();
        this.moveQueryToParams();
        this.attachBody();
        this.nameFromUrl();
        return this.request;
    }
    //#endregion
}

export class CurlImporter {
    //#region private
    /**
     * Split a single-line (or continuation-joined) cURL command into tokens,
     * respecting single-quoted, double-quoted, and unquoted segments.
     */
    private static tokenise(line: string): string[] {
        const tokens: string[] = [];
        let i = 0;
        const len = line.length;

        while (i < len) {
            while (i < len && /\s/.test(line[i])) i++;
            if (i >= len) break;

            const ch = line[i];
            let token = '';

            if (ch === "'") {
                // Single-quoted: take everything until closing '
                i++;
                while (i < len && line[i] !== "'") {
                    token += line[i++];
                }
                i++; // skip closing '
            } else if (ch === '"') {
                // Double-quoted: handle basic escape sequences
                i++;
                while (i < len && line[i] !== '"') {
                    if (line[i] === '\\' && i + 1 < len) {
                        i++;
                        const esc = line[i];
                        if (esc === 'n') token += '\n';
                        else if (esc === 't') token += '\t';
                        else if (esc === 'r') token += '\r';
                        else token += esc;
                    } else {
                        token += line[i];
                    }
                    i++;
                }
                i++; // skip closing "
            } else {
                // Unquoted: read until whitespace
                while (i < len && !/\s/.test(line[i])) {
                    token += line[i++];
                }
            }

            if (token !== '') tokens.push(token);
        }

        return tokens;
    }

    private static parseCommand(rawCommand: string): ApiRequest | null {
        // Join continuation lines (trailing \)
        const joined = rawCommand.replace(/\\\s*\n\s*/g, ' ').trim();
        if (!joined.toLowerCase().startsWith('curl')) return null;

        const tokens = CurlImporter.tokenise(joined);
        if (tokens.length === 0) return null;

        return new CurlCommand({ tokens }).toRequest();
    }

    /**
     * Splits text into commands: a new command starts on each line beginning
     * with `curl`, and other lines continue the one before.
     */
    private static splitCommands(text: string): string[] {
        const commands: string[] = [];
        let current = '';

        for (const line of text.split('\n')) {
            const trimmed = line.trim().toLowerCase();
            if (trimmed.startsWith('curl ') || trimmed === 'curl') {
                if (current.trim()) commands.push(current.trim());
                current = line;
            } else {
                current += '\n' + line;
            }
        }
        if (current.trim()) commands.push(current.trim());

        return commands;
    }
    //#endregion

    //#region public
    /**
     * Parse one or more cURL commands and return an ApiCollection.
     * Throws if no valid cURL command could be parsed.
     *
     * @throws {Error} Thrown when no valid cURL command is found.
     */
    public static importCollection(text: string): ApiCollection {
        const collection = new ApiCollection('Imported from cURL', '');
        for (const command of CurlImporter.splitCommands(text)) {
            const request = CurlImporter.parseCommand(command);
            if (request) collection.Requests.push(request);
        }

        if (collection.Requests.length === 0) {
            throw new Error('No valid cURL commands found');
        }

        return collection;
    }
    //#endregion
}
