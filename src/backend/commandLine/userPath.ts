/**
 * The PATH new terminals get, and on Windows, changing the user's part of it.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';

export interface UserPath {
    /** Whether Orpheus changes the PATH itself (Windows), or the user does. */
    readonly managed: boolean;
    has(folder: string): Promise<boolean>;
    add(folder: string): Promise<void>;
    remove(folder: string): Promise<void>;
}

/**
 * Reads and changes HKCU\Environment's Path the way Windows' own settings do:
 * the raw value, so %VARIABLES% in it stay as they are, written back with its
 * kind; then tells running programs, Explorer among them, that it changed, so
 * terminals opened afterwards get it. The folder and the action come in
 * environment variables, never inside the script.
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$folder = $env:ORPHEUS_PATH_FOLDER
$action = $env:ORPHEUS_PATH_ACTION
$keyName = if ($env:ORPHEUS_PATH_KEY) { $env:ORPHEUS_PATH_KEY } else { 'Environment' }
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($keyName)
try {
  $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
  $normal = { param($entry) [Environment]::ExpandEnvironmentVariables($entry).Trim().TrimEnd('\').ToLowerInvariant() }
  $target = & $normal $folder
  $entries = @($raw -split ';' | Where-Object { $_.Trim() -ne '' })
  $present = @($entries | Where-Object { (& $normal $_) -eq $target }).Count -gt 0
  if ($action -eq 'has') { if ($present) { 'yes' } else { 'no' }; exit 0 }
  if ($action -eq 'add') {
    if ($present) { exit 0 }
    $entries += $folder
  } elseif ($action -eq 'remove') {
    if (-not $present) { exit 0 }
    $entries = @($entries | Where-Object { (& $normal $_) -ne $target })
  } else { throw "Unknown action $action" }
  $key.SetValue('Path', ($entries -join ';'), $kind)
} finally { $key.Close() }
Add-Type -Namespace OrpheusApi -Name Environment -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr window, uint message, System.UIntPtr wParam, string lParam, uint flags, uint timeout, out System.UIntPtr result);'
$result = [System.UIntPtr]::Zero
[void][OrpheusApi.Environment]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
`;

export class WindowsUserPath implements UserPath {
    //#region private
    private run(action: 'has' | 'add' | 'remove', folder: string): Promise<string> {
        const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
        const env = { ...process.env, ORPHEUS_PATH_FOLDER: folder, ORPHEUS_PATH_ACTION: action, ...(this.key ? { ORPHEUS_PATH_KEY: this.key } : {}) };
        return new Promise((resolve, reject) => {
            execFile(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
                { env, windowsHide: true, timeout: 30_000 },
                (error, stdout, stderr) => {
                    if (error) reject(new Error(`Couldn't change the PATH: ${stderr.trim() || error.message}`));
                    else resolve(stdout.trim());
                },
            );
        });
    }
    //#endregion

    //#region constructor
    /** `key` is a registry key under HKCU to use instead of Environment, for tests. */
    constructor(private readonly key?: string) {}
    //#endregion

    //#region public
    public readonly managed = true;

    public async has(folder: string): Promise<boolean> {
        return (await this.run('has', folder)) === 'yes';
    }

    public async add(folder: string): Promise<void> {
        await this.run('add', folder);
    }

    public async remove(folder: string): Promise<void> {
        await this.run('remove', folder);
    }
    //#endregion
}

/**
 * macOS and Linux: ~/.local/bin, which most Linux shells put on the PATH and
 * a Mac user adds in their shell profile. The app only checks its own PATH,
 * which is the login shell's when started from a terminal.
 */
export class PosixUserPath implements UserPath {
    //#region constructor
    constructor(private readonly env: NodeJS.ProcessEnv) {}
    //#endregion

    //#region public
    public readonly managed = false;

    public async has(folder: string): Promise<boolean> {
        const wanted = path.resolve(folder);
        return (this.env.PATH ?? '').split(':').some(entry => entry && path.resolve(entry) === wanted);
    }

    public async add(): Promise<void> {}

    public async remove(): Promise<void> {}
    //#endregion
}
