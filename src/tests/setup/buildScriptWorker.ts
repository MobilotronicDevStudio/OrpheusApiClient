import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    scriptWorkerPath: string
  }
}

const root = fileURLToPath(new URL('../../..', import.meta.url))

/** Bundles the script worker once per run, since a worker thread can't load TypeScript. */
export default async function setup(project: TestProject) {
  const outDir = mkdtempSync(join(tmpdir(), 'orpheus-script-worker-'))
  await build({
    configFile: false,
    logLevel: 'error',
    root,
    build: {
      ssr: 'src/backend/scripting/scriptWorker.ts',
      outDir,
      emptyOutDir: false,
      rollupOptions: { output: { entryFileNames: 'scriptWorker.js' } },
    },
    ssr: { noExternal: true },
  })
  project.provide('scriptWorkerPath', join(outDir, 'scriptWorker.js'))
  return () => rmSync(outDir, { recursive: true, force: true })
}
