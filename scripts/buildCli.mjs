// Builds the command line into dist-cli/: two single-file bundles (orpheus.cjs
// and the script worker it starts), then a standalone executable for this
// platform, made with Node's single executable application support. The
// worker is embedded in the executable as an asset.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { inject } from 'postject'
import { bundleCli, outDir, root, version } from './cliBundle.mjs'

fs.rmSync(outDir, { recursive: true, force: true })
await bundleCli()

// "cli" tells these apart from the app's installers, such as OrpheusApi-<version>-win-x64.exe.
const system = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]
if (!system) throw new Error(`Building the executable on ${process.platform} isn't supported.`)
const executable = path.join(outDir, `orpheus-cli-${version}-${system}-${process.arch}${system === 'win' ? '.exe' : ''}`)

const blob = path.join(outDir, 'orpheus.blob')
const config = path.join(outDir, 'sea-config.json')
fs.writeFileSync(config, JSON.stringify({
  main: path.join(outDir, 'orpheus.cjs'),
  output: blob,
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  useSnapshot: false,
  assets: { 'scriptWorker.cjs': path.join(outDir, 'scriptWorker.cjs') },
}, null, 2))
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' })

// The executable is this Node binary with the blob injected into it.
fs.copyFileSync(process.execPath, executable)
fs.chmodSync(executable, 0o755)
if (system === 'mac') execFileSync('codesign', ['--remove-signature', executable])
await inject(executable, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  machoSegmentName: system === 'mac' ? 'NODE_SEA' : undefined,
})
// Apple Silicon won't run an unsigned binary, so it gets an ad hoc signature.
if (system === 'mac') execFileSync('codesign', ['--sign', '-', executable])

fs.rmSync(blob)
fs.rmSync(config)
console.log(`Built ${path.relative(root, executable)} (${(fs.statSync(executable).size / 1048576).toFixed(0)} MB)`)
