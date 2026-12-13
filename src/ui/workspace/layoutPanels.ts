import { effectScope, reactive, watch, type EffectScope } from 'vue';
import { useStoredSize } from '../composables/useStoredSize';

const ASSISTANT_OPEN_KEY = 'orpheus.assistantOpen';
const CONSOLE_OPEN_KEY = 'orpheus.consoleOpen';

/** Below this much room beside the assistant, the sidebar collapses by itself. */
const MIN_WIDTH_THRESHOLD = 1050;
/** Room always left for the collections and request editor. */
const WORKSPACE_MIN_WIDTH = 420;
const ASSISTANT_DEFAULT_WIDTH = 400;

export type ConsoleTab = 'console' | 'timeline';

function storedFlag(key: string): boolean | null {
    try {
        const value = localStorage.getItem(key);
        return value === null ? null : value === 'true';
    } catch {
        return null;
    }
}

function storeFlag(key: string, value: boolean): void {
    try {
        localStorage.setItem(key, String(value));
    } catch {
        // Not remembered this time.
    }
}

/**
 * Which panels around the request workspace are open: the collections
 * sidebar, the bottom console and the assistant, and how wide the
 * assistant is. The console and the assistant open as they were left.
 */
export class LayoutPanels {
    //#region private
    private readonly state = reactive({
        sidebarCollapsed: false,
        assistantCollapsed: storedFlag(ASSISTANT_OPEN_KEY) !== true,
        consoleOpen: storedFlag(CONSOLE_OPEN_KEY) ?? true,
        consoleTab: 'console' as ConsoleTab,
    });
    private readonly scope: EffectScope = effectScope();
    private assistantSize!: ReturnType<typeof useStoredSize>;
    /** The user collapsed the sidebar with room to spare, so it stays collapsed. */
    private manuallyCollapsed = false;

    private initialize(): void {
        this.scope.run(() => {
            this.assistantSize = useStoredSize({
                key: 'orpheus.assistantWidth',
                initial: ASSISTANT_DEFAULT_WIDTH,
                min: 300,
                max: () => window.innerWidth - WORKSPACE_MIN_WIDTH,
                axis: 'x',
            });
            watch(() => this.state.consoleOpen, open => storeFlag(CONSOLE_OPEN_KEY, open));
            watch(() => this.state.assistantCollapsed, collapsed => storeFlag(ASSISTANT_OPEN_KEY, !collapsed));
            // Opening, closing or resizing the assistant changes the space left.
            watch([() => this.state.assistantCollapsed, this.assistantSize.size], () => this.fitSidebar());
        });
    }

    private assistantSpace(): number {
        return this.state.assistantCollapsed ? 0 : this.assistantSize.size.value;
    }

    /**
     * Collapses the sidebar when the space left for it is narrow. The open
     * assistant counts against that space, so opening it on a small window
     * makes room for the request editor instead of squeezing it.
     */
    private readonly fitSidebar = (): void => {
        if (this.manuallyCollapsed) return;
        this.state.sidebarCollapsed = window.innerWidth - this.assistantSpace() <= MIN_WIDTH_THRESHOLD;
    };

    private readonly fitAssistant = (): void => {
        this.assistantSize.fit();
    };
    //#endregion

    //#region constructor
    constructor() {
        this.initialize();
    }
    //#endregion

    //#region public
    public get sidebarCollapsed(): boolean { return this.state.sidebarCollapsed; }
    public set sidebarCollapsed(collapsed: boolean) { this.state.sidebarCollapsed = collapsed; }

    public get assistantCollapsed(): boolean { return this.state.assistantCollapsed; }
    public set assistantCollapsed(collapsed: boolean) { this.state.assistantCollapsed = collapsed; }

    public get consoleOpen(): boolean { return this.state.consoleOpen; }
    public set consoleOpen(open: boolean) { this.state.consoleOpen = open; }

    public get consoleTab(): ConsoleTab { return this.state.consoleTab; }
    public set consoleTab(tab: ConsoleTab) { this.state.consoleTab = tab; }

    public get assistantWidth(): number { return this.assistantSize.size.value; }
    public get assistantResizing(): boolean { return this.assistantSize.resizing.value; }

    public start(): void {
        this.fitSidebar();
        window.addEventListener('resize', this.fitSidebar);
        window.addEventListener('resize', this.fitAssistant);
    }

    public dispose(): void {
        window.removeEventListener('resize', this.fitSidebar);
        window.removeEventListener('resize', this.fitAssistant);
        this.scope.stop();
    }

    /**
     * Shows or hides the sidebar. A choice made with room to spare is kept
     * when the window later narrows; opening it again forgets the choice.
     */
    public toggleSidebar(): void {
        const collapsed = !this.state.sidebarCollapsed;
        this.state.sidebarCollapsed = collapsed;
        if (window.innerWidth - this.assistantSpace() > MIN_WIDTH_THRESHOLD) {
            this.manuallyCollapsed = collapsed;
        } else if (!collapsed) {
            this.manuallyCollapsed = false;
        }
    }

    public showSidebar(): void {
        if (this.state.sidebarCollapsed) this.toggleSidebar();
    }

    public toggleAssistant(): void {
        this.state.assistantCollapsed = !this.state.assistantCollapsed;
    }

    public openAssistant(): void {
        this.state.assistantCollapsed = false;
    }

    public startAssistantResize(event: MouseEvent): void {
        this.assistantSize.startResize(event);
    }

    public nudgeAssistantWidth(delta: number): void {
        this.assistantSize.nudge(delta);
    }

    public resetAssistantWidth(): void {
        this.assistantSize.reset();
    }
    //#endregion
}
