import fs from 'node:fs';
import path from 'node:path';
import sea from 'node:sea';
import { Worker } from 'node:worker_threads';
import { ScriptHost } from '../backend/scripting/scriptHost';
import { Cli } from './cli';

/**
 * The script worker's code. Inside the executable it is an embedded asset;
 * run as a plain bundle it sits next to this file. A worker can't load a
 * file from inside the executable, so it always starts from the source.
 */
function scriptWorkerSource(): string {
    if (sea.isSea()) return sea.getAsset('scriptWorker.cjs', 'utf8');
    return fs.readFileSync(path.join(__dirname, 'scriptWorker.cjs'), 'utf8');
}

// Workers start when a script first runs, so commands without scripts never read the source.
const scripts = new ScriptHost(() => new Worker(scriptWorkerSource(), { eval: true }));

new Cli({
    out: text => process.stdout.write(text),
    err: text => process.stderr.write(text),
    color: process.stdout.isTTY === true && !process.env.NO_COLOR,
    cwd: process.cwd(),
    scripts,
}).run(process.argv.slice(2)).then(code => {
    process.exitCode = code;
});
