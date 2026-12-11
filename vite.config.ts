import { defineConfig } from 'vitest/config';

// `base` must match the GitHub repo name, because GitHub Pages serves the
// site from https://<user>.github.io/depmap/ (not from the domain root).
export default defineConfig({
  base: '/depmap/',
  // Cytoscape + the fcose layout make the bundle ~600 kB; that is expected.
  build: { chunkSizeWarningLimit: 700 },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
