import { defineConfig } from 'vite'
import macros from 'unplugin-parcel-macros'

export default defineConfig({
  root: 'web-src',
  base: './',
  plugins: [
    // Spectrum 2 style() macros run at build time; this plugin must come first.
    macros.vite(),
    {
      name: 'exclude-private-pricing-snapshot',
      moduleParsed(module) {
        if (module.id.replaceAll('\\', '/').endsWith('/src/cache/snapshot.json')) {
          throw new Error('A private pricing snapshot must never be embedded in the public admin UI bundle')
        }
      }
    }
  ],
  build: {
    outDir: '../dist/web', emptyOutDir: false, target: ['es2022'],
    rollupOptions: {
      output: {
        // Atomic Spectrum CSS overlaps heavily between components, so one shared bundle is smaller.
        manualChunks(id) {
          if (/macro-(.*)\.css$/.test(id) || /@react-spectrum\/s2\/.*\.css$/.test(id)) return 's2-styles'
        }
      }
    }
  }
})
