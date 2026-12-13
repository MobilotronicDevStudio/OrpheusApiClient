import { reactive } from 'vue';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import type { ApiRequestScript } from '@shared/models/api/apiRequestScript';
import type { ApiHttpVerb } from '@shared/models/api/apiHttpVerb';
import { ApiBodyType } from '@shared/models/api/apiBodyType';
import { ApiRequestCommon } from '@shared/models/api/apiRequestCommon';
import { InheritAuthConfig, OAuth2AuthConfig, authConfigFromObject, type AuthConfig } from '@shared/authentication/authConfig';
import { normalizeVariableName } from '@shared/api/variableScopes';
import { Dictionary } from '@shared/common/dictionary';
import type { KeyValueRow } from '../components/KeyValueEditor.vue';
import { VersionList, type VersionSet } from './versionList';

export type ScriptVersion = Required<ApiRequestScript>;

export interface BodyVersion {
    name: string;
    bodyType: ApiBodyType;
    rawContent: string;
    formData: KeyValueRow[];
}

/** A request as its tab edits it. Edits reach the request only on save or send. */
export interface RequestForm {
    verb: ApiHttpVerb;
    url: string;
    verifySSL: boolean;
    timeoutMs: number;
    maxResponseMB: number;
    variables: KeyValueRow[];
    queryParams: KeyValueRow[];
    /**
     * The request's own auth configuration.
     *
     * Held as a live AuthConfig rather than flattened fields so the shared
     * AuthEditor can drive requests, folders, and collections identically.
     */
    auth: AuthConfig;
    headers: KeyValueRow[];
    body: VersionSet<BodyVersion>;
    /** Script versions, each a pre-request and post-request script pair. Never empty. */
    scripts: VersionSet<ScriptVersion>;
}

export interface RequestFormMapperOptions {
    /** The name a request's only body takes when it was saved before versions existed. */
    defaultBodyName: () => string;
    newVersionName: () => string;
}

/**
 * Turns a request into the form its tab edits, and the edited form back into
 * the request. Also holds the rules for editing the form's body and script
 * versions.
 */
export class RequestFormMapper {
    //#region private
    private readonly options: RequestFormMapperOptions;

    private static toRows(dictionary: Dictionary<string, any>): KeyValueRow[] {
        return dictionary.entries().map(([key, value]) => ({ key, value: String(value ?? '') }));
    }

    /** Rows with a key, as a dictionary. Rows still being typed without one are dropped. */
    private static toDictionary<V>(rows: KeyValueRow[]): Dictionary<string, V> {
        const dictionary = new Dictionary<string, V>();
        for (const row of rows) {
            if (row.key.trim()) dictionary.set(row.key, row.value as unknown as V);
        }
        return dictionary;
    }

    private static isForm(bodyType: ApiBodyType): boolean {
        return bodyType === ApiBodyType.FORM_URLENCODED || bodyType === ApiBodyType.FORM_DATA;
    }

    private static isText(bodyType: ApiBodyType): boolean {
        return bodyType === ApiBodyType.RAW || bodyType === ApiBodyType.JSON || bodyType === ApiBodyType.XML;
    }

    /**
     * Deep-copies an auth configuration.
     *
     * The form edits its own copy, so an abandoned change never reaches the
     * saved request. Round-tripping through the deserializer rebuilds real
     * class instances: a structural clone would lose the ValueOrVariable
     * methods the runner calls.
     */
    private static cloneAuth(auth: AuthConfig): AuthConfig {
        return authConfigFromObject(JSON.parse(JSON.stringify(auth ?? new InheritAuthConfig())), new InheritAuthConfig());
    }

    /**
     * Keeps the OAuth token the request already holds when its settings are
     * unchanged.
     *
     * The token is cached on `request.Auth`, which is rebuilt from the form on
     * every send. Without this, each send would run the grant again, opening a
     * sign-in window every time for the interactive grants. Changed settings
     * (a different client or scope) drop the token so it cannot be misused.
     */
    private static withCarriedOAuthToken(previous: AuthConfig | undefined, next: AuthConfig): AuthConfig {
        if (!(next instanceof OAuth2AuthConfig)) return next;
        const settings = (auth: OAuth2AuthConfig) => JSON.stringify({ ...auth, token: undefined });
        next.token = previous instanceof OAuth2AuthConfig && previous.token && settings(previous) === settings(next)
            ? previous.token
            : undefined;
        return next;
    }

    private static readBodyVersion(entry: any): Omit<BodyVersion, 'name'> {
        const version: Omit<BodyVersion, 'name'> = { bodyType: ApiBodyType.NONE, rawContent: '', formData: [] };
        if (!entry || typeof entry !== 'object') return version;

        // Unwrap the {items: {...}} shape of a deserialized Dictionary.
        const unwrapped = (entry.items && typeof entry.items === 'object' && !entry.type && !entry.get) ? entry.items : entry;
        version.bodyType = (unwrapped.type as ApiBodyType) ?? (unwrapped.get?.('type') as ApiBodyType) ?? ApiBodyType.NONE;
        const content = unwrapped.content ?? unwrapped.get?.('content');

        if (RequestFormMapper.isForm(version.bodyType)) {
            if (content instanceof Dictionary) {
                version.formData = RequestFormMapper.toRows(content);
            } else if (content && typeof content === 'object' && content.items) {
                version.formData = Object.entries(content.items).map(([key, value]) => ({ key, value: String(value ?? '') }));
            }
        } else if (RequestFormMapper.isText(version.bodyType)) {
            version.rawContent = typeof content === 'string' ? content : '';
        }
        return version;
    }

    /**
     * The request's body versions, and the one to show: the one it was saved
     * with, else the first.
     */
    private bodyFrom(request: ApiRequest): VersionSet<BodyVersion> {
        const body = request.Body;
        if (!body) return { versions: [], selected: '' };

        if (ApiRequestCommon.isLegacyFlatBody(body)) {
            const name = this.options.defaultBodyName();
            const version = RequestFormMapper.readBodyVersion({ type: body.get('type'), content: body.get('content') });
            return { versions: [{ name, ...version }], selected: name };
        }

        const versions = body.entries().map(([name, entry]) => ({ name, ...RequestFormMapper.readBodyVersion(entry) }));
        const saved = request.SelectedBodyVersion;
        const selected = saved && versions.some(v => v.name === saved) ? saved : versions[0]?.name ?? '';
        return { versions, selected };
    }

    private scriptsFrom(request: ApiRequest): VersionSet<ScriptVersion> {
        const saved = (request.Script?.entries() ?? []).map(([name, v]) => ({
            name,
            preRequestScript: v.preRequestScript ?? '',
            postRequestScript: v.postRequestScript ?? ''
        }));
        const versions = saved.length ? saved : [{ name: 'Default', preRequestScript: '', postRequestScript: '' }];
        const selected = versions.some(v => v.name === request.SelectedScriptVersion) ? request.SelectedScriptVersion : versions[0].name;
        return { versions, selected };
    }

    private static toBody(versions: BodyVersion[]): Dictionary<string, any> | undefined {
        if (versions.length === 0) return undefined;

        const body = new Dictionary<string, any>();
        for (const version of versions) {
            const entry = new Dictionary<string, any>();
            entry.set('type', version.bodyType);
            if (RequestFormMapper.isForm(version.bodyType)) {
                entry.set('content', RequestFormMapper.toDictionary<string>(version.formData));
            } else if (RequestFormMapper.isText(version.bodyType)) {
                entry.set('content', version.rawContent);
            }
            body.set(version.name, entry);
        }
        return body;
    }
    //#endregion

    //#region constructor
    constructor(options: RequestFormMapperOptions) {
        this.options = options;
        this.bodyVersions = new VersionList<BodyVersion>({
            keepOne: false,
            newName: options.newVersionName,
            create: name => ({ name, bodyType: ApiBodyType.NONE, rawContent: '', formData: [] })
        });
        // A new script version starts as a copy of the current one, so a variant is one edit away.
        this.scriptVersions = new VersionList<ScriptVersion>({
            keepOne: true,
            newName: options.newVersionName,
            create: (name, current) => ({ name, preRequestScript: current?.preRequestScript ?? '', postRequestScript: current?.postRequestScript ?? '' })
        });
    }
    //#endregion

    //#region public
    public readonly bodyVersions: VersionList<BodyVersion>;

    public readonly scriptVersions: VersionList<ScriptVersion>;

    /**
     * The form for editing a request. It holds copies, so edits do not reach
     * the request until they are applied.
     */
    public toForm(request: ApiRequest): RequestForm {
        return reactive({
            verb: request.Verb,
            url: request.URL,
            verifySSL: request.VerifySSL !== false,
            timeoutMs: request.TimeoutMs ?? 0,
            maxResponseMB: request.MaxResponseMB ?? 0,
            variables: RequestFormMapper.toRows(request.Variables),
            queryParams: RequestFormMapper.toRows(request.QueryParams),
            auth: RequestFormMapper.cloneAuth(request.Auth),
            headers: RequestFormMapper.toRows(request.Headers),
            body: this.bodyFrom(request),
            scripts: this.scriptsFrom(request)
        });
    }

    public apply(form: RequestForm, request: ApiRequest): void {
        request.URL = form.url;
        request.Verb = form.verb;
        request.VerifySSL = form.verifySSL;
        request.TimeoutMs = form.timeoutMs;
        request.MaxResponseMB = form.maxResponseMB ?? 0;
        request.Variables = RequestFormMapper.toDictionary<any>(form.variables.map(row => ({ ...row, key: normalizeVariableName(row.key) })));
        request.QueryParams = RequestFormMapper.toDictionary<string>(form.queryParams);
        request.Auth = RequestFormMapper.withCarriedOAuthToken(request.Auth, RequestFormMapper.cloneAuth(form.auth));
        request.Headers = RequestFormMapper.toDictionary<string>(form.headers);

        const body = this.bodyVersions.saved(form.body);
        request.Body = RequestFormMapper.toBody(body.versions);
        // Without this the runner cannot tell which body version to send.
        request.SelectedBodyVersion = body.selected;

        const scripts = this.scriptVersions.saved(form.scripts);
        request.Script = new Dictionary<string, ApiRequestScript>();
        scripts.versions.forEach(v => request.Script!.set(v.name, v));
        request.SelectedScriptVersion = scripts.selected;
    }
    //#endregion
}
