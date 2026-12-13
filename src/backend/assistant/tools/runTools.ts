/**
 * Tools that send requests, exactly as the user's own buttons do. The user
 * may be asked to approve each run, and every result is cleaned of the
 * secrets the run itself created.
 */
import * as z from 'zod/v4';
import { shapeResponse } from '../../../shared/assistant/responseShaper';
import { ASSISTANT_EXPLORATION_LIMIT, ASSISTANT_PLAN_RUN_LIMIT, type PlanSummary, type SuiteSummary } from '../../../shared/assistant/stateBridgeProtocol';
import { ToolGroup } from './toolGroup';

export class RunTools extends ToolGroup {
    //#region private
    private runRequest(): void {
        this.server.registerTool('run_request', {
            description:
                'Sends a saved request, exactly as the Send button would, and returns the response. ' +
                'The user may be asked to approve it first. Uses the active environment unless one is given.',
            inputSchema: {
                requestId: z.string().describe('Id from list_collections'),
                environmentId: z.string().optional().describe('Id from list_environments'),
                bodyVersion: z.string().optional().describe('Name of a body version from get_request'),
                scriptVersion: z.string().optional().describe('Name of a script version from get_request; the selected one by default'),
            },
            annotations: { readOnlyHint: false, openWorldHint: true },
        }, this.context.guarded<{ requestId: string; environmentId?: string; bodyVersion?: string; scriptVersion?: string }>(async (args, secrets) => {
            const runArgs = {
                ref: this.ids.refFor(args.requestId), environmentId: args.environmentId,
                bodyVersion: args.bodyVersion, scriptVersion: args.scriptVersion,
            };
            await this.context.approve({ tool: 'run_request', args: runArgs });
            const response = await this.context.callUser('runRequest', runArgs);
            return shapeResponse(response, await secrets.afterRun(), this.bodies);
        }));
    }

    private runCollection(): void {
        this.server.registerTool('run_collection', {
            description:
                'Runs a whole collection, or one folder of it, serially — variables set by one ' +
                'request\'s scripts are available to the next. The user may be asked to approve it ' +
                'first. Returns a summary and one row per request; read bodies with read_body.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                folderPath: z.array(z.string()).optional().describe('Folder names from the root, to run one folder'),
                environmentId: z.string().optional(),
                iterations: z.number().int().min(1).max(100).optional(),
                stopOnFirstFailure: z.boolean().optional(),
            },
            annotations: { readOnlyHint: false, openWorldHint: true },
        }, this.context.guarded<{ collectionId: string; folderPath?: string[]; environmentId?: string; iterations?: number; stopOnFirstFailure?: boolean }>(
            async (args, secrets) => {
                await this.context.approve({ tool: 'run_collection', args });
                const run = await this.context.callUser('runCollection', args);
                return this.views.run(run, await secrets.afterRun());
            },
        ));
    }

    private runPlan(): void {
        this.server.registerTool('run_plan', {
            description:
                'Runs one of a collection\'s saved execution plans with its own steps, order, settings, data rows ' +
                'and variables. The user may be asked to approve it first. Runs the plan as saved, against its own ' +
                'environment (else the collection\'s) unless one is given. Steps whose request or folder is gone are ' +
                'skipped. Returns a summary and one row per request, as run_collection does.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                planId: z.string().describe('Id of one of the collection\'s executionPlans, from list_collections'),
                environmentId: z.string().optional().describe('Id from list_environments'),
            },
            annotations: { readOnlyHint: false, openWorldHint: true },
        }, this.context.guarded<{ collectionId: string; planId: string; environmentId?: string }>(async (args, secrets) => {
            const snapshot = await this.bridge.call('snapshot', {});
            const plan: PlanSummary | undefined = snapshot.collections
                .find(collection => collection.id === args.collectionId)?.plans
                ?.find(candidate => candidate.id === args.planId);
            if (!plan) throw new Error('That execution plan does not exist. List the collections again.');
            if (plan.entries > ASSISTANT_PLAN_RUN_LIMIT) {
                throw new Error(`This plan sends ${plan.entries} requests, more than the ${ASSISTANT_PLAN_RUN_LIMIT} a tool may start. Ask the user to run it from the app.`);
            }
            await this.context.approve({ tool: 'run_plan', args });
            const run = await this.context.callUser('runPlan', args);
            return this.views.run(run, await secrets.afterRun());
        }));
    }

    private runSuite(): void {
        this.server.registerTool('run_suite', {
            description:
                'Explores one of a collection\'s saved invariant suites: sends random sequences of its actions, with made-up ' +
                'inputs, and checks its rules after every step. When a rule breaks, returns the shortest sequence found that ' +
                'still breaks it, and whether it broke again on replay. The user is always asked to approve it first. Explores ' +
                'the suite as saved, against its own environment (else the collection\'s), which the user must have allowed ' +
                `to be explored. Spends at most budget requests exploring (the suite's own when omitted, at most ${ASSISTANT_EXPLORATION_LIMIT}); ` +
                'shrinking and confirming a failure send a few more. Read step bodies with read_body.',
            inputSchema: {
                collectionId: z.string().describe('Id from list_collections'),
                suiteId: z.string().describe('Id of one of the collection\'s invariantSuites, from list_collections'),
                budget: z.number().int().min(1).max(ASSISTANT_EXPLORATION_LIMIT).optional().describe('Requests to spend exploring'),
            },
            annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
        }, this.context.guarded<{ collectionId: string; suiteId: string; budget?: number }>(async (args, secrets) => {
            const snapshot = await this.bridge.call('snapshot', {});
            const suite: SuiteSummary | undefined = snapshot.collections
                .find(collection => collection.id === args.collectionId)?.suites
                ?.find(candidate => candidate.id === args.suiteId);
            if (!suite) throw new Error('That invariant suite does not exist. List the collections again.');
            if (suite.problems.length) throw new Error(`The suite cannot run: ${suite.problems.join(' ')}`);
            const budget = args.budget ?? suite.budget;
            if (budget > ASSISTANT_EXPLORATION_LIMIT) {
                throw new Error(`This suite explores with ${budget} requests, more than the ${ASSISTANT_EXPLORATION_LIMIT} a tool may start. Pass a smaller budget, or ask the user to explore it from the app.`);
            }
            // Exploring changes data at random, so it asks even when every run is allowed.
            await this.context.approve({ tool: 'run_suite', args }, { always: true });
            const result = await this.context.callUser('runSuite', args);
            return this.views.exploration(result, await secrets.afterRun());
        }));
    }

    private getLastRun(): void {
        this.server.registerTool('get_last_run', {
            description:
                'Returns the most recent run of a collection in this session, whether the user started it ' +
                'from the runner or a tool did: a summary and one row per request, as run_collection returns. ' +
                'Null when it has not been run.',
            inputSchema: { collectionId: z.string().describe('Id from list_collections') },
            annotations: { readOnlyHint: true, openWorldHint: false },
        }, this.context.guarded<{ collectionId: string }>(async ({ collectionId }, { sanitizer }) => {
            const run = await this.bridge.call('getLastRun', { collectionId });
            return { run: run ? this.views.run(run, sanitizer) : null };
        }));
    }
    //#endregion

    //#region public
    /** Registers the tools, in the order clients list them. */
    public register(): void {
        this.runRequest();
        this.runCollection();
        this.runPlan();
        this.runSuite();
        this.getLastRun();
    }
    //#endregion
}
