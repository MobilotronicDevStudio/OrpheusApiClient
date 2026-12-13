/**
 * Getting a CLI provider ready: what the user still has to do, opening a
 * terminal for it, and noticing when they're done. The same for every CLI.
 */
import { IpcChannel } from '@shared/types/ipc';
import { cliCommandLine, type CliProviderId, type CliStatus, type CliTerminalAction, type IpcResult } from '@shared/assistant/assistantSettings';

export interface CliStep {
    /** Locale key of the message; takes `{provider}`. */
    key: string;
    /** The step a terminal can do for the user; none when they must install the CLI themselves. */
    action?: CliTerminalAction;
    /** The same step as the user would type it. */
    command?: string;
}

/** What stands between the user and a working CLI; undefined when it is ready. */
export function nextCliStep(provider: CliProviderId, status: CliStatus | undefined): CliStep | undefined {
    if (!status) return undefined;
    if (!status.installed) return { key: 'assistant.cliSetup.notInstalled' };
    if (!status.supported) return { key: 'assistant.cliSetup.updateNeeded', action: 'update', command: cliCommandLine(provider, 'update') };
    if (!status.signedIn) return { key: 'assistant.cliSetup.notSignedIn', action: 'signIn', command: cliCommandLine(provider, 'signIn') };
    return undefined;
}

export function openCliTerminal(
    invoke: (channel: IpcChannel, ...args: unknown[]) => Promise<unknown>,
    provider: CliProviderId,
    action: CliTerminalAction,
): Promise<IpcResult<null>> {
    return invoke(IpcChannel.ASSISTANT_CLI_TERMINAL, provider, action) as Promise<IpcResult<null>>;
}

/** How often, and how long, to check whether the user finished in the terminal. */
const POLL_EVERY_MS = 3_000;
const POLL_FOR_MS = 5 * 60_000;

/**
 * Checks every few seconds until `ready` says so, the time is up, or `stop`
 * is called. Resolves with whether it became ready.
 */
export function waitUntilReady(ready: () => Promise<boolean>): { done: Promise<boolean>; stop: () => void } {
    let stopped = false;
    const done = (async () => {
        const until = Date.now() + POLL_FOR_MS;
        while (!stopped && Date.now() < until) {
            await new Promise(resolve => setTimeout(resolve, POLL_EVERY_MS));
            if (stopped) return false;
            if (await ready().catch(() => false)) return true;
        }
        return false;
    })();
    return { done, stop: () => { stopped = true; } };
}
