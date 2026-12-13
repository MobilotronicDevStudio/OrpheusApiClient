import { ApiRequest } from "./apiRequest";
import { Dictionary } from "../../common/dictionary";
import { AuthConfig, InheritAuthConfig, authConfigFromObject } from "../../authentication/authConfig";
import { isCollectionColor } from "./collectionColor";
import { IdCommon } from "../../common/idCommon";
import { ExecutionPlan } from "./executionPlan";
import { InvariantSuite } from "./invariantSuite";
import { CollectionTreeCommon } from "./collectionTreeCommon";

export class ApiCollectionFolder{
    //#region constructor
    constructor(name:string){
        this.Name = name;
    }
    //#endregion

    //#region public
    /** Stable identity within its collection; see {@link ApiRequest.Id}. */
    public Id: string = IdCommon.newId();
    public Name:string;
    public Requests: ApiRequest[] = [];
    public Folders: ApiCollectionFolder[] = [];

    /**
     * Auth applied to every descendant that does not override it.
     *
     * Defaults to deferring further outward, so adding a folder never changes
     * what its requests send.
     */
    public Auth: AuthConfig = new InheritAuthConfig();

    public toJSON(): any {
        return {
            Id: this.Id,
            Name: this.Name,
            Auth: this.Auth,
            Requests: this.Requests.map(r => r.toJSON()),
            Folders: this.Folders.map(f => f.toJSON())
        };
    }

    public toJSONString(): string {
        return JSON.stringify(this.toJSON(), null, 2);
    }

    public static fromJSON(json: string): ApiCollectionFolder {
        const data = JSON.parse(json);
        return ApiCollectionFolder.fromObject(data);
    }

    public static fromObject(obj: any): ApiCollectionFolder {
        const folder = new ApiCollectionFolder(obj.Name || '');
        if (IdCommon.isId(obj.Id)) folder.Id = obj.Id;

        // Folders written before folder-level auth existed keep inheriting.
        folder.Auth = authConfigFromObject(obj.Auth, new InheritAuthConfig());

        if (obj.Requests && Array.isArray(obj.Requests)) {
            folder.Requests = obj.Requests.map((req: any) => ApiRequest.fromObject(req));
        }
        
        if (obj.Folders && Array.isArray(obj.Folders)) {
            folder.Folders = obj.Folders.map((f: any) => ApiCollectionFolder.fromObject(f));
        }
        
        return folder;
    }
    //#endregion
}

export class ApiCollection{
    //#region constructor
    constructor(name:string, description:string, id?: string){
        this.Id = id ?? IdCommon.newId();
        this.Name = name;
        this.Description = description;
    }
    //#endregion

    //#region public
    public static readonly SCHEMA_VERSION = '1.0.0';

    /**
     * Stable identity, independent of the display name.
     *
     * The collections index and on-disk file naming both key off this, so
     * renaming a collection can never orphan its file or collide with another
     * collection that happens to share a name.
     */
    public Id: string;

    public Name:string;
    public Description:string;
    public Path?: string;
    public Folders: ApiCollectionFolder[] = [];
    public Requests: ApiRequest[] = [];

    /**
     * Variables scoped to this collection.
     *
     * Sit below the active environment but above the global store, so a
     * collection can ship sensible defaults that an environment overrides.
     */
    public Variables: Dictionary<string, any> = new Dictionary<string, any>();

    /** Names of collection variables the user marked secret; see {@link ApiEnvironment.Secrets}. */
    public Secrets: string[] = [];

    /**
     * Variables the assistant set or removed that the user has not reviewed.
     * While any store lists one, the egress guard checks every send: a
     * changed `baseUrl` would redirect the user's own requests. Only
     * persisted when set.
     */
    public AssistantEditedVariables: string[] = [];

    public Auth: AuthConfig = new InheritAuthConfig();

    /**
     * The colour the user picked, as `#rrggbb`. Absent means one is derived
     * from the id; see {@link collectionColor}. Only persisted when set.
     */
    public Color?: string;

    /** Named ways of running this collection. Only persisted when there are any. */
    public ExecutionPlans: ExecutionPlan[] = [];

    /** Rules to explore the collection against. Only persisted when there are any. */
    public InvariantSuites: InvariantSuite[] = [];

    public isSecret(name: string): boolean {
        return this.Secrets.includes(name);
    }

    public toJSON(): any {
        const variables: Record<string, any> = {};
        this.Variables.forEach((key, value) => {
            variables[key] = value;
        });

        return {
            SchemaVersion: ApiCollection.SCHEMA_VERSION,
            Id: this.Id,
            Name: this.Name,
            Description: this.Description,
            Variables: variables,
            ...(this.Secrets.some(name => this.Variables.has(name))
                ? { Secrets: this.Secrets.filter(name => this.Variables.has(name)) }
                : {}),
            ...(this.AssistantEditedVariables.length ? { AssistantEditedVariables: [...this.AssistantEditedVariables] } : {}),
            ...(this.Color ? { Color: this.Color } : {}),
            Auth: this.Auth,
            Requests: this.Requests.map(r => r.toJSON()),
            Folders: this.Folders.map(f => f.toJSON()),
            ...(this.ExecutionPlans.length ? { ExecutionPlans: this.ExecutionPlans.map(plan => plan.toJSON()) } : {}),
            ...(this.InvariantSuites.length ? { InvariantSuites: this.InvariantSuites.map(suite => suite.toJSON()) } : {})
        };
    }

    public toJSONString(): string {
        return JSON.stringify(this.toJSON(), null, 2);
    }

    public static fromJSON(json: string): ApiCollection {
        const data = JSON.parse(json);
        
        if (data.SchemaVersion && data.SchemaVersion !== ApiCollection.SCHEMA_VERSION) {
            console.warn(`Loading collection with schema version ${data.SchemaVersion}, current version is ${ApiCollection.SCHEMA_VERSION}`);
        }
        
        // Files written before Id existed get one assigned on first load.
        const collection = new ApiCollection(data.Name || '', data.Description || '', data.Id);
        
        // Path is never read from the file: a shared collection could name any
        // file on disk, and the app would save over it. The loader sets it.

        // Collections written before collection-level auth existed keep inheriting.
        collection.Auth = authConfigFromObject(data.Auth, new InheritAuthConfig());

        // Accepts both the flat record written today and a Dictionary-wrapped
        // payload, so a file from any build still loads its variables.
        const variableSource = data.Variables?.items ?? data.Variables;
        if (variableSource && typeof variableSource === 'object') {
            Object.entries(variableSource).forEach(([key, value]) => {
                collection.Variables.set(key, value);
            });
        }

        if (Array.isArray(data.Secrets)) {
            collection.Secrets = data.Secrets.filter((name: unknown) => typeof name === 'string');
        }
        // Checked, since the colour ends up in a style.
        if (isCollectionColor(data.Color)) collection.Color = data.Color.toLowerCase();
        if (Array.isArray(data?.AssistantEditedVariables)) {
            collection.AssistantEditedVariables = data.AssistantEditedVariables.filter((name: unknown) => typeof name === 'string');
        }

        if (data.Requests && Array.isArray(data.Requests)) {
            collection.Requests = data.Requests.map((req: any) => ApiRequest.fromObject(req));
        }
        
        if (data.Folders && Array.isArray(data.Folders)) {
            collection.Folders = data.Folders.map((f: any) => ApiCollectionFolder.fromObject(f));
        }

        if (Array.isArray(data.ExecutionPlans)) {
            collection.ExecutionPlans = data.ExecutionPlans
                .map((plan: unknown) => ExecutionPlan.fromObject(plan))
                .filter((plan: ExecutionPlan | null): plan is ExecutionPlan => !!plan);
        }

        if (Array.isArray(data.InvariantSuites)) {
            collection.InvariantSuites = data.InvariantSuites
                .map((suite: unknown) => InvariantSuite.fromObject(suite))
                .filter((suite: InvariantSuite | null): suite is InvariantSuite => !!suite);
        }

        // A hand-copied request, plan or suite would otherwise make two share an id.
        CollectionTreeCommon.ensureUniqueIds(collection);
        return collection;
    }
    //#endregion
}
