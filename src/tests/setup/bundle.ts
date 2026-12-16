import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../../..', import.meta.url))

/** Bundles a program a test starts outside Vitest, where TypeScript can't be loaded. */
export async function bundle(entry: string, outDir: string, fileName: string): Promise<string> {
  await build({
    configFile: false,
    logLevel: 'error',
    root,
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      rollupOptions: { external: ['electron'], output: { entryFileNames: fileName } },
    },
    ssr: { noExternal: true },
  })
  return join(outDir, fileName)
}
