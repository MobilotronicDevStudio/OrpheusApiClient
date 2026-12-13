export type BulkClose = 'close-others' | 'close-left' | 'close-right' | 'close-all';

export interface TabClosePlan {
    close: Set<string>;
    /** The tab to make active when the active one is closed; empty when none is left. */
    activeAfter: string;
}

export function planTabClose(action: BulkClose, keys: string[], target: string): TabClosePlan | null {
    const index = keys.indexOf(target);
    switch (action) {
        case 'close-others':
            return keys.length > 1 ? { close: new Set(keys.filter(key => key !== target)), activeAfter: target } : null;
        case 'close-left':
            return index > 0 ? { close: new Set(keys.slice(0, index)), activeAfter: keys[index] } : null;
        case 'close-right':
            return index >= 0 && index < keys.length - 1 ? { close: new Set(keys.slice(index + 1)), activeAfter: target } : null;
        case 'close-all':
            return { close: new Set(keys), activeAfter: '' };
    }
}
