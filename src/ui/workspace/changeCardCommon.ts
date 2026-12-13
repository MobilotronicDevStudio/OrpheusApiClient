import type { ChangeCard } from '../assistant/changes';

/** The life of a change card: waiting for the user's decision, applied with an undo, undone. */
export class ChangeCardCommon {
    //#region public
    /** Waits for the user to apply or discard a pending card, showing the chat where they decide; true applies. */
    public static async decide(card: ChangeCard, openAssistant: () => void): Promise<boolean> {
        openAssistant();
        const apply = await new Promise<boolean>(resolve => { card.decide = resolve; });
        card.decide = undefined;
        if (!apply) card.status = 'discarded';
        return apply;
    }

    public static async accepted(card: ChangeCard, autoApply: boolean, openAssistant: () => void): Promise<boolean> {
        return autoApply || await ChangeCardCommon.decide(card, openAssistant);
    }

    public static applied(card: ChangeCard, undo: () => Promise<string | null>): void {
        card.status = 'applied';
        card.undo = undo;
    }

    public static undone(card: ChangeCard): null {
        card.status = 'undone';
        card.undo = undefined;
        return null;
    }
    //#endregion
}
