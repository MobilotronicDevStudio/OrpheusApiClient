/**
 * Turns a resolved request into a runnable snippet in one of several languages.
 *
 * Input is the *resolved* request (the same URL, headers, and body the runner
 * would actually send), so a generated snippet reproduces what Orpheus does,
 * variables and inherited auth included, rather than echoing the unresolved
 * template back at the user.
 */

export interface SnippetRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
}

export type SnippetTarget =
    | 'curl'
    | 'javascript-fetch'
    | 'javascript-axios'
    | 'python-requests'
    | 'csharp-httpclient'
    | 'go-nethttp'
    | 'ruby-nethttp';

export interface SnippetTargetInfo {
    id: SnippetTarget;
    label: string;
    /** Language id understood by highlight.js. */
    language: string;
}

/** Every supported target, in the order the picker shows them. */
export const SNIPPET_TARGETS: SnippetTargetInfo[] = [
    { id: 'curl', label: 'cURL', language: 'bash' },
    { id: 'javascript-fetch', label: 'JavaScript — fetch', language: 'javascript' },
    { id: 'javascript-axios', label: 'JavaScript — axios', language: 'javascript' },
    { id: 'python-requests', label: 'Python — requests', language: 'python' },
    { id: 'csharp-httpclient', label: 'C# — HttpClient', language: 'csharp' },
    { id: 'go-nethttp', label: 'Go — net/http', language: 'go' },
    { id: 'ruby-nethttp', label: 'Ruby — Net::HTTP', language: 'ruby' },
];

/** Header entries with blank names dropped, in a stable order. */
function headerEntries(request: SnippetRequest): [string, string][] {
    return Object.entries(request.headers ?? {}).filter(([name]) => name.trim() !== '');
}

function hasBody(request: SnippetRequest): boolean {
    return typeof request.body === 'string' && request.body.length > 0;
}

function shellQuote(value: string): string {
    // A single quote cannot appear inside single quotes, so close, escape, reopen.
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

function jsonQuote(value: string): string {
    return JSON.stringify(value);
}

function indent(text: string, spaces: number): string {
    const pad = ' '.repeat(spaces);
    return text.split('\n').map(line => (line ? pad + line : line)).join('\n');
}

function toCurl(request: SnippetRequest): string {
    const parts = [`curl --request ${request.method} \\`, `  --url ${shellQuote(request.url)}`];

    for (const [name, value] of headerEntries(request)) {
        parts[parts.length - 1] += ' \\';
        parts.push(`  --header ${shellQuote(`${name}: ${value}`)}`);
    }

    if (hasBody(request)) {
        parts[parts.length - 1] += ' \\';
        parts.push(`  --data ${shellQuote(request.body!)}`);
    }

    return parts.join('\n');
}

function toFetch(request: SnippetRequest): string {
    const options: string[] = [`method: ${jsonQuote(request.method)}`];

    const headers = headerEntries(request);
    if (headers.length > 0) {
        const entries = headers.map(([name, value]) => `    ${jsonQuote(name)}: ${jsonQuote(value)}`);
        options.push(`headers: {\n${entries.join(',\n')}\n  }`);
    }

    if (hasBody(request)) {
        options.push(`body: ${jsonQuote(request.body!)}`);
    }

    return `const response = await fetch(${jsonQuote(request.url)}, {
  ${options.join(',\n  ')}
});

const data = await response.text();
console.log(response.status, data);`;
}

/** axios, using the config-object form so every field is explicit. */
function toAxios(request: SnippetRequest): string {
    const config: string[] = [
        `method: ${jsonQuote(request.method.toLowerCase())}`,
        `url: ${jsonQuote(request.url)}`,
    ];

    const headers = headerEntries(request);
    if (headers.length > 0) {
        const entries = headers.map(([name, value]) => `    ${jsonQuote(name)}: ${jsonQuote(value)}`);
        config.push(`headers: {\n${entries.join(',\n')}\n  }`);
    }

    if (hasBody(request)) {
        config.push(`data: ${jsonQuote(request.body!)}`);
    }

    return `import axios from 'axios';

const response = await axios({
  ${config.join(',\n  ')}
});

console.log(response.status, response.data);`;
}

function toPythonRequests(request: SnippetRequest): string {
    const lines = ['import requests', '', `url = ${jsonQuote(request.url)}`];

    const headers = headerEntries(request);
    if (headers.length > 0) {
        const entries = headers.map(([name, value]) => `    ${jsonQuote(name)}: ${jsonQuote(value)},`);
        lines.push('', `headers = {\n${entries.join('\n')}\n}`);
    }

    if (hasBody(request)) {
        lines.push('', `payload = ${jsonQuote(request.body!)}`);
    }

    const args = ['url'];
    if (headers.length > 0) args.push('headers=headers');
    if (hasBody(request)) args.push('data=payload');

    lines.push(
        '',
        `response = requests.request(${jsonQuote(request.method)}, ${args.join(', ')})`,
        '',
        'print(response.status_code)',
        'print(response.text)',
    );

    return lines.join('\n');
}

/**
 * C# `HttpClient`.
 *
 * Content headers have to go on `HttpContent` rather than the request, so
 * `Content-Type` is pulled out and used to build the content object instead of
 * being added alongside the other headers; adding it to `request.Headers`
 * throws at runtime.
 */
function toCSharp(request: SnippetRequest): string {
    const headers = headerEntries(request);
    const contentType = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1];
    const plainHeaders = headers.filter(([name]) => name.toLowerCase() !== 'content-type');

    const lines = [
        'using var client = new HttpClient();',
        '',
        `using var request = new HttpRequestMessage(new HttpMethod(${jsonQuote(request.method)}), ${jsonQuote(request.url)});`,
    ];

    for (const [name, value] of plainHeaders) {
        lines.push(`request.Headers.TryAddWithoutValidation(${jsonQuote(name)}, ${jsonQuote(value)});`);
    }

    if (hasBody(request)) {
        const mediaType = contentType ? contentType.split(';')[0].trim() : 'application/json';
        lines.push(
            '',
            `request.Content = new StringContent(${jsonQuote(request.body!)}, Encoding.UTF8, ${jsonQuote(mediaType)});`,
        );
    }

    lines.push(
        '',
        'using var response = await client.SendAsync(request);',
        'var body = await response.Content.ReadAsStringAsync();',
        '',
        'Console.WriteLine((int)response.StatusCode);',
        'Console.WriteLine(body);',
    );

    return lines.join('\n');
}

function toGo(request: SnippetRequest): string {
    const imports = ['"fmt"', '"io"', '"net/http"'];
    if (hasBody(request)) imports.unshift('"strings"');

    const bodyArg = hasBody(request) ? `strings.NewReader(${jsonQuote(request.body!)})` : 'nil';

    const lines = [
        'package main',
        '',
        `import (\n${imports.map(i => `\t${i}`).join('\n')}\n)`,
        '',
        'func main() {',
        `\treq, err := http.NewRequest(${jsonQuote(request.method)}, ${jsonQuote(request.url)}, ${bodyArg})`,
        '\tif err != nil {',
        '\t\tpanic(err)',
        '\t}',
    ];

    for (const [name, value] of headerEntries(request)) {
        lines.push(`\treq.Header.Set(${jsonQuote(name)}, ${jsonQuote(value)})`);
    }

    lines.push(
        '',
        '\tresp, err := http.DefaultClient.Do(req)',
        '\tif err != nil {',
        '\t\tpanic(err)',
        '\t}',
        '\tdefer resp.Body.Close()',
        '',
        '\tbody, _ := io.ReadAll(resp.Body)',
        '\tfmt.Println(resp.StatusCode)',
        '\tfmt.Println(string(body))',
        '}',
    );

    return lines.join('\n');
}

function toRuby(request: SnippetRequest): string {
    const lines = [
        "require 'net/http'",
        "require 'uri'",
        '',
        `uri = URI(${jsonQuote(request.url)})`,
        '',
        'http = Net::HTTP.new(uri.host, uri.port)',
        "http.use_ssl = uri.scheme == 'https'",
        '',
        `request = Net::HTTPGenericRequest.new(${jsonQuote(request.method)}, ${hasBody(request) ? 'true' : 'false'}, true, uri)`,
    ];

    for (const [name, value] of headerEntries(request)) {
        lines.push(`request[${jsonQuote(name)}] = ${jsonQuote(value)}`);
    }

    if (hasBody(request)) {
        lines.push('', `request.body = ${jsonQuote(request.body!)}`);
    }

    lines.push('', 'response = http.request(request)', '', 'puts response.code', 'puts response.body');

    return lines.join('\n');
}

export function generateSnippet(request: SnippetRequest, target: SnippetTarget): string {
    switch (target) {
        case 'curl':
            return toCurl(request);
        case 'javascript-fetch':
            return toFetch(request);
        case 'javascript-axios':
            return toAxios(request);
        case 'python-requests':
            return toPythonRequests(request);
        case 'csharp-httpclient':
            return toCSharp(request);
        case 'go-nethttp':
            return toGo(request);
        case 'ruby-nethttp':
            return toRuby(request);
        default:
            return toCurl(request);
    }
}

// `indent` is exported for generators added later that need block nesting.
export { indent };
