import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('three/examples/jsm/')) return 'three-examples'
          if (id.includes('/three/')) return 'three-core'
        }
      }
    }
  },
  server: {
    strictPort: true
  }
})

