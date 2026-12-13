import type { TraceStep } from '../models/api/invariantSuite';
import type { CollectionRunOptions } from './collectionRunTypes';

export interface ExplorationOptions {
    suiteId: string;
    /** Overrides the suite's settings. */
    seed?: number;
    budget?: number;
    stepsPerSequence?: number;
    inRangeOnly?: boolean;
    /** Only checks the saved failures again, without exploring. */
    replayOnly?: boolean;
    /**
     * Explores although the environment doesn't allow it. Only for an
     * explicit choice of the user's, such as the command line's
     * --allow-exploration.
     */
    overrideEnvironment?: boolean;
    globals?: Record<string, unknown>;
    egress?: CollectionRunOptions['egress'];
    /** Tags progress events, so a renderer running several explorations can tell them apart. */
    runId?: string;
}

export type ExplorationPhase = 'replaying' | 'exploring' | 'shrinking' | 'confirming';

export interface ExplorationProgress {
    runId?: string;
    phase: ExplorationPhase;
    /** Requests sent so far, in every phase. */
    calls: number;
    /** Most requests the exploring phase may send. */
    budget: number;
    sequences: number;
    rulesChecked: number;
}

/** One step of a reported sequence, with the values its inputs actually got. */
export interface ExplorationStepReport {
    id: number;
    kind: 'setup' | 'action';
    name: string;
    requestId: string;
    inputs: Record<string, unknown>;
    method: string;
    url: string;
    status: number;
    statusText: string;
    error?: string;
    durationMs: number;
    data?: unknown;
    probes?: { name: string; status: number; data?: unknown }[];
}

export interface ExplorationFailure {
    rule: string;
    message: string;
    /** The shortest sequence found that still breaks the rule, setup included, ready to save. */
    steps: TraceStep[];
    report: ExplorationStepReport[];
    /** Actions in the sequence that first broke the rule, before shrinking. */
    originalActions: number;
    /** How many of the confirming replays broke the rule again. */
    confirmations: { broke: number; of: number };
    reproducible: boolean;
}

export interface ReplayedFailure {
    id: string;
    rule: string;
    stillBroken: boolean;
    message?: string;
}

export interface ExplorationResult {
    suiteId: string;
    suiteName: string;
    collectionName: string;
    seed: number;
    outcome: 'passed' | 'broken' | 'stopped' | 'error';
    calls: number;
    sequences: number;
    rulesChecked: number;
    durationMs: number;
    replayed: ReplayedFailure[];
    failure?: ExplorationFailure;
    /** Why the exploration couldn't go on, when the outcome is `error`. */
    error?: string;
}
