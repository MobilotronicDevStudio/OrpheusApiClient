/**
 * Reads and writes the files the command line works with: collections,
 * environments, globals and data files, as JSON or YAML.
 */

import fs from 'node:fs';
import path from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import { ApiCollection } from '../shared/models/api/apiCollection';
import { ApiEnvironment } from '../shared/models/api/apiEnvironment';
import { PostmanImporter } from '../shared/importExport/postmanConverter';
import { DataRows, type DataRow } from '../shared/importExport/dataFile';
import { ErrorCommon } from '../shared/common/errorCommon';

/** A problem with the command or its files, as opposed to a failing request. */
export class CliError extends Error {}

export class CliFiles {
    //#region private
    private static isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    private static readText(file: string, what: string): string {
        try {
            return fs.readFileSync(file, 'utf8');
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            throw new CliError(code === 'ENOENT' ? `The ${what} file ${file} does not exist.` : `Can't read the ${what} file ${file}: ${ErrorCommon.messageOf(error)}`);
        }
    }

    /** Postman keeps variables as a list of `{ key, value, enabled }`. */
    private static postmanValues(data: any): Record<string, unknown> {
        return Object.fromEntries(
            (data.values as any[])
                .filter(entry => entry?.key && entry.enabled !== false)
                .map(entry => [entry.key, entry.value ?? '']),
        );
    }

    /** Orpheus files keep variables as a record, or as `{ items }` when copied from the app's state. */
    private static orpheusVariables(variables: unknown): Record<string, unknown> {
        if (!CliFiles.isRecord(variables)) return {};
        return CliFiles.isRecord(variables.items) ? variables.items : variables;
    }

    private static collectionFrom(data: unknown, file: string): ApiCollection {
        if (CliFiles.isPostmanCollection(data)) {
            throw new CliError(`${file} is a Postman collection. Import it into Orpheus and export it as an Orpheus collection to run it here.`);
        }
        if (!CliFiles.isRecord(data) || typeof data.Name !== 'string' || !Array.isArray(data.Requests)) {
            throw new CliError(`${file} is not an Orpheus collection.`);
        }
        return ApiCollection.fromJSON(JSON.stringify(data));
    }
    //#endregion

    //#region public
    /** Parses JSON or YAML; JSON is valid YAML, so one parser reads both. */
    public static readData(file: string, what: string): any {
        const text = CliFiles.readText(file, what);
        try {
            return yamlLoad(text);
        } catch (error) {
            throw new CliError(`The ${what} file ${file} is not valid JSON or YAML: ${ErrorCommon.messageOf(error)}`);
        }
    }

    /** The request ids written in a collection file's data, at any depth. */
    public static storedRequestIds(data: unknown): Set<string> {
        const ids = new Set<string>();
        const walk = (container: unknown) => {
            if (!container || typeof container !== 'object') return;
            const { Requests, Folders } = container as { Requests?: unknown; Folders?: unknown };
            if (Array.isArray(Requests)) {
                for (const request of Requests) {
                    const id = (request as { Id?: unknown } | null)?.Id;
                    if (typeof id === 'string' && id) ids.add(id);
                }
            }
            if (Array.isArray(Folders)) Folders.forEach(walk);
        };
        walk(data);
        return ids;
    }

    public static loadCollection(file: string): ApiCollection {
        return CliFiles.collectionFrom(CliFiles.readData(file, 'collection'), file);
    }

    /** A collection, with the request ids its file stores; ids the loader made up don't last. */
    public static loadCollectionWithIds(file: string): { collection: ApiCollection; storedIds: Set<string> } {
        const data = CliFiles.readData(file, 'collection');
        return { collection: CliFiles.collectionFrom(data, file), storedIds: CliFiles.storedRequestIds(data) };
    }

    /** Whether parsed file data is an Orpheus collection. */
    public static isOrpheusCollection(data: unknown): boolean {
        return CliFiles.isRecord(data) && typeof data.Name === 'string' && Array.isArray(data.Requests);
    }

    /** Whether parsed file data is a Postman collection. */
    public static isPostmanCollection(data: unknown): boolean {
        return CliFiles.isRecord(data) && (Array.isArray(data.item) || CliFiles.isRecord(data.info));
    }

    public static loadEnvironment(file: string): ApiEnvironment {
        const data = CliFiles.readData(file, 'environment');
        if (CliFiles.isRecord(data) && Array.isArray(data.values)) return PostmanImporter.importEnvironment(data);
        if (!CliFiles.isRecord(data) || !('Variables' in data)) {
            throw new CliError(`${file} is not an Orpheus or Postman environment.`);
        }
        return ApiEnvironment.fromObject({ ...data, Variables: CliFiles.orpheusVariables(data.Variables) });
    }

    /** Reads globals saved by Orpheus or exported from Postman, or a plain record of names and values. */
    public static loadGlobals(file: string): Record<string, unknown> {
        const data = CliFiles.readData(file, 'globals');
        if (CliFiles.isRecord(data) && Array.isArray(data.values)) return CliFiles.postmanValues(data);
        if (CliFiles.isRecord(data) && 'Variables' in data) return CliFiles.orpheusVariables(data.Variables);
        if (CliFiles.isRecord(data)) return data;
        throw new CliError(`${file} does not hold global variables.`);
    }

    /** Reads a CSV or JSON data file, one row per iteration. */
    public static loadDataRows(file: string): DataRow[] {
        const text = CliFiles.readText(file, 'data');
        try {
            return DataRows.parse(text, path.extname(file));
        } catch (error) {
            throw new CliError(`The data file ${file} could not be read: ${ErrorCommon.messageOf(error)}`);
        }
    }

    public static writeOutput(file: string, content: string): void {
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, content, 'utf8');
        } catch (error) {
            throw new CliError(`Can't write ${file}: ${ErrorCommon.messageOf(error)}`);
        }
    }
    //#endregion
}
