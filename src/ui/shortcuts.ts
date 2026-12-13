/**
 * The application's keyboard shortcuts, defined once.
 *
 * A single table drives three things that must not drift apart: the matcher
 * that fires an action, the reference dialog, and the command palette. Adding a
 * shortcut in one place therefore adds it everywhere.
 */

export type ShortcutAction =
    | 'send'
    | 'save'
    | 'newTab'
    | 'closeTab'
    | 'manageEnvironments'
    | 'commandPalette'
    | 'shortcutHelp'
    | 'runCollection'
    | 'generateSnippet'
    | 'manageGlobals'
    | 'manageCookies'
    | 'toggleAssistant';

export interface ShortcutDefinition {
    action: ShortcutAction;
    /** `event.key`, compared case-insensitively. */
    key: string;
    /** Requires Ctrl on Windows/Linux, Cmd on macOS. */
    ctrlOrCmd?: boolean;
    shift?: boolean;
    alt?: boolean;
    labelKey: string;
}

export const SHORTCUTS: ShortcutDefinition[] = [
    { action: 'send', key: 'Enter', ctrlOrCmd: true, labelKey: 'shortcuts.send' },
    { action: 'save', key: 's', ctrlOrCmd: true, labelKey: 'shortcuts.save' },
    { action: 'newTab', key: 't', ctrlOrCmd: true, labelKey: 'shortcuts.newTab' },
    { action: 'closeTab', key: 'w', ctrlOrCmd: true, labelKey: 'shortcuts.closeTab' },
    { action: 'manageEnvironments', key: 'e', ctrlOrCmd: true, shift: true, labelKey: 'shortcuts.manageEnvironments' },
    { action: 'commandPalette', key: 'k', ctrlOrCmd: true, labelKey: 'shortcuts.commandPalette' },
    { action: 'shortcutHelp', key: '/', ctrlOrCmd: true, labelKey: 'shortcuts.shortcutHelp' },
    { action: 'runCollection', key: 'r', ctrlOrCmd: true, shift: true, labelKey: 'shortcuts.runCollection' },
    { action: 'generateSnippet', key: 'c', ctrlOrCmd: true, shift: true, labelKey: 'shortcuts.generateSnippet' },
    { action: 'manageGlobals', key: 'g', ctrlOrCmd: true, shift: true, labelKey: 'shortcuts.manageGlobals' },
    { action: 'manageCookies', key: 'j', ctrlOrCmd: true, shift: true, labelKey: 'shortcuts.manageCookies' },
    // Ctrl+Alt+I as in VS Code's chat; Ctrl+Shift+I is Electron's devtools.
    { action: 'toggleAssistant', key: 'i', ctrlOrCmd: true, alt: true, labelKey: 'shortcuts.toggleAssistant' },
];

export function isMac(): boolean {
    return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/**
 * Finds the shortcut a key event triggers.
 *
 * Modifiers are matched exactly: a binding without `shift` will not fire when
 * Shift is held, so Ctrl+Shift+E cannot also trigger the plain Ctrl+E binding.
 */
export function matchShortcut(event: KeyboardEvent): ShortcutDefinition | undefined {
    const primary = isMac() ? event.metaKey : event.ctrlKey;

    return SHORTCUTS.find(shortcut => {
        if (!!shortcut.ctrlOrCmd !== primary) return false;
        if (!!shortcut.shift !== event.shiftKey) return false;
        if (!!shortcut.alt !== event.altKey) return false;
        return shortcut.key.toLowerCase() === event.key.toLowerCase();
    });
}

export function formatShortcut(shortcut: ShortcutDefinition): string {
    const mac = isMac();
    const parts: string[] = [];

    if (shortcut.ctrlOrCmd) parts.push(mac ? '⌘' : 'Ctrl');
    if (shortcut.shift) parts.push(mac ? '⇧' : 'Shift');
    if (shortcut.alt) parts.push(mac ? '⌥' : 'Alt');

    parts.push(shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key);

    return mac ? parts.join('') : parts.join('+');
}
