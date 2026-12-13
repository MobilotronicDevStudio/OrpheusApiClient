import { shallowRef } from 'vue';
import type { OutgoingRequest } from '@shared/api/apiRequestRunner';
import { blockedMessage, inspectEgress, originOf, type EgressInspection } from '@shared/assistant/egressGuard';
import { Sanitizer, type SecretValue } from '@shared/assistant/sanitizer';
import { IpcChannel } from '@shared/types/ipc';
import type { CollectionFiles } from './collectionStore';

export interface EgressCheckOptions {
    files: CollectionFiles;
    secrets: () => SecretValue[];
    askUser: (requestName: string, outgoing: OutgoingRequest, inspection: EgressInspection) => Promise<boolean>;
}

/**
 * Keeps the assistant's influence to the hosts the user already uses.
 *
 * While the assistant has changed something the user hasn't reviewed, every
 * send is checked: a request to a host the user hasn't sent to or approved
 * needs their approval, whatever the approval mode, with any secret it
 * would carry named.
 */
export class EgressCheck {
    //#region private
    private readonly files: CollectionFiles;
    private readonly secrets: () => SecretValue[];
    private readonly askUser: EgressCheckOptions['askUser'];
    private readonly known = shallowRef(new Set<string>());
    //#endregion

    //#region constructor
    constructor(options: EgressCheckOptions) {
        this.files = options.files;
        this.secrets = options.secrets;
        this.askUser = options.askUser;
    }
    //#endregion

    //#region public
    public get knownOrigins(): ReadonlySet<string> {
        return this.known.value;
    }

    public async load(): Promise<void> {
        try {
            const origins = await this.files.invoke(IpcChannel.ASSISTANT_KNOWN_ORIGINS) as string[];
            this.known.value = new Set(origins);
        } catch (error) {
            console.error('Failed to load known origins:', error);
        }
    }

    public remember(urls: (string | null | undefined)[]): void {
        const origins = [...new Set(urls.map(url => (url ? originOf(url) : null)).filter((o): o is string => !!o))];
        const fresh = origins.filter(origin => !this.known.value.has(origin));
        if (!fresh.length) return;
        this.known.value = new Set([...this.known.value, ...fresh]);
        this.files.invoke(IpcChannel.ASSISTANT_ADD_KNOWN_ORIGINS, fresh).catch(error => {
            console.error('Failed to save known origins:', error);
        });
    }

    public guard(requestName: string): (outgoing: OutgoingRequest) => Promise<string | void> {
        return async outgoing => {
            const inspection = inspectEgress(outgoing, this.known.value, new Sanitizer(this.secrets()));
            if (inspection.known) return;
            if (await this.askUser(requestName, outgoing, inspection)) {
                this.remember([outgoing.url]);
                return;
            }
            return blockedMessage(inspection);
        };
    }
    //#endregion
}
