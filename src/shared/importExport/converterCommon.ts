import { load as yamlLoad } from 'js-yaml';
import { ApiHttpVerb } from '../models/api/apiHttpVerb';

const VERBS: Record<string, ApiHttpVerb> = {
    GET: ApiHttpVerb.GET,
    POST: ApiHttpVerb.POST,
    PUT: ApiHttpVerb.PUT,
    DELETE: ApiHttpVerb.DELETE,
    PATCH: ApiHttpVerb.PATCH,
    HEAD: ApiHttpVerb.HEAD,
    OPTIONS: ApiHttpVerb.OPTIONS,
};

export class ConverterCommon {
    /**
     * Parses a document written as JSON or YAML.
     *
     * @throws When the text is neither valid JSON nor valid YAML.
     */
    public static parseDocument(text: string): any {
        const trimmed = text.trimStart();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) return JSON.parse(text);
        return yamlLoad(text);
    }

    public static parseVerb(method: string | undefined): ApiHttpVerb {
        return VERBS[(method ?? 'GET').toUpperCase()] ?? ApiHttpVerb.GET;
    }
}
