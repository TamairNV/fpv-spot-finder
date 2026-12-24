import { defineConfig } from 'vite';

// Relative base so the built site works from any folder or GitHub Pages path.
// MapLibre and three.js get their own chunks: they rarely change, so a redeploy of the app code
// doesn't make phones download ~1 MB of map engine again.
// A site for another country (deploy/us) opens on its own region. src/country.js changes the rest of the words, but
// these are read before it has loaded.
const home = process.env.VITE_HOME_REGION;
const homePage = {
  name: 'home-region',
  transformIndexHtml: (html) => (!home ? html : html
    .replaceAll("'newcastle'", `'${home}'`)
    .replace('Newcastle upon Tyne</span>', `${process.env.HOME_NAME}</span>`)
    .replace(/<title>.*?<\/title>/, '<title>Spotter: US test area</title>')
    .replace(/(<p class="ob-sub">).*?(<\/p>)/, `$1${process.env.HOME_INTRO}$2`)
    .replace('Spotter: FPV drone spots in the UK</h1>', 'Spotter: FPV drone spots, US test area</h1>')
    .replace('<head>', '<head>\n  <meta name="robots" content="noindex" />')
    .replace(/postcode(s?)/g, 'ZIP code$1')),
};

export default defineConfig({
  base: './',
  plugins: [homePage],
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('commonjsHelpers')) return 'cjs';  // tiny shared helper: in the maplibre chunk it made the entry wait for MapLibre
          if (id.includes('node_modules/maplibre-gl') && !id.endsWith('.css')) return 'maplibre';  // CSS stays in the entry, so the engine can load lazily
          if (id.includes('node_modules/three')) return 'three';
        },
      },
    },
  },
});
