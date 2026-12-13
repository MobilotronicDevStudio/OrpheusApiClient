import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const src = (dir: string) => fileURLToPath(new URL(`./src/${dir}`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@shared': src('shared'),
      '@': src(''),
    },
  },
  test: {
    include: ['src/tests/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['src/tests/setup/buildScriptWorker.ts'],
  },
})
