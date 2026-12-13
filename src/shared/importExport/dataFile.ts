/**
 * Parses the CSV and JSON data files that drive a data-driven collection run.
 *
 * One row becomes one iteration, and each row's keys become request variables
 * for that iteration.
 */

import { ErrorCommon } from '../common/errorCommon';

export type DataRow = Record<string, unknown>;

export class DataRows {
    //#region private
    /**
     * Splits one CSV line, honouring quoted fields and escaped quotes.
     *
     * Written by hand rather than pulled from a dependency: the grammar is small,
     * and the alternative is a new runtime dependency for one screen's worth of code.
     */
    private static splitCsvLine(line: string): string[] {
        const fields: string[] = [];
        let current = '';
        let inQuotes = false;

        for (let i = 0; i < line.length; i++) {
            const char = line[i];

            if (inQuotes) {
                if (char === '"') {
                    // A doubled quote inside a quoted field is a literal quote.
                    if (line[i + 1] === '"') {
                        current += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    current += char;
                }
                continue;
            }

            if (char === '"') {
                inQuotes = true;
            } else if (char === ',') {
                fields.push(current);
                current = '';
            } else {
                current += char;
            }
        }

        fields.push(current);
        return fields;
    }

    /** Splits CSV text into lines, keeping newlines that sit inside quoted fields. */
    private static splitCsvRecords(text: string): string[] {
        const records: string[] = [];
        let current = '';
        let inQuotes = false;

        for (let i = 0; i < text.length; i++) {
            const char = text[i];

            if (char === '"') {
                // Track quote state so a newline inside quotes does not split.
                if (inQuotes && text[i + 1] === '"') {
                    current += '""';
                    i++;
                    continue;
                }
                inQuotes = !inQuotes;
                current += char;
                continue;
            }

            if (!inQuotes && (char === '\n' || char === '\r')) {
                // Consume the \n of a \r\n pair.
                if (char === '\r' && text[i + 1] === '\n') i++;
                records.push(current);
                current = '';
                continue;
            }

            current += char;
        }

        if (current !== '') records.push(current);
        return records;
    }

    /**
     * Converts a CSV field to a number or boolean when it unambiguously is one.
     *
     * Everything else stays a string; guessing wrong on an id like `007` or a
     * version like `1.10` causes worse problems than leaving it alone, so only
     * exact round-trips are converted.
     */
    private static coerce(value: string): unknown {
        const trimmed = value.trim();
        if (trimmed === '') return '';
        if (trimmed === 'true') return true;
        if (trimmed === 'false') return false;
        if (trimmed === 'null') return null;

        const asNumber = Number(trimmed);
        if (!Number.isNaN(asNumber) && String(asNumber) === trimmed) return asNumber;

        return value;
    }
    //#endregion

    //#region public
    /**
     * Parses CSV text whose first record is a header row.
     *
     * @throws When the file has no header row.
     */
    public static parseCsv(text: string): DataRow[] {
        const records = DataRows.splitCsvRecords(text).filter(record => record.trim() !== '');
        if (records.length === 0) {
            throw new Error('The CSV file is empty.');
        }

        const headers = DataRows.splitCsvLine(records[0]).map(header => header.trim());
        if (headers.every(header => header === '')) {
            throw new Error('The CSV file has no usable header row.');
        }

        return records.slice(1).map(record => {
            const fields = DataRows.splitCsvLine(record);
            const row: DataRow = {};
            headers.forEach((header, index) => {
                if (!header) return;
                row[header] = DataRows.coerce(fields[index] ?? '');
            });
            return row;
        });
    }

    /**
     * Parses a JSON data file.
     *
     * Accepts either a top-level array of objects or a single object, which is
     * treated as a one-iteration run.
     *
     * @throws When the payload is not an array of objects.
     */
    public static parseJson(text: string): DataRow[] {
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (error) {
            throw new Error(`The JSON data file could not be parsed: ${ErrorCommon.messageOf(error, 'unknown error')}`);
        }

        const rows = Array.isArray(parsed) ? parsed : [parsed];

        if (!rows.every(row => row && typeof row === 'object' && !Array.isArray(row))) {
            throw new Error('A JSON data file must contain an array of objects.');
        }

        return rows as DataRow[];
    }

    public static parse(content: string, extension: string): DataRow[] {
        return extension.toLowerCase() === '.csv' ? DataRows.parseCsv(content) : DataRows.parseJson(content);
    }
    //#endregion
}
