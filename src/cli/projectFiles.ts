/**
 * The collections, environments and globals files in a project folder and
 * its subfolders. Variable values are never read out, only their names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isSensitiveName } from '../shared/assistant/sanitizer';
import { ErrorCommon } from '../shared/common/errorCommon';
import { CollectionTreeCommon } from '../shared/models/api/collectionTreeCommon';
import { CliFiles } from './cliFiles';

const EXTENSIONS = new Set(['.json', '.yaml', '.yml']);
const SKIPPED_FOLDERS = new Set(['node_modules']);
const MAX_DEPTH = 8;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Words one of the files this command reads must contain; anything else isn't parsed. */
const HINT = /Requests|Variables|values|postman/;

export interface ListedCollection {
    file: string;
    name: string;
    id: string;
    requests: number;
    plans: string[];
    suites: string[];
}

export interface ListedVariables {
    file: string;
    name?: string;
    variables: string[];
    secretVariables: string[];
}

export interface ProjectListing {
    collections: ListedCollection[];
    environments: ListedVariables[];
    globals: ListedVariables[];
    /** Files that look like ours but can't be used, and why. */
    skipped: { file: string; reason: string }[];
}

type FileKind = 'collection' | 'postman-collection' | 'environment' | 'globals' | undefined;

export class ProjectFiles {
    //#region private
    private readonly folder: string;

    private static isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    private static filesUnder(folder: string, depth = 0): string[] {
        if (depth > MAX_DEPTH) return [];
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(folder, { withFileTypes: true });
        } catch {
            return [];
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        return entries.flatMap(entry => {
            const full = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                return entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name) ? [] : ProjectFiles.filesUnder(full, depth + 1);
            }
            return entry.isFile() && EXTENSIONS.has(path.extname(entry.name).toLowerCase()) ? [full] : [];
        });
    }

    private static kindOf(data: unknown): FileKind {
        if (CliFiles.isOrpheusCollection(data)) return 'collection';
        if (!ProjectFiles.isRecord(data)) return undefined;
        const scope = data._postman_variable_scope;
        if (Array.isArray(data.values)) {
            if (scope === 'globals') return 'globals';
            if (scope === 'environment' || (scope === undefined && typeof data.name === 'string')) return 'environment';
            return undefined;
        }
        if (ProjectFiles.isRecord(data.info) && typeof data.info.schema === 'string' && data.info.schema.includes('postman')) return 'postman-collection';
        if (CliFiles.isPostmanCollection(data) && Array.isArray(data.item)) return 'postman-collection';
        if ('Variables' in data && !('Requests' in data)) return typeof data.Name === 'string' ? 'environment' : 'globals';
        return undefined;
    }

    private static secretNames(names: string[], marked: string[]): string[] {
        return names.filter(name => marked.includes(name) || isSensitiveName(name));
    }
    //#endregion

    //#region constructor
    constructor(folder: string) {
        this.folder = folder;
    }
    //#endregion

    //#region public
    /** What the folder holds. */
    public list(): ProjectListing {
        const listing: ProjectListing = { collections: [], environments: [], globals: [], skipped: [] };
        for (const file of ProjectFiles.filesUnder(this.folder)) {
            const relative = path.relative(this.folder, file).split(path.sep).join('/');
            let text: string;
            try {
                if (fs.statSync(file).size > MAX_FILE_BYTES) continue;
                text = fs.readFileSync(file, 'utf8');
            } catch {
                continue;
            }
            if (!HINT.test(text)) continue;
            let kind: FileKind;
            try {
                kind = ProjectFiles.kindOf(CliFiles.readData(file, 'data'));
            } catch {
                // Not JSON or YAML we can read: package files, configs with comments, and so on.
                continue;
            }
            try {
                if (kind === 'collection') {
                    const collection = CliFiles.loadCollection(file);
                    listing.collections.push({
                        file: relative,
                        name: collection.Name,
                        id: collection.Id,
                        requests: CollectionTreeCommon.countRequests(collection),
                        plans: collection.ExecutionPlans.map(plan => plan.Name),
                        suites: collection.InvariantSuites.map(suite => suite.Name),
                    });
                } else if (kind === 'environment') {
                    const environment = CliFiles.loadEnvironment(file);
                    const variables = environment.Variables.keys();
                    listing.environments.push({ file: relative, name: environment.Name, variables, secretVariables: ProjectFiles.secretNames(variables, environment.Secrets) });
                } else if (kind === 'globals') {
                    const variables = Object.keys(CliFiles.loadGlobals(file));
                    listing.globals.push({ file: relative, variables, secretVariables: ProjectFiles.secretNames(variables, []) });
                } else if (kind === 'postman-collection') {
                    listing.skipped.push({ file: relative, reason: 'A Postman collection. Import it into Orpheus and export it as an Orpheus collection to use it here.' });
                }
            } catch (error) {
                listing.skipped.push({ file: relative, reason: ErrorCommon.messageOf(error) });
            }
        }
        return listing;
    }
    //#endregion
}
