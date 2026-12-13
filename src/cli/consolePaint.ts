/** Colours text for the terminal with ANSI codes, or leaves it plain when the output isn't a terminal. */
export class ConsolePaint {
    //#region private
    private readonly color: boolean;

    private wrap(text: string, open: number, close: number): string {
        return this.color ? `\u001b[${open}m${text}\u001b[${close}m` : text;
    }
    //#endregion

    //#region constructor
    constructor(color: boolean) {
        this.color = color;
    }
    //#endregion

    //#region public
    public green(text: string): string {
        return this.wrap(text, 32, 39);
    }

    public red(text: string): string {
        return this.wrap(text, 31, 39);
    }

    public yellow(text: string): string {
        return this.wrap(text, 33, 39);
    }

    public dim(text: string): string {
        return this.wrap(text, 2, 22);
    }

    public bold(text: string): string {
        return this.wrap(text, 1, 22);
    }
    //#endregion
}
