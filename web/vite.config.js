import { defineConfig } from 'vite';

// Relative base so the built site works from any folder or GitHub Pages path.
// MapLibre and three.js get their own chunks: they rarely change, so a redeploy of the app code
// doesn't make phones download ~1 MB of map engine again.
export default defineConfig({
  base: './',
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('commonjsHelpers')) return 'cjs';  // tiny shared helper: in the maplibre chunk it made the entry wait for MapLibre
          if (id.includes('node_modules/maplibre-gl') && !id.endsWith('.css')) return 'maplibre';  // CSS stays in the entry, so the engine can load lazily
          if (/three\/examples\/jsm\/loaders\/GLTFLoader/.test(id)) return;  // only for the pilot, fetched with its file
          if (id.includes('node_modules/three')) return 'three';
        },
      },
    },
  },
});
