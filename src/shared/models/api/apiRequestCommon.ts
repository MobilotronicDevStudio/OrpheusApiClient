import { Dictionary } from '../../common/dictionary';
import { ApiBodyType } from './apiBodyType';
import type { ApiRequest } from './apiRequest';

export interface BodyVersion {
    type: ApiBodyType;
    content: unknown;
}

/**
 * Reads the bodies a request carries.
 *
 * A request's `Body` holds named versions, each a `{ type, content }`
 * dictionary. Files written before versions existed hold one flat
 * `{ type, content }` instead, which still loads and still sends.
 */
export class ApiRequestCommon {
    //#region private
    /**
     * Importers historically wrote lowercase values (`'raw'`) that did not
     * match the enum (`'Raw'`), so matching is case-insensitive.
     */
    private static normalizeBodyType(raw: unknown): ApiBodyType {
        if (typeof raw !== 'string' || !raw) return ApiBodyType.NONE;
        const match = Object.values(ApiBodyType).find(v => v.toLowerCase() === raw.toLowerCase());
        return (match as ApiBodyType) ?? ApiBodyType.NONE;
    }

    private static itemsOf(value: object): any {
        const items = (value as any).items;
        return items && typeof items === 'object' ? items : value;
    }
    //#endregion

    //#region public
    /** Whether a body is the flat `{ type, content }` written before versions existed. */
    public static isLegacyFlatBody(body: Dictionary<string, any> | undefined): boolean {
        return !!body && body.size === 2 && body.has('type') && body.has('content');
    }

    /** The name of the body version a request sends: the selected one, else the first. */
    public static selectedBodyVersionName(request: ApiRequest): string | undefined {
        const body = request.Body;
        if (!body || ApiRequestCommon.isLegacyFlatBody(body)) return undefined;
        const names = body.keys();
        return request.SelectedBodyVersion && names.includes(request.SelectedBodyVersion)
            ? request.SelectedBodyVersion
            : names[0];
    }

    /**
     * The body version a request sends: the selected one, else the first. A
     * legacy flat body is its own single version.
     */
    public static selectedBody(request: ApiRequest): BodyVersion | null {
        const body = request.Body;
        if (!body) return null;
        if (ApiRequestCommon.isLegacyFlatBody(body)) {
            return { type: ApiRequestCommon.normalizeBodyType(body.get('type')), content: body.get('content') };
        }
        const name = ApiRequestCommon.selectedBodyVersionName(request);
        return name === undefined ? null : ApiRequestCommon.readBodyVersion(body.get(name));
    }

    /**
     * Reads a `{ type, content }` pair out of one body-version entry, in any
     * shape it takes: a live `Dictionary`, a deserialized `{ items }` object,
     * or a plain object.
     */
    public static readBodyVersion(entry: unknown): BodyVersion {
        if (!entry || typeof entry !== 'object') return { type: ApiBodyType.NONE, content: undefined };
        if (entry instanceof Dictionary) {
            return { type: ApiRequestCommon.normalizeBodyType(entry.get('type')), content: entry.get('content') };
        }
        const source = ApiRequestCommon.itemsOf(entry);
        return { type: ApiRequestCommon.normalizeBodyType(source.type), content: source.content };
    }

    /**
     * Reads a form body's content (`Dictionary`, `{ items }` or plain object)
     * as ordered key/value pairs.
     */
    public static readFormEntries(content: unknown): [string, string][] {
        if (!content || typeof content !== 'object') return [];
        if (content instanceof Dictionary) {
            return content.entries().map(([k, v]) => [k, String(v ?? '')] as [string, string]);
        }
        return Object.entries(ApiRequestCommon.itemsOf(content)).map(([k, v]) => [k, String(v ?? '')] as [string, string]);
    }
    //#endregion
}
