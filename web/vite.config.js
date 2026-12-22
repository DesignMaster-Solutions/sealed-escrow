import { defineConfig } from 'vite';

// GitHub Pages serves docs/, so the built app lives at /sealed-escrow/app/.
export default defineConfig({
  base: './',
  build: { outDir: '../docs/app', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 6000 },
});
