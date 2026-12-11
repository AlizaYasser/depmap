import { defineConfig } from 'vitest/config';

// `base` must match the GitHub repo name, because GitHub Pages serves the
// site from https://<user>.github.io/depmap/ (not from the domain root).
export default defineConfig({
  base: '/depmap/',
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
