import { Worker } from 'node:worker_threads'
import { inject } from 'vitest'
import { ScriptHost } from '@/backend/scripting/scriptHost'

/** A script host on the worker built for this test run, for code that runs scripts. */
export const testScripts = new ScriptHost(() => new Worker(inject('scriptWorkerPath'), { execArgv: [] }))
