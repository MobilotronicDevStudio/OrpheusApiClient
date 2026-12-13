// Bundles the command line into dist-cli/: orpheus.cjs and the script worker
// it starts, each a single CommonJS file with every dependency inside. The
// standalone executable is built from them (buildCli.mjs), and the app ships
// them for the orpheus command it puts on the PATH (bundleCliForApp.cjs).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

export const root = fileURLToPath(new URL('..', import.meta.url))
export const outDir = path.join(root, 'dist-cli')
export const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

const bundle = (entry, fileName) => build({
  configFile: false,
  logLevel: 'warn',
  root,
  define: { __ORPHEUS_VERSION__: JSON.stringify(version) },
  build: {
    ssr: entry,
    outDir,
    emptyOutDir: false,
    target: 'node22',
    minify: 'esbuild',
    sourcemap: 'hidden',
    rollupOptions: { output: { format: 'cjs', entryFileNames: fileName, inlineDynamicImports: true } },
  },
  ssr: { noExternal: true },
})

export async function bundleCli() {
  await bundle('src/cli/index.ts', 'orpheus.cjs')
  await bundle('src/backend/scripting/scriptWorker.ts', 'scriptWorker.cjs')
}
