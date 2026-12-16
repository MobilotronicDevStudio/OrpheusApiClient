// A stand-in for wsl.exe, run through Node by the tests: one distribution,
// "Ubuntu", with the fake Claude Code, Codex and Copilot installed.
//
// Like wsl.exe, it refuses empty arguments and passes on only the variables
// named in WSLENV. The host's shell scripts are recognized by what they do
// and answered, not run: tests also run where there is no POSIX shell.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROGRAMS = {
    '/home/me/.local/bin/claude': 'fakeClaude.mjs',
    '/home/me/.local/bin/codex': 'fakeCodex.mjs',
    '/home/me/.local/bin/copilot': 'fakeCopilot.mjs',
};
const args = process.argv.slice(2);

function fail(code) {
    console.log(`Error code: Wsl/Service/${code}`);
    process.exit(-1);
}

function answerScript(script, [first, second]) {
    if (script.includes('found=')) {
        const found = Object.keys(PROGRAMS).find(program => (second ? program === second : program.endsWith(`/${first}`))) ?? '';
        console.log(`path=/home/me/.local/bin:/usr/bin\nfound=${found}`);
    } else if (script.includes('mkdir')) {
        console.log(`/home/me/.cache/orpheus-api/${first}`);
    } else if (script.includes('wslpath -u')) {
        if (process.env.FAKE_WSL_NO_INTEROP) process.exit(3);
        console.log(first);
    }
}

/** `env [-u NAME]... [NAME=value]... program args...`, with only the variables WSLENV shares. */
function runWithEnv(command) {
    const shared = (process.env.WSLENV ?? '').split(':').map(name => name.split('/')[0]);
    const kept = Object.entries(process.env).filter(([name]) => shared.includes(name) || /^(FAKE_|SystemRoot$)/i.test(name));
    // Set in the distribution's own profile, whatever Windows has.
    const env = { ...Object.fromEntries(kept), OPENAI_API_KEY: 'sk-from-profile', ANTHROPIC_API_KEY: 'sk-from-profile' };
    const rest = [...command];
    while (rest[0] === '-u') delete env[rest.splice(0, 2)[1]];
    while (/^\w+=/.test(rest[0])) {
        const [, name, value] = rest.shift().match(/^(\w+)=(.*)$/s);
        env[name] = value;
    }
    const [program, ...programArgs] = rest;
    if (!PROGRAMS[program]) process.exit(127);
    const fake = fileURLToPath(new URL(`./${PROGRAMS[program]}`, import.meta.url));
    const child = spawn(process.execPath, [fake, ...programArgs], { env, stdio: 'inherit' });
    child.on('exit', code => process.exit(code ?? 1));
}

if (args.includes('')) fail('E_INVALIDARG');
if (args[0] === '--list') {
    console.log('Ubuntu\r\ndocker-desktop\r\n');
} else {
    const [, distro, , , , program, ...rest] = args;
    if (distro !== 'Ubuntu') fail('WSL_E_DISTRO_NOT_FOUND');
    if (program === 'sh') answerScript(rest[1], rest.slice(3));
    else runWithEnv(rest);
}
