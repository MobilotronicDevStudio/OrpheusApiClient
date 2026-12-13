/**
 * The size of a panel the user drags from one edge, remembered per viewer.
 *
 * Panels docked on the right or the bottom grow as the edge moves left or up,
 * which is the only direction this handles.
 */

import { ref } from 'vue';

export interface StoredSizeOptions {
    key: string;
    initial: number;
    min: number;
    /** Largest size allowed now; read on every change, since the window can resize. */
    max: () => number;
    /** `x` for a panel on the right, `y` for one at the bottom. */
    axis: 'x' | 'y';
}

export function useStoredSize(options: StoredSizeOptions) {
    const clamp = (value: number) => Math.round(Math.min(Math.max(value, options.min), Math.max(options.min, options.max())));

    function stored(): number {
        try {
            const value = Number(localStorage.getItem(options.key));
            return value > 0 ? value : options.initial;
        } catch {
            // Storage can be unavailable; the default is fine.
            return options.initial;
        }
    }

    const size = ref(clamp(stored()));
    const resizing = ref(false);

    function save(): void {
        try {
            localStorage.setItem(options.key, String(size.value));
        } catch {
            // Not remembered this time; nothing else depends on it.
        }
    }

    function startResize(event: MouseEvent): void {
        event.preventDefault();
        const position = (e: MouseEvent) => (options.axis === 'x' ? e.clientX : e.clientY);
        const start = position(event);
        const startSize = size.value;
        resizing.value = true;
        document.body.style.cursor = options.axis === 'x' ? 'col-resize' : 'row-resize';

        const move = (e: MouseEvent) => { size.value = clamp(startSize + start - position(e)); };
        const stop = () => {
            resizing.value = false;
            document.body.style.cursor = '';
            window.removeEventListener('mousemove', move);
            window.removeEventListener('mouseup', stop);
            save();
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', stop);
    }

    function nudge(delta: number): void {
        size.value = clamp(size.value + delta);
        save();
    }

    function reset(): void {
        size.value = clamp(options.initial);
        save();
    }

    /** Pulls the size back within bounds, for when the window shrinks. */
    function fit(): void {
        size.value = clamp(size.value);
    }

    return { size, resizing, startResize, nudge, reset, fit };
}
