/**
 * `orpheus suites`: lists the invariant suites of a collection, the names
 * and ids `orpheus explore --suite` takes.
 */

import type { ApiCollection } from '../shared/models/api/apiCollection';
import { InvariantCommon } from '../shared/invariants/invariantCommon';
import { CollectionListCommand } from './collectionListCommand';

export const SUITES_HELP = `Usage: orpheus suites <collection> [options]

Lists the invariant suites of an Orpheus collection.

Options:
      --json      Print the list as JSON
  -h, --help      Show this help
`;

interface SuiteSummary {
    id: string;
    name: string;
    actions: number;
    rules: string[];
    preset: string;
    savedFailures: number;
    problems: string[];
}

export class SuitesCommand extends CollectionListCommand<SuiteSummary> {
    //#region protected
    protected readonly listed = 'invariant suites';
    protected readonly columns = ['ID', 'NAME', 'ACTIONS', 'RULES', 'PRESET', 'SAVED FAILURES'];

    protected summaries(collection: ApiCollection): SuiteSummary[] {
        return collection.InvariantSuites.map(suite => ({
            id: suite.Id,
            name: suite.Name,
            actions: suite.Actions.length,
            rules: InvariantCommon.namesOf(suite),
            preset: suite.Settings.Preset,
            savedFailures: suite.SavedFailures.length,
            problems: InvariantCommon.problems(collection, suite),
        }));
    }

    protected row(suite: SuiteSummary): string[] {
        return [
            suite.id,
            suite.problems.length ? `${suite.name} (can't run)` : suite.name,
            String(suite.actions),
            String(suite.rules.length),
            suite.preset,
            String(suite.savedFailures),
        ];
    }
    //#endregion

    //#region public
    public readonly help = SUITES_HELP;
    //#endregion
}
