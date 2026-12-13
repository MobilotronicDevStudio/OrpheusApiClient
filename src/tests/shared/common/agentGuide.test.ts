import { describe, expect, it } from 'vitest';
import { AGENT_GUIDE, AgentGuideCommon } from '@shared/common/agentGuide';

const START = '<!-- orpheus:agent-guide -->';
const END = '<!-- /orpheus:agent-guide -->';

describe('AgentGuideCommon.merge', () => {
    it('makes a new file of the guide alone, with its own title', () => {
        const { text, change } = AgentGuideCommon.merge(undefined);
        expect(change).toBe('created');
        expect(text).toBe(`${START}\n${AGENT_GUIDE}${END}\n`);
    });

    it('fills an empty file', () => {
        expect(AgentGuideCommon.merge('\n  \n').change).toBe('added');
    });

    it('adds the guide after what a file says, a heading level down', () => {
        const { text, change } = AgentGuideCommon.merge('# Project\n\nRun tests with pnpm.\n\n\n');
        expect(change).toBe('added');
        expect(text.startsWith(`# Project\n\nRun tests with pnpm.\n\n${START}\n## Using Orpheus from a coding agent\n`)).toBe(true);
        expect(text).toContain('\n### Rules\n');
        expect(text.endsWith(`${END}\n`)).toBe(true);
    });

    it('replaces the copy written before, keeping everything around it', () => {
        const before = `# Project\n\n${START}\n## An older guide\n${END}\n\n## Notes\n\nKeep this.\n`;
        const { text, change } = AgentGuideCommon.merge(before);
        expect(change).toBe('updated');
        expect(text).not.toContain('An older guide');
        expect(text.startsWith(`# Project\n\n${START}\n## Using Orpheus`)).toBe(true);
        expect(text.endsWith(`${END}\n\n## Notes\n\nKeep this.\n`)).toBe(true);
        expect(AgentGuideCommon.merge(text)).toEqual({ text, change: 'unchanged' });
    });

    it('keeps a file’s Windows line endings', () => {
        const { text } = AgentGuideCommon.merge('# Project\r\n\r\nNotes.\r\n');
        expect(text.replace(/\r\n/g, '')).not.toContain('\n');
        expect(AgentGuideCommon.merge(text).change).toBe('unchanged');
    });

    it('adds the guide again when only one marker is left', () => {
        const { text, change } = AgentGuideCommon.merge(`# Project\n${START}\nhalf a guide\n`);
        expect(change).toBe('added');
        expect(text).toContain('half a guide');
        expect(text.match(/Using Orpheus from a coding agent/g)).toHaveLength(1);
        // Updating it later still keeps the text after the stray marker.
        const updated = AgentGuideCommon.merge(text.replace('Using Orpheus', 'Using an older Orpheus'));
        expect(updated.change).toBe('updated');
        expect(updated.text).toContain('half a guide');
    });
});
