/**
 * Writes the agent guide into an instructions file, such as AGENTS.md: shared
 * by `orpheus agent-guide --write` and the app's Command line dialog.
 */
import fs from 'node:fs';
import { AgentGuideCommon, type AgentGuideChange } from '../../shared/common/agentGuide';

/** Creates the file, or adds the guide to it, or replaces the copy written before. */
export function writeAgentGuide(file: string): AgentGuideChange {
    let existing: string | undefined;
    try {
        if (!fs.statSync(file).isFile()) throw new Error(`${file} is not a file.`);
        existing = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const { text, change } = AgentGuideCommon.merge(existing);
    if (change !== 'unchanged') fs.writeFileSync(file, text, 'utf8');
    return change;
}
