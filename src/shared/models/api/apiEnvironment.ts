import { Dictionary } from "../../common/dictionary";

export class ApiEnvironment {
    //#region constructor
    constructor(id: string, name: string) {
        this.Id = id;
        this.Name = name;
    }
    //#endregion

    //#region public
    public Id: string;

    public Name: string;

    public Variables: Dictionary<string, any> = new Dictionary<string, any>();

    /**
     * Names of variables the user marked secret.
     *
     * The assistant never returns their values to a model. Variables whose
     * names look sensitive are treated as secret regardless; this list is for
     * the ones that don't, such as a tenant id.
     */
    public Secrets: string[] = [];

    /**
     * Variables the assistant set or removed that the user has not reviewed.
     * While any store lists one, the egress guard checks every send: a
     * changed `baseUrl` would redirect the user's own requests. Only
     * persisted when set.
     */
    public AssistantEditedVariables: string[] = [];

    /**
     * Whether invariant testing may send random requests with this
     * environment. Off unless the user turns it on, so a shared or
     * production environment is never explored by accident.
     */
    public AllowExploration: boolean = false;

    public Path?: string;

    public isSecret(name: string): boolean {
        return this.Secrets.includes(name);
    }

    /**
     * Creates the persisted shape: variables flattened to a plain record, and
     * `Secrets` written only when there are any so older files stay unchanged.
     */
    public toJSON(): any {
        const variables: Record<string, any> = {};
        this.Variables.forEach((key, value) => {
            variables[key] = value;
        });

        const secrets = this.Secrets.filter(name => this.Variables.has(name));
        return {
            Id: this.Id,
            Name: this.Name,
            Variables: variables,
            ...(secrets.length ? { Secrets: secrets } : {}),
            ...(this.AssistantEditedVariables.length ? { AssistantEditedVariables: [...this.AssistantEditedVariables] } : {}),
            ...(this.AllowExploration ? { AllowExploration: true } : {}),
        };
    }

    public static fromObject(data: any): ApiEnvironment {
        // Path is never read from the data, so a loaded file can't choose which
        // file deleting the environment removes. The loader sets it.
        const environment = new ApiEnvironment(data?.Id || '', data?.Name || '');

        if (data?.Variables) {
            Object.keys(data.Variables).forEach(key => {
                environment.Variables.set(key, data.Variables[key]);
            });
        }

        if (Array.isArray(data?.Secrets)) {
            environment.Secrets = data.Secrets.filter((name: unknown) => typeof name === 'string');
        }
        if (Array.isArray(data?.AssistantEditedVariables)) {
            environment.AssistantEditedVariables = data.AssistantEditedVariables.filter((name: unknown) => typeof name === 'string');
        }

        environment.AllowExploration = data?.AllowExploration === true;

        return environment;
    }

    public static fromJSON(json: string): ApiEnvironment {
        return ApiEnvironment.fromObject(JSON.parse(json));
    }

    public clone(): ApiEnvironment {
        const copy = ApiEnvironment.fromObject(this.toJSON());
        copy.Path = this.Path;
        return copy;
    }
    //#endregion
}
