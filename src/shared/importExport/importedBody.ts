/**
 * Shared helper for turning an imported raw body string into the versioned
 * body structure the app stores.
 *
 * Importers previously wrote the literal string `'raw'` as the body type,
 * which never matched {@link ApiBodyType.RAW} (`'Raw'`). The editor then failed
 * to recognise the version, showed an empty body, and persisted that emptiness
 * on the next save, so imported payloads silently disappeared.
 */

import { Dictionary } from '../common/dictionary';
import { ApiBodyType } from '../models/api/apiBodyType';

export class ImportedBody {
    //#region public
    public static readonly VERSION_NAME = 'default';

    /**
     * Guesses the body type from the payload itself so imported requests land in
     * the right editor with syntax highlighting.
     */
    public static detectType(content: string): ApiBodyType {
        const trimmed = content.trim();
        if (!trimmed) return ApiBodyType.RAW;

        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                JSON.parse(trimmed);
                return ApiBodyType.JSON;
            } catch {
                // Not valid JSON: fall through to the other checks.
            }
        }

        if (trimmed.startsWith('<')) return ApiBodyType.XML;

        return ApiBodyType.RAW;
    }

    public static create(content: string, type?: ApiBodyType): Dictionary<string, any> {
        const versionDict = new Dictionary<string, any>();
        versionDict.set('type', type ?? ImportedBody.detectType(content));
        versionDict.set('content', content);

        const bodyDict = new Dictionary<string, any>();
        bodyDict.set(ImportedBody.VERSION_NAME, versionDict);
        return bodyDict;
    }
    //#endregion
}
