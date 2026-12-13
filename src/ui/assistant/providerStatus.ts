/**
 * One line about whether a provider is ready to use, for the provider picker
 * and the settings list. Returns a locale key and its parameters; the caller
 * translates.
 */
import type { ProviderStatus } from '@shared/assistant/assistantSettings';

export interface ProviderSummary {
    ready: boolean;
    key: string;
    params?: Record<string, string>;
}

/** The plan as the CLI names it ("pro", "max"), capitalized for display. */
export function planName(plan: string): string {
    return plan.charAt(0).toUpperCase() + plan.slice(1);
}

export function summarizeProvider(status: ProviderStatus | undefined): ProviderSummary {
    if (!status) return { ready: false, key: 'assistant.status.checking' };
    switch (status.kind) {
        case 'cli': {
            const cli = status.cli;
            if (!cli.installed) return { ready: false, key: 'assistant.status.notInstalled' };
            if (!cli.supported) return { ready: false, key: 'assistant.status.updateNeeded' };
            if (!cli.signedIn) return { ready: false, key: 'assistant.status.notSignedIn' };
            return cli.plan
                ? { ready: true, key: 'assistant.status.readyPlan', params: { plan: planName(cli.plan) } }
                : { ready: true, key: 'assistant.status.ready' };
        }
        case 'key': {
            const key = status.key;
            if (key.source === 'stored') return { ready: true, key: 'assistant.status.keySaved' };
            if (key.source === 'environment') return { ready: true, key: 'assistant.status.keyFromEnvironment' };
            return { ready: false, key: key.needsReentry ? 'assistant.status.keyUnreadable' : 'assistant.status.needsKey' };
        }
        case 'local':
            return status.running
                ? { ready: true, key: 'assistant.status.running' }
                : { ready: false, key: 'assistant.status.notRunning' };
    }
}
