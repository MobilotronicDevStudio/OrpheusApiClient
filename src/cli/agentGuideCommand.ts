/**
 * `orpheus agent-guide`: instructions for coding agents (Claude Code, Codex,
 * Copilot CLI, Gemini CLI) on using Orpheus from their shell. Printed as
 * Markdown, or written into a project's AGENTS.md or CLAUDE.md.
 */

import { writeAgentGuide } from '../backend/commandLine/agentGuideFile';
import { AGENT_GUIDE, type AgentGuideChange } from '../shared/common/agentGuide';
import { ErrorCommon } from '../shared/common/errorCommon';
import { CliCommand } from './cliCommand';
import { CliError } from './cliFiles';

export const AGENT_GUIDE_HELP = `Usage: orpheus agent-guide [options]

Prints instructions for coding agents, such as Claude Code and Codex, on using
these commands. Agents read them from a project's AGENTS.md or CLAUDE.md.

Options:
      --write <file>   Put the instructions in this file instead, such as
                       AGENTS.md (repeatable). A new file is created. In an
                       existing one they go at the end, or replace the copy
                       written before, and the rest is left as it was.
  -h, --help           Show this help
`;

const DONE: Record<AgentGuideChange, string> = {
    created: 'Created',
    added: 'Added the guide to',
    updated: 'Updated the guide in',
    unchanged: 'The guide is current in',
};

const OPTIONS = { write: { type: 'string', multiple: true } } as const;

export class AgentGuideCommand extends CliCommand<typeof OPTIONS> {
    //#region protected
    protected readonly options = OPTIONS;

    protected async execute(): Promise<number> {
        if (this.positionals.length) throw new CliError(`Unexpected "${this.positionals[0]}". To write the guide to a file, use --write <file>.`);
        if (!this.values.write?.length) {
            this.io.out(AGENT_GUIDE);
            return 0;
        }

        for (const name of this.values.write) {
            const file = this.resolve(name);
            let change: AgentGuideChange;
            try {
                change = writeAgentGuide(file);
            } catch (error) {
                throw new CliError(`Can't write the guide: ${ErrorCommon.messageOf(error)}`);
            }
            this.io.out(`${DONE[change]} ${file}
`);
        }
        return 0;
    }
    //#endregion

    //#region public
    public readonly help = AGENT_GUIDE_HELP;
    //#endregion
}
