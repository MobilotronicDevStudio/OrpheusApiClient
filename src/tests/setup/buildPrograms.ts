import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    scriptWorkerPath: string
    mcpBridgePath: string
  }
}

const root = fileURLToPath(new URL('../../..', import.meta.url))

async function bundle(entry: string, outDir: string, fileName: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'error',
    root,
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      rollupOptions: { output: { entryFileNames: fileName } },
    },
    ssr: { noExternal: true },
  })
  return join(outDir, fileName)
}

/** Bundles, once per run, what tests start outside Vitest, where TypeScript can't be loaded. */
export default async function setup(project: TestProject) {
  const outDir = mkdtempSync(join(tmpdir(), 'orpheus-test-programs-'))
  project.provide('scriptWorkerPath', await bundle('src/backend/scripting/scriptWorker.ts', outDir, 'scriptWorker.js'))
  project.provide('mcpBridgePath', await bundle('src/backend/assistant/mcpBridgeMain.ts', outDir, 'mcpBridge.mjs'))
  return () => rmSync(outDir, { recursive: true, force: true })
}
