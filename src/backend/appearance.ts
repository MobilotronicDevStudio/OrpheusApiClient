/** The theme the user picked; `system` follows the operating system. */
export type AppTheme = 'light' | 'dark' | 'system';

/** Where the choice is kept between launches. The app passes a `DataFile`. */
export interface AppearanceFile {
    read(): string | null;
    write(text: string): void;
}

/**
 * The part of Electron's `nativeTheme` this uses. Setting `themeSource`
 * changes what the window reports as `prefers-color-scheme`, which the
 * renderer follows, and the colour of native menus and dialogs.
 */
export interface ThemeSource {
    themeSource: AppTheme;
    readonly shouldUseDarkColors: boolean;
}

/**
 * The app's light or dark theme: reads the saved choice, applies it, and
 * saves a new one.
 */
export class Appearance {
    //#region private
    private readonly file: AppearanceFile;
    private readonly source: ThemeSource;
    private current: AppTheme = 'system';

    private static readonly THEMES: readonly AppTheme[] = ['light', 'dark', 'system'];

    private static isTheme(value: unknown): value is AppTheme {
        return Appearance.THEMES.includes(value as AppTheme);
    }

    /** The saved theme, or `system` when there is none or the file is unreadable. */
    private load(): AppTheme {
        try {
            const text = this.file.read();
            if (text === null) return 'system';
            const theme = (JSON.parse(text) as { theme?: unknown }).theme;
            return Appearance.isTheme(theme) ? theme : 'system';
        } catch (error) {
            console.error('Failed to read the theme setting:', error);
            return 'system';
        }
    }
    //#endregion

    //#region constructor
    constructor(file: AppearanceFile, source: ThemeSource) {
        this.file = file;
        this.source = source;
    }
    //#endregion

    //#region public
    public get theme(): AppTheme {
        return this.current;
    }

    /** Whether the window is dark right now, after `system` is resolved. */
    public get isDark(): boolean {
        return this.source.shouldUseDarkColors;
    }

    /** The colour behind the page before it has drawn, so opening doesn't flash. */
    public get windowBackground(): string {
        return this.isDark ? '#1e1e1e' : '#f4f6fb';
    }

    /** Applies the saved theme; call once at startup. */
    public apply(): void {
        this.current = this.load();
        this.source.themeSource = this.current;
    }

    /** Applies a new theme and saves it. A failed save still applies it for this session. */
    public set(theme: AppTheme): void {
        if (!Appearance.isTheme(theme)) return;
        this.current = theme;
        this.source.themeSource = theme;
        try {
            this.file.write(JSON.stringify({ theme }, null, 2));
        } catch (error) {
            console.error('Failed to save the theme setting:', error);
        }
    }
    //#endregion
}
