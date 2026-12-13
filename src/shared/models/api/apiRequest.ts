import { ApiHttpVerb } from "./apiHttpVerb";
import { Dictionary } from "../../common/dictionary";
import { AuthConfig, authConfigFromObject, InheritAuthConfig } from "../../authentication/authConfig";
import { ApiRequestScript } from "./apiRequestScript";
import { IdCommon } from "../../common/idCommon";

export class ApiRequest{
    //#region private
    private static readDictionary<T>(saved: any): Dictionary<string, T> {
        const dictionary = new Dictionary<string, T>();
        if (saved?.items) {
            Object.entries(saved.items).forEach(([key, value]) => dictionary.set(key, value as T));
        }
        return dictionary;
    }

    private static isSavedDictionary(value: unknown): boolean {
        return !!value && typeof value === 'object' && !!(value as any).items;
    }

    private static readScalars(request: ApiRequest, obj: any): void {
        if (IdCommon.isId(obj.Id)) request.Id = obj.Id;
        request.VerifySSL = obj.VerifySSL ?? true;
        request.TimeoutMs = typeof obj.TimeoutMs === 'number' ? obj.TimeoutMs : 0;
        request.MaxResponseMB = typeof obj.MaxResponseMB === 'number' && obj.MaxResponseMB > 0 ? obj.MaxResponseMB : 0;
        request.URL = obj.URL ?? '';
        request.Verb = obj.Verb ?? ApiHttpVerb.GET;
        request.Name = obj.Name ?? '';
        request.Description = obj.Description ?? '';
        request.AssistantEdited = obj.AssistantEdited === true;
    }

    /** Script versions with a name; the selected one, else the first. */
    private static readScripts(request: ApiRequest, obj: any): void {
        const versions = Array.isArray(obj.Script)
            ? (obj.Script as unknown[]).flatMap((v): ApiRequestScript[] => {
                const entry = v as Partial<ApiRequestScript> | null;
                return entry && typeof entry.name === 'string' && entry.name
                    ? [{ name: entry.name, preRequestScript: String(entry.preRequestScript ?? ''), postRequestScript: String(entry.postRequestScript ?? '') }]
                    : [];
            })
            : [];

        request.Script = new Dictionary<string, ApiRequestScript>();
        versions.forEach(version => {
            if (version.name) request.Script?.set(version.name, version);
        });
        request.SelectedScriptVersion = versions.length
            ? (typeof obj.SelectedScriptVersion === 'string' ? obj.SelectedScriptVersion : versions[0].name)
            : '';
    }

    private static readKeyValues(request: ApiRequest, obj: any): void {
        if (obj.Variables) request.Variables = ApiRequest.readDictionary<any>(obj.Variables);
        if (obj.Headers) request.Headers = ApiRequest.readDictionary<string>(obj.Headers);
        if (obj.QueryParams) request.QueryParams = ApiRequest.readDictionary<string>(obj.QueryParams);
    }

    /**
     * Restores the body's versions. Each version is a dictionary, and a form
     * version's content is a dictionary inside it. A legacy flat body is
     * restored as written.
     */
    private static readBody(request: ApiRequest, obj: any): void {
        if (obj.Body) {
            request.Body = new Dictionary<string, any>();
            Object.entries(obj.Body.items ?? {}).forEach(([name, version]) => {
                request.Body!.set(name, ApiRequest.isSavedDictionary(version) ? ApiRequest.readBodyVersion(version) : version);
            });
        }
        request.SelectedBodyVersion = obj.SelectedBodyVersion ?? '';
    }

    private static readBodyVersion(saved: any): Dictionary<string, any> {
        const version = new Dictionary<string, any>();
        Object.entries(saved.items).forEach(([key, value]) => {
            version.set(key, ApiRequest.isSavedDictionary(value) ? ApiRequest.readDictionary<any>(value) : value);
        });
        return version;
    }
    //#endregion

    //#region public
    /**
     * Stable identity within its collection, which execution plans refer to.
     * Requests saved before it existed get one on load.
     */
    public Id: string = IdCommon.newId();
    public VerifySSL: boolean = true;
    public TimeoutMs: number = 0;
    /** Largest response accepted, in MB; 0 uses the default of 20 MB. */
    public MaxResponseMB: number = 0;
    public URL: string = '';
    public Verb: ApiHttpVerb = ApiHttpVerb.GET;
    public Variables: Dictionary<string, any> = new Dictionary<string, any>();
    public Auth: AuthConfig = new InheritAuthConfig();
    public Headers: Dictionary<string, string> = new Dictionary<string, string>();
    public QueryParams: Dictionary<string, string> = new Dictionary<string, string>();
    public Body?: Dictionary<string,any>;
    public SelectedBodyVersion:string = '';
    public Name: string = '';
    public Description: string = '';
    public Script?: Dictionary<string, ApiRequestScript>;
    public SelectedScriptVersion: string = '';
    public AssistantEdited: boolean = false;

    public get RequestScript(): ApiRequestScript {
        return this.Script?.get(this.SelectedScriptVersion) ?? { name: '', preRequestScript: '', postRequestScript: '' };
    }

    public toJSON(): any {
        return {
            Id: this.Id,
            VerifySSL: this.VerifySSL,
            TimeoutMs: this.TimeoutMs,
            ...(this.MaxResponseMB > 0 ? { MaxResponseMB: this.MaxResponseMB } : {}),
            URL: this.URL,
            Verb: this.Verb,
            Name: this.Name,
            Description: this.Description,
            Script: this.Script?.values(),
            SelectedScriptVersion: this.SelectedScriptVersion,
            Variables: this.Variables,
            Auth: this.Auth,
            Headers: this.Headers,
            QueryParams: this.QueryParams,
            Body: this.Body,
            SelectedBodyVersion: this.SelectedBodyVersion,
            ...(this.AssistantEdited ? { AssistantEdited: true } : {})
        };
    }

    public toJSONString(): string {
        return JSON.stringify(this.toJSON(), null, 2);
    }

    public static fromJSON(json: string): ApiRequest {
        return ApiRequest.fromObject(JSON.parse(json));
    }

    /** A copy that is a different request: same content, new {@link Id}. */
    public static copyOf(request: ApiRequest): ApiRequest {
        const copy = ApiRequest.fromJSON(request.toJSONString());
        copy.Id = IdCommon.newId();
        return copy;
    }

    public static fromObject(obj: any): ApiRequest {
        const request = new ApiRequest();
        ApiRequest.readScalars(request, obj);
        ApiRequest.readScripts(request, obj);
        ApiRequest.readKeyValues(request, obj);
        ApiRequest.readBody(request, obj);
        request.Auth = authConfigFromObject(obj.Auth);
        return request;
    }
    //#endregion
}
