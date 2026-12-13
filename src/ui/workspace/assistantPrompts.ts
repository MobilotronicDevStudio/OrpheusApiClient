import type { ApiCollection } from '@shared/models/api/apiCollection';
import type { ApiRequest } from '@shared/models/api/apiRequest';
import type { ApiResponse } from '@shared/api/apiRequestRunner';
import type { CollectionRunResult } from '@shared/types/collectionRunTypes';
import { requestUid } from '@shared/assistant/requestIdentity';
import type { ResponseAction } from '../assistant/actions';

export interface AssistantPromptsOptions {
    /** Puts a prompt in the assistant's input. */
    ask: (text: string) => void;
    lastResponse: (request: ApiRequest) => ApiResponse | null;
    t: (key: string, params?: Record<string, unknown>) => string;
}

/** The one-click prompts that hand a response or a run to the assistant. */
export class AssistantPrompts {
    //#region private
    private static readonly RESPONSE_PROMPTS: Record<ResponseAction, string> = {
        explain: 'assistantActions.explainPrompt',
        tests: 'assistantActions.testsPrompt',
        contract: 'assistantActions.contractPrompt',
    };

    private readonly options: AssistantPromptsOptions;

    /** A response in a few words: its status, and how many tests failed. */
    private outcomeOf(response: ApiResponse | null | undefined): string {
        const t = this.options.t;
        if (!response) return t('assistantActions.noResponse');
        const failedTests = response.testScriptResult?.tests?.filter(test => !test.passed).length ?? 0;
        if (response.status === 0) return response.error ?? response.statusText;
        const status = `${response.status} ${response.statusText}`.trim();
        if (!failedTests) return status;
        return t(failedTests === 1 ? 'assistantActions.withFailedTest' : 'assistantActions.withFailedTests', { status, count: failedTests });
    }
    //#endregion

    //#region constructor
    constructor(options: AssistantPromptsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    public aboutResponse(action: ResponseAction, request: ApiRequest): void {
        const params = { name: request.Name, id: requestUid(request), outcome: this.outcomeOf(this.options.lastResponse(request)) };
        this.options.ask(this.options.t(AssistantPrompts.RESPONSE_PROMPTS[action], params));
    }

    public aboutRun(collection: ApiCollection, result: CollectionRunResult): void {
        this.options.ask(this.options.t('assistantActions.analysePrompt', {
            name: collection.Name, id: collection.Id, passed: result.passed, failed: result.failed, skipped: result.skipped,
        }));
    }
    //#endregion
}
