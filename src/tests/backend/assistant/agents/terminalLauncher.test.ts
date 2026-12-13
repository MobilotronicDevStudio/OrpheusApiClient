import { describe, expect, it } from 'vitest'
import { TerminalLauncher, windowsQuote } from '@/backend/assistant/agents/terminalLauncher'

const command = { executable: '/home/me/.local/bin/claude', args: ['auth', 'login'] }

describe('TerminalLauncher.plan', () => {
  it('opens the program in a new console on Windows, passing it only in environment variables', () => {
    const plan = TerminalLauncher.plan({ executable: 'C:\\Program Files\\claude.exe', args: ['auth', 'with space'] }, 'win32')
    expect(plan).toMatchObject({ kind: 'startProcess', executable: 'powershell.exe' })
    if (plan.kind !== 'startProcess') return
    expect(plan.env).toEqual({ ORPHEUS_TERMINAL_PROGRAM: 'C:\\Program Files\\claude.exe', ORPHEUS_TERMINAL_ARGUMENTS: 'auth "with space"' })
    // The script is the same whatever the program: nothing configured becomes code.
    expect(plan.args.join(' ')).not.toContain('claude')
  })

  it.runIf(process.platform === 'win32')('quotes arguments so a Windows program gets them back unchanged', async () => {
    const words = ['plain', 'with space', 'quote"inside', 'ends\\', 'C:\\dir with space\\', 'back\\\\"slash', '']
    const { spawnSync } = await import('node:child_process')
    // One command line, as Start-Process passes it on.
    const script = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))'
    const run = spawnSync(process.execPath, ['-e', windowsQuote(script), ...words.map(windowsQuote)], { windowsVerbatimArguments: true, argv0: windowsQuote(process.execPath), encoding: 'utf8' })
    expect(JSON.parse(run.stdout)).toEqual(words)
  })

  it('opens Terminal on macOS with a script that quotes every word', () => {
    const plan = TerminalLauncher.plan({ executable: "/Users/o'neil/bin/claude", args: ['auth', 'login; rm -rf ~'] }, 'darwin')
    expect(plan).toMatchObject({ kind: 'script', opener: 'open', openerArgs: ['-a', 'Terminal'] })
    expect(plan.kind === 'script' && plan.script).toBe(`#!/bin/sh\n'/Users/o'\\''neil/bin/claude' 'auth' 'login; rm -rf ~'\n`)
  })

  it('uses the first Linux terminal found, with its own way of taking a program', () => {
    const found = (names: string[]) => (name: string) => names.includes(name) ? `/usr/bin/${name}` : undefined
    expect(TerminalLauncher.plan(command, 'linux', found(['xterm', 'gnome-terminal'])))
      .toEqual({ kind: 'emulator', executable: '/usr/bin/gnome-terminal', args: ['--', command.executable, 'auth', 'login'] })
    expect(TerminalLauncher.plan(command, 'linux', found(['kitty'])))
      .toEqual({ kind: 'emulator', executable: '/usr/bin/kitty', args: [command.executable, 'auth', 'login'] })
  })

  it('says so when Linux has no terminal', () => {
    expect(TerminalLauncher.plan(command, 'linux', () => undefined)).toEqual({ kind: 'none' })
  })
})
