import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron/simple'

const src = (dir: string) => fileURLToPath(new URL(`./src/${dir}`, import.meta.url))

export default defineConfig(({ command }) => {
  // Released builds are minified, with source maps kept out of the code and out of the installers
  // (see electron-builder.json5) so stack traces can still be decoded. `pnpm dev` stays readable.
  const release = command === 'build'
  const output = release ? { minify: 'esbuild', sourcemap: 'hidden' } as const : {}

  return {
    publicDir: 'src/media-assets',
    resolve: {
      alias: {
        '@shared': src('shared'),
        '@': src(''),
      },
    },
    build: {
      ...output,
      chunkSizeWarningLimit: 1000,
    },
    plugins: [
      vue(),
      electron({
        main: {
          // Scripts run on worker threads, which load scriptWorker.js from next to the main entry.
          // CLIs in WSL start mcpBridgeMain.js from there too, to reach the assistant's tools.
          entry: ['src/backend/index.ts', 'src/backend/scripting/scriptWorker.ts', 'src/backend/assistant/mcpBridgeMain.ts'],
          vite: {
            build: {
              ...output,
              outDir: 'dist-electron/main',
              rollupOptions: {
                external: ['bufferutil', 'utf-8-validate'],
                onwarn(warning, warn) {
                  if (warning.code === 'INVALID_ANNOTATION' && warning.id?.includes('node_modules')) return
                  warn(warning)
                },
              },
            },
          },
        },
        preload: {
          input: 'src/preload/index.ts',
          vite: {
            build: {
              ...output,
              outDir: 'dist-electron/preload',
              rollupOptions: {
                output: {
                  format: 'cjs',
                  entryFileNames: '[name].cjs',
                },
              },
            },
          },
        },
      }),
    ],
  }
})
