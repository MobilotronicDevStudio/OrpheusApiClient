import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { bundle } from './bundle'

declare module 'vitest' {
  export interface ProvidedContext {
    scriptWorkerPath: string
    mcpBridgePath: string
  }
}

/** Bundles, once per run, what tests start outside Vitest, where TypeScript can't be loaded. */
export default async function setup(project: TestProject) {
  const outDir = mkdtempSync(join(tmpdir(), 'orpheus-test-programs-'))
  project.provide('scriptWorkerPath', await bundle('src/backend/scripting/scriptWorker.ts', outDir, 'scriptWorker.js'))
  project.provide('mcpBridgePath', await bundle('src/backend/assistant/mcpBridgeMain.ts', outDir, 'mcpBridge.mjs'))
  return () => rmSync(outDir, { recursive: true, force: true })
}
