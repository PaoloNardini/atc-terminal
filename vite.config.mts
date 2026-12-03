import { defineConfig, loadEnv } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const env = loadEnv(mode, root, '')
  const backend = `http://127.0.0.1:${env.PORT || 8080}`
  return {
    root: fileURLToPath(new URL('./resources', import.meta.url)),
    envDir: root,
    publicDir: 'static',
    build: {
      outDir: fileURLToPath(new URL('./dist-client', import.meta.url)),
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id.includes('/node_modules/') &&
              /\/dockview(?:-core)?\//.test(id)
            )
              return 'dockview'
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5174,
      strictPort: true,
      proxy: {
        '/api': { target: backend },
        '/socket.io': { target: backend, ws: true },
        '/healthcheck': { target: backend },
      },
    },
  }
})
