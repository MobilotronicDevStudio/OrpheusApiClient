export class ValueOrVariable{
    //#region constructor
    constructor(value?: string, variableName?: string){
        this.value = value;
        this.variableName = variableName;
    }
    //#endregion

    //#region public
    public value?: string;
    public variableName?: string;

    static fromValue(value: string): ValueOrVariable{
        return new ValueOrVariable(value, undefined);
    }

    static fromVariable(variableName: string): ValueOrVariable{
        return new ValueOrVariable(undefined, variableName);
    }

    isVariable(): boolean{
        return this.variableName !== undefined && this.variableName !== '';
    }

    isLiteral(): boolean{
        return this.value !== undefined && this.value !== '';
    }
    //#endregion
}


export function valueOrVariableFromObject(obj: any): ValueOrVariable {
    if (!obj || typeof obj !== 'object') return new ValueOrVariable();
    return new ValueOrVariable(obj.value, obj.variableName);
}