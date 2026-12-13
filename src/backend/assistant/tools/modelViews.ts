import type { CollectionSummary, FolderSummary, PlanSummary, RequestSummary, SuiteSummary } from '../../../shared/assistant/stateBridgeProtocol';
import type { Sanitizer } from '../../../shared/assistant/sanitizer';
import { shapeResponse, type BodyStore, type ShapedBody } from '../../../shared/assistant/responseShaper';
import type { ApiRequest } from '../../../shared/models/api/apiRequest';
import type { CollectionRunResult } from '../../../shared/types/collectionRunTypes';
import type { ExplorationResult, ExplorationStepReport } from '../../../shared/types/explorationTypes';
import { ApiBodyType } from '../../../shared/models/api/apiBodyType';
import { ApiAuthType } from '../../../shared/models/api/apiAuthType';
import { ApiRequestCommon } from '../../../shared/models/api/apiRequestCommon';
import type { RequestIds } from './requestIds';

interface ModelViewsOptions {
    ids: RequestIds;
    bodies: BodyStore;
}

/**
 * The model-facing forms of collections, runs and requests: what the model
 * needs, sanitized, and compact, since tokens cost money.
 */
export class ModelViews {
    //#region private
    private readonly ids: RequestIds;
    private readonly bodies: BodyStore;

    private requests(requests: RequestSummary[], sanitizer: Sanitizer) {
        return requests.map(r => ({ id: this.ids.idFor(r.ref), name: r.name, method: r.method, url: sanitizer.sanitizeUrl(r.url) }));
    }

    private folder(folder: FolderSummary, sanitizer: Sanitizer): unknown {
        return {
            name: folder.name,
            ...(folder.requests.length ? { requests: this.requests(folder.requests, sanitizer) } : {}),
            ...(folder.folders.length ? { folders: folder.folders.map(f => this.folder(f, sanitizer)) } : {}),
        };
    }

    private static plan(plan: PlanSummary) {
        return {
            id: plan.id,
            name: plan.name,
            steps: plan.steps,
            ...(plan.brokenSteps ? { brokenSteps: plan.brokenSteps } : {}),
            mode: plan.mode,
            iterations: plan.iterations,
            ...(plan.dataRows ? { dataRows: plan.dataRows } : {}),
            requestsPerRun: plan.entries,
            ...(plan.environmentId ? { environmentId: plan.environmentId } : {}),
            ...(plan.variableNames.length ? { variables: plan.variableNames } : {}),
            ...(plan.editedByAssistant ? { notReviewed: true } : {}),
        };
    }

    private static suite(suite: SuiteSummary) {
        return {
            id: suite.id,
            name: suite.name,
            ...(suite.setup.length ? { setup: suite.setup } : {}),
            actions: suite.actions,
            ...(suite.probes.length ? { probes: suite.probes } : {}),
            ...(suite.inputNames.length ? { inputs: suite.inputNames } : {}),
            ...(suite.poolNames.length ? { pools: suite.poolNames } : {}),
            rules: suite.ruleNames,
            noServerErrors: suite.noServerErrors,
            preset: suite.preset,
            budget: suite.budget,
            ...(suite.savedFailures ? { savedFailures: suite.savedFailures } : {}),
            ...(suite.environmentId ? { environmentId: suite.environmentId } : {}),
            ...(suite.problems.length ? { problems: suite.problems } : {}),
            ...(suite.editedByAssistant ? { notReviewed: true } : {}),
        };
    }

    /** A stored body's handle, so the model reads it, sanitized, only when it wants to. */
    private dataHandle(data: unknown): string | undefined {
        if (data === undefined) return undefined;
        return typeof data === 'string'
            ? this.bodies.put({ kind: 'text', value: data })
            : this.bodies.put({ kind: 'json', value: data, contentType: 'application/json' });
    }

    private explorationStep(step: ExplorationStepReport, sanitizer: Sanitizer) {
        return {
            kind: step.kind,
            name: step.name,
            ...(Object.keys(step.inputs).length ? { inputs: sanitizer.sanitizeJson(step.inputs) } : {}),
            request: `${step.method} ${sanitizer.sanitizeUrl(step.url)}`,
            status: step.status,
            ...(step.error ? { error: sanitizer.sanitizeText(step.error) } : {}),
            ...(step.data !== undefined ? { body: this.dataHandle(step.data) } : {}),
            ...(step.probes?.length ? {
                probes: step.probes.map(probe => ({ name: probe.name, status: probe.status, ...(probe.data !== undefined ? { body: this.dataHandle(probe.data) } : {}) })),
            } : {}),
        };
    }

    /** A run row's body: a handle to fetch it by, so rows stay small. */
    private runRowBody(body: ShapedBody) {
        if ('handle' in body) return { kind: body.kind, handle: body.handle, bytes: body.bytes };
        const value = 'content' in body ? body.content : undefined;
        return { kind: body.kind, handle: this.bodies.put({ kind: body.kind, value, contentType: body.contentType }) };
    }

    private static selectedBody(request: ApiRequest, sanitizer: Sanitizer): unknown {
        const body = request.Body;
        const selectedName = ApiRequestCommon.selectedBodyVersionName(request);
        const selected = ApiRequestCommon.isLegacyFlatBody(body)
            ? { type: body!.get('type'), content: body!.get('content') }
            : selectedName !== undefined ? ApiRequestCommon.readBodyVersion(body!.get(selectedName)) : undefined;
        if (!selected || !selected.type || selected.type === ApiBodyType.NONE) return undefined;

        const type = String(selected.type);
        if (type === ApiBodyType.FORM_URLENCODED || type === ApiBodyType.FORM_DATA) {
            const fields = Object.fromEntries(ApiRequestCommon.readFormEntries(selected.content));
            return { type, fields: sanitizer.sanitizeJson(fields) };
        }
        const contentType = type === ApiBodyType.JSON ? 'application/json' : type === ApiBodyType.XML ? 'application/xml' : 'text/plain';
        return { type, content: sanitizer.sanitizeBody(String(selected.content ?? ''), contentType) };
    }
    //#endregion

    //#region constructor
    constructor(options: ModelViewsOptions) {
        this.ids = options.ids;
        this.bodies = options.bodies;
    }
    //#endregion

    //#region public
    /** A collection's tree, with an id for each request and URLs as written. */
    public collection(collection: CollectionSummary, sanitizer: Sanitizer): unknown {
        return {
            id: collection.id,
            name: collection.name,
            ...(collection.variableNames.length ? { variables: collection.variableNames } : {}),
            ...(collection.secretNames.length ? { secretVariables: collection.secretNames } : {}),
            ...(collection.requests.length ? { requests: this.requests(collection.requests, sanitizer) } : {}),
            ...(collection.folders.length ? { folders: collection.folders.map(f => this.folder(f, sanitizer)) } : {}),
            ...(collection.plans?.length ? { executionPlans: collection.plans.map(plan => ModelViews.plan(plan)) } : {}),
            ...(collection.suites?.length ? { invariantSuites: collection.suites.map(suite => ModelViews.suite(suite)) } : {}),
        };
    }

    /** A collection run: a summary, and small rows whose bodies are read on demand. */
    public run(run: CollectionRunResult, sanitizer: Sanitizer) {
        return {
            summary: {
                total: run.totalRequests, passed: run.passed, failed: run.failed, skipped: run.skipped,
                iterations: run.iterations ?? 1, durationMs: Math.round(run.totalDurationMs),
                ...(run.folderPath?.length ? { folder: run.folderPath.join(' / ') } : {}),
                ...(run.planName !== undefined ? { plan: run.planName, planId: run.planId } : {}),
            },
            results: run.results.filter(Boolean).map(result => {
                const shaped = shapeResponse(result.response, sanitizer, this.bodies);
                return {
                    name: result.requestName,
                    folder: result.folderPath.join(' / ') || undefined,
                    iteration: result.iteration,
                    ...(result.stepIndex !== undefined ? { step: result.stepIndex + 1 } : {}),
                    ...(result.repeat && result.repeat > 1 ? { repeat: result.repeat } : {}),
                    ...(result.skipped
                        ? { skipped: true, reason: result.skipReason }
                        : {
                            status: shaped.status, ok: shaped.ok, durationMs: Math.round(result.durationMs),
                            tests: shaped.tests, error: shaped.error ?? shaped.scriptError,
                            body: shaped.body ? this.runRowBody(shaped.body) : undefined,
                        }),
                };
            }),
        };
    }

    /**
     * An exploration: its outcome, and the shortest sequence that broke a
     * rule, with bodies read on demand. Rule messages can quote values from
     * responses, so they are sanitized like any other text.
     */
    public exploration(result: ExplorationResult, sanitizer: Sanitizer) {
        const failure = result.failure;
        return {
            suite: result.suiteName,
            outcome: result.outcome,
            seed: result.seed,
            requests: result.calls,
            sequences: result.sequences,
            rulesChecked: result.rulesChecked,
            durationMs: Math.round(result.durationMs),
            ...(result.error ? { error: sanitizer.sanitizeText(result.error) } : {}),
            ...(result.replayed.length ? {
                savedFailures: result.replayed.map(replay => ({
                    rule: replay.rule,
                    stillBroken: replay.stillBroken,
                    ...(replay.message ? { message: sanitizer.sanitizeText(replay.message) } : {}),
                })),
            } : {}),
            ...(failure ? {
                broken: {
                    rule: failure.rule,
                    message: sanitizer.sanitizeText(failure.message),
                    reproducible: failure.reproducible,
                    brokeOnReplay: `${failure.confirmations.broke} of ${failure.confirmations.of}`,
                    actionsBeforeShrinking: failure.originalActions,
                    steps: failure.report.map(step => this.explorationStep(step, sanitizer)),
                },
            } : {}),
        };
    }

    /**
     * How a saved request is defined. Templates are shown as written,
     * sanitized: a URL like `{{baseUrl}}/users` tells the model the shape
     * without the environment's values.
     */
    public static request(request: ApiRequest, sanitizer: Sanitizer, stored?: unknown): unknown {
        const headers: Record<string, string> = {};
        request.Headers.forEach((key, value) => { headers[key] = String(value ?? ''); });
        const query: Record<string, string> = {};
        request.QueryParams.forEach((key, value) => { query[key] = String(value ?? ''); });

        const versions = request.Body && !ApiRequestCommon.isLegacyFlatBody(request.Body) ? request.Body.keys() : [];
        const selectedBody = ModelViews.selectedBody(request, sanitizer);
        const authType = String((request.Auth as { type?: unknown })?.type ?? ApiAuthType.NONE);
        const script = request.RequestScript;
        const scriptVersions = request.Script?.keys() ?? [];

        return {
            name: request.Name,
            method: request.Verb,
            url: sanitizer.sanitizeUrl(request.URL),
            headers: sanitizer.sanitizeHeaders(headers),
            query: sanitizer.sanitizeJson(query),
            // Not "authType": the final sanitizer pass treats any auth-named key as secret.
            authentication: authType === ApiAuthType.INHERIT ? 'inherited from its folder or collection' : authType,
            ...(versions.length ? { bodyVersions: versions, selectedBodyVersion: ApiRequestCommon.selectedBodyVersionName(request) } : {}),
            ...(selectedBody ? { body: selectedBody } : {}),
            // Scripts are shown sanitized, so the model can edit them in full.
            ...(script.preRequestScript?.trim() ? { preRequestScript: sanitizer.sanitizeText(script.preRequestScript) } : {}),
            ...(script.postRequestScript?.trim() ? { testScript: sanitizer.sanitizeText(script.postRequestScript) } : {}),
            ...(scriptVersions.length
                ? {
                    scriptVersion: request.SelectedScriptVersion,
                    scriptVersions,
                    selectedScriptVersion: (stored as { SelectedScriptVersion?: string } | undefined)?.SelectedScriptVersion ?? scriptVersions[0],
                }
                : {}),
            ...(request.AssistantEdited ? { scriptsEditedByAssistant: 'not yet reviewed by the user' } : {}),
        };
    }
    //#endregion
}
