import { Dictionary } from "../../common/dictionary";

export class ApiGlobals {
    //#region public
    public Variables: Dictionary<string, any> = new Dictionary<string, any>();
    public Secrets: string[] = [];
    public AssistantEditedVariables: string[] = [];

    public isSecret(variableName: string): boolean {
        return this.Secrets.includes(variableName);
    }

    public toJSON(): any {
        const variables: Record<string, any> = {};
        this.Variables.forEach((key, value) => {
            variables[key] = value;
        });
        const secrets = this.Secrets.filter(name => this.Variables.has(name));
        return {
            Variables: variables,
            ...(secrets.length ? { Secrets: secrets } : {}),
            ...(this.AssistantEditedVariables.length ? { AssistantEditedVariables: [...this.AssistantEditedVariables] } : {}),
        };
    }

    public toJSONString(): string {
        return JSON.stringify(this.toJSON(), null, 2);
    }

    public static fromObject(obj: any): ApiGlobals {
        const globals = new ApiGlobals();
        const source = obj?.Variables?.items ?? obj?.Variables;

        if (source && typeof source === 'object') {
            Object.entries(source).forEach(([key, value]) => {
                globals.Variables.set(key, value);
            });
        }

        if (Array.isArray(obj?.Secrets)) {
            globals.Secrets = obj.Secrets.filter((name: unknown) => typeof name === 'string');
        }
        if (Array.isArray(obj?.AssistantEditedVariables)) {
            globals.AssistantEditedVariables = obj.AssistantEditedVariables.filter((name: unknown) => typeof name === 'string');
        }

        return globals;
    }

    public static fromJSON(json: string): ApiGlobals {
        try {
            return ApiGlobals.fromObject(JSON.parse(json));
        } catch {
            return new ApiGlobals();
        }
    }
    //#endregion    
}