import { reactive } from 'vue';

export interface SplitPaneOptions {
    /** Narrowest either pane may be dragged to side by side, in pixels. */
    minWidth: number;
    /** Shortest either pane may be dragged to when stacked, in pixels. */
    minHeight: number;
    handleSize: number;
}

/**
 * Two panes split by a divider the user drags: side by side, or one above
 * the other in a narrow space. Each pane's share is kept as a percentage,
 * so the split holds as the space resizes.
 */
export class SplitPane {
    //#region private
    private readonly options: SplitPaneOptions;
    private readonly state = reactive({ leftPercent: 50, topPercent: 50 });

    /** The share the first pane may have, in percent, given the space along the drag. */
    private bounds(axis: 'x' | 'y', usable: number): { min: number; max: number } {
        const min = axis === 'x'
            ? (this.options.minWidth / usable) * 100
            // Stacked, a short space still lets the divider sit in the middle.
            : Math.min(50, (this.options.minHeight / usable) * 100);
        return { min, max: 100 - min };
    }

    private drag(event: MouseEvent, axis: 'x' | 'y'): void {
        const container = (event.target as HTMLElement).closest('.split-container') as HTMLElement | null;
        if (!container) return;

        const rect = container.getBoundingClientRect();
        const usable = (axis === 'x' ? rect.width : rect.height) - this.options.handleSize;
        const { min, max } = this.bounds(axis, usable);
        const position = (e: MouseEvent) => (axis === 'x' ? e.clientX : e.clientY);
        const start = position(event);
        const startPercent = axis === 'x' ? this.state.leftPercent : this.state.topPercent;

        const onMouseMove = (moveEvent: MouseEvent) => {
            const percent = Math.max(min, Math.min(startPercent + ((position(moveEvent) - start) / usable) * 100, max));
            if (axis === 'x') this.state.leftPercent = percent;
            else this.state.topPercent = percent;
        };
        const onMouseUp = () => {
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
        document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
        document.body.style.userSelect = 'none';
    }
    //#endregion

    //#region constructor
    constructor(options: SplitPaneOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public get leftPercent(): number { return this.state.leftPercent; }

    public get topPercent(): number { return this.state.topPercent; }

    public startResize(event: MouseEvent, stacked: boolean): void {
        this.drag(event, stacked ? 'y' : 'x');
    }

    public resetWidth(): void {
        this.state.leftPercent = 50;
    }
    //#endregion
}
