/**
 * Drives the `{{` autocomplete shared by every input that supports variable
 * substitution.
 *
 * The composable owns matching, filtering, and keyboard navigation; callers
 * supply the input element and render the dropdown. Keeping the DOM out of here
 * is what lets the plain `<input>` in the URL bar and Naive UI's wrapped inputs
 * in the key/value editor use the same behaviour.
 */

import { computed, ref, type Ref } from 'vue';
import type { VariableSuggestion } from '@shared/api/variableScopes';

const MAX_SUGGESTIONS = 50;

/**
 * Finds an unclosed `{{` immediately before the caret.
 *
 * Rejects a match containing `}` so a caret sitting after an already-complete
 * `{{name}}` does not re-trigger the dropdown.
 */
export function findVariableTrigger(text: string, caret: number): { query: string; start: number } | null {
    const before = text.slice(0, caret);
    const open = before.lastIndexOf('{{');
    if (open === -1) return null;

    const query = before.slice(open + 2);
    // Anything that closes or reopens a placeholder means the caret is no
    // longer inside the one that started at `open`.
    if (/[{}]/.test(query)) return null;

    return { query, start: open };
}

export function useVariableAutocomplete(
    suggestions: Ref<VariableSuggestion[]>,
    onCommit: (value: string, caret: number) => void,
) {
    const open = ref(false);
    const query = ref('');
    const triggerStart = ref(0);
    const activeIndex = ref(0);
    const anchor = ref<HTMLElement | null>(null);

    const matches = computed(() => {
        if (!open.value) return [];
        const needle = query.value.toLowerCase();
        return suggestions.value
            .filter(suggestion => suggestion.name.toLowerCase().includes(needle))
            .slice(0, MAX_SUGGESTIONS);
    });

    function close(): void {
        open.value = false;
        query.value = '';
        activeIndex.value = 0;
    }

    /**
     * Re-evaluates whether the dropdown should be showing.
     *
     * Call after every value or caret change.
     */
    function refresh(element: HTMLInputElement | HTMLTextAreaElement | null): void {
        if (!element) return close();

        const caret = element.selectionStart ?? element.value.length;
        const trigger = findVariableTrigger(element.value, caret);

        if (!trigger) return close();

        query.value = trigger.query;
        triggerStart.value = trigger.start;
        anchor.value = element;
        activeIndex.value = 0;
        open.value = true;
    }

    function apply(element: HTMLInputElement | HTMLTextAreaElement | null, suggestion: VariableSuggestion): void {
        if (!element) return;

        const caret = element.selectionStart ?? element.value.length;
        const completion = `{{${suggestion.name}}}`;
        const next = element.value.slice(0, triggerStart.value) + completion + element.value.slice(caret);
        const nextCaret = triggerStart.value + completion.length;

        close();
        onCommit(next, nextCaret);
    }

    /**
     * Handles navigation keys while the dropdown is open. Returns true when the
     * key was consumed and the caller should not act on it.
     */
    function handleKeydown(
        event: KeyboardEvent,
        element: HTMLInputElement | HTMLTextAreaElement | null,
    ): boolean {
        if (!open.value || matches.value.length === 0) return false;

        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                activeIndex.value = (activeIndex.value + 1) % matches.value.length;
                return true;

            case 'ArrowUp':
                event.preventDefault();
                activeIndex.value = (activeIndex.value - 1 + matches.value.length) % matches.value.length;
                return true;

            case 'Enter':
            case 'Tab':
                event.preventDefault();
                apply(element, matches.value[activeIndex.value]);
                return true;

            case 'Escape':
                event.preventDefault();
                close();
                return true;

            default:
                return false;
        }
    }

    return { open, matches, activeIndex, anchor, refresh, apply, handleKeydown, close };
}
