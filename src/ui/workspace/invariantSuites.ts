import type { ApiCollection } from '@shared/models/api/apiCollection';
import { IdCommon } from '@shared/common/idCommon';
import { InvariantSuite, type SavedFailure } from '@shared/models/api/invariantSuite';
import { InvariantCommon } from '@shared/invariants/invariantCommon';
import type { ExplorationFailure } from '@shared/types/explorationTypes';
import type { SuiteNameProblem } from './suiteDraft';

/** The part of the workspace the actions keep in step with the suites. */
export interface SuiteTabsView {
    openSuite(collection: ApiCollection, suite: InvariantSuite): void;
    closeSuite(suite: InvariantSuite): void;
    adoptSuiteName(suite: InvariantSuite): void;
}

export interface InvariantSuiteActionsOptions {
    save: (collection: ApiCollection) => Promise<void>;
    view: () => SuiteTabsView | null | undefined;
    /** The name a duplicate starts from, before it is made unique. */
    copyName: (name: string) => string;
}

/**
 * Creating, renaming, duplicating and deleting a collection's invariant
 * suites, and keeping the failures they found. Each saves the collection
 * and keeps the open suite tabs in step.
 */
export class InvariantSuiteActions {
    //#region private
    private readonly options: InvariantSuiteActionsOptions;

    /** @throws {Error} when the name is empty or another suite has it. */
    private requireName(collection: ApiCollection, name: string, except?: InvariantSuite): string {
        const problem = this.nameProblem(collection, name, except);
        if (problem) throw new Error(problem === 'empty' ? 'A suite needs a name.' : `A suite named "${name.trim()}" already exists.`);
        return name.trim();
    }

    /** The suite as the collection holds it, which is what the tabs compare against. */
    private stored(collection: ApiCollection, id: string): InvariantSuite {
        return collection.InvariantSuites.find(suite => suite.Id === id)!;
    }
    //#endregion

    //#region constructor
    constructor(options: InvariantSuiteActionsOptions) {
        this.options = options;
    }
    //#endregion

    //#region public
    /** Why a name cannot be used, ignoring case; null when it can. */
    public nameProblem(collection: ApiCollection, name: string, except?: InvariantSuite): SuiteNameProblem | null {
        if (!name.trim()) return 'empty';
        return InvariantCommon.isNameTaken(collection, name, except?.Id) ? 'taken' : null;
    }

    /**
     * Adds an empty suite and opens it.
     *
     * @throws {Error} when the name is empty or taken.
     */
    public async create(collection: ApiCollection, name: string): Promise<InvariantSuite> {
        const suite = new InvariantSuite(this.requireName(collection, name));
        collection.InvariantSuites.push(suite);
        const stored = this.stored(collection, suite.Id);
        this.options.view()?.openSuite(collection, stored);
        await this.options.save(collection);
        return stored;
    }

    /** @throws {Error} when the name is empty or another suite has it. */
    public async rename(collection: ApiCollection, suite: InvariantSuite, name: string): Promise<void> {
        suite.Name = this.requireName(collection, name, suite);
        this.options.view()?.adoptSuiteName(suite);
        await this.options.save(collection);
    }

    /** Copies a suite as saved, under a free name, right after it, and opens the copy. */
    public async duplicate(collection: ApiCollection, suite: InvariantSuite): Promise<InvariantSuite> {
        const copy = InvariantSuite.copyOf(suite, InvariantCommon.uniqueName(collection, this.options.copyName(suite.Name)));
        const index = collection.InvariantSuites.indexOf(suite);
        collection.InvariantSuites.splice(index === -1 ? collection.InvariantSuites.length : index + 1, 0, copy);
        const stored = this.stored(collection, copy.Id);
        this.options.view()?.openSuite(collection, stored);
        await this.options.save(collection);
        return stored;
    }

    /** Deletes a suite, closing its tab without asking about unsaved edits. */
    public async remove(collection: ApiCollection, suite: InvariantSuite): Promise<void> {
        const index = collection.InvariantSuites.indexOf(suite);
        if (index === -1) return;
        collection.InvariantSuites.splice(index, 1);
        this.options.view()?.closeSuite(suite);
        await this.options.save(collection);
    }

    /** Keeps a failure an exploration found, so every later run checks it first. */
    public async saveFailure(collection: ApiCollection, suite: InvariantSuite, failure: ExplorationFailure, seed: number): Promise<SavedFailure> {
        const saved: SavedFailure = {
            Id: IdCommon.newId(),
            Rule: failure.rule,
            Steps: JSON.parse(JSON.stringify(failure.steps)),
            Seed: seed >>> 0,
            FoundAt: new Date().toISOString(),
        };
        suite.SavedFailures.push(saved);
        await this.options.save(collection);
        return saved;
    }

    public async removeFailure(collection: ApiCollection, suite: InvariantSuite, id: string): Promise<void> {
        const index = suite.SavedFailures.findIndex(failure => failure.Id === id);
        if (index === -1) return;
        suite.SavedFailures.splice(index, 1);
        await this.options.save(collection);
    }

    /** Whether the suite already keeps a failure with the same steps. */
    public static isSaved(suite: InvariantSuite, failure: ExplorationFailure): boolean {
        const steps = JSON.stringify(failure.steps);
        return suite.SavedFailures.some(saved => saved.Rule === failure.rule && JSON.stringify(saved.Steps) === steps);
    }
    //#endregion
}
