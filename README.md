# DepMap

**See why every package in your `package-lock.json` is installed, and what is duplicated, circular or vulnerable. Runs entirely in your browser; nothing is uploaded.**

**[Live demo](https://alizayasser.github.io/depmap/)**

## Problem

A typical JavaScript project has hundreds or thousands of packages in `node_modules`, but you only wrote a dozen into `package.json`. `npm ls <package>` answers "why is this here?" one package at a time, as text. DepMap answers it for the whole tree, visually, from the lockfile alone.

## Features

- Open a `package-lock.json` (lockfileVersion 1, 2, 3) by drag and drop or file picker. Bad files get a clear message, never a crash.
- Interactive graph: zoom, pan, search, double-click to reveal a package's dependencies.
- Click a package to highlight the shortest chain from your project that installed it, plus dependents and dependencies.
- Filters: hide dev, direct only, duplicates only, cycles only, vulnerable only, depth slider.
- Summary: total, direct vs transitive, max depth, duplicate and cycle counts.
- Optional checks, run on demand: vulnerabilities via [OSV](https://osv.dev) (sends package names and versions only) and deprecation/abandonment hints from the npm registry. If the network fails, you get a notice and everything else keeps working.
- Export PNG or JSON, copy a text summary, dark mode.

## How it works

A static Vite + TypeScript site with no backend. `src/parser/` converts the three lockfile formats into one shape. `src/graph/` resolves dependencies the way Node does (the package's own `node_modules` first, then each parent folder), then computes depth, duplicates, cycles (iterative Tarjan) and shortest "why installed" chains (breadth-first search). `src/ui/` draws the result with Cytoscape.js, adding only the packages you ask to see, so 1,000+ package graphs stay responsive without a GPU. `src/api/` holds the OSV and registry clients (batching, caching, timeouts).

## Run locally

Needs Node 22.12+.

```bash
git clone https://github.com/AlizaYasser/depmap.git
cd depmap
npm install
npm run dev        # http://localhost:5173/depmap/
```

```bash
npm test           # 78 unit + integration tests
npm run build      # type-check and build to dist/
npm run bench      # parse-time table for test-data/
npm run crosscheck -- <project-dir>   # compare with `npm ls` (needs node_modules)
```

Pushes to `main` are tested, built and deployed to GitHub Pages by `.github/workflows/deploy.yml` (Settings → Pages → Source: GitHub Actions).

## Results

Intel Core i7-13620H, Node 24, median of 10 runs; covers JSON parsing, graph building and all analysis (`npm run bench`). Lockfiles are real ones in `test-data/`.

| Lockfile | Format | Packages | Edges | Parse + analyze |
|---|---|---|---|---|
| small: express | v1 / v2 / v3 | 69 | 126 | 0.3 to 0.4 ms |
| medium: eslint, vitest, typescript... | v3 | 202 | 259 | 0.8 ms |
| large: react-scripts | v3 | 1,287 | 3,037 | 11.5 ms |

### Correctness against `npm ls`

`npm run crosscheck` compares DepMap's graph with `npm ls --all --json` on projects that are actually installed: every package, every dependency edge, and for every package that DepMap's shortest "why installed" chain is a real chain in npm's tree and as short as npm's shortest.

| Project | Packages | Edges | Package / edge differences | Chains valid and shortest |
|---|---|---|---|---|
| small: express | 69 | 126 | 0 / 0 | 69 / 69 |
| medium: eslint, vitest, typescript... | 153 | 209 | 0 / 0 | 153 / 153 |
| large: react-scripts | 1,211 | 2,982 | 0 / 0 | 1,211 / 1,211 |
| real-world React app | 149 | 221 | 0 / 0 | 149 / 149 |

Optional packages for other operating systems (for example `fsevents` on Linux) are in lockfiles but not installed, so `npm ls` cannot list them; the script reports them separately.

The cross-check found a real bug: DepMap resolved a dependency to a lockfile entry marked `"extraneous": true`, which npm does not install. The parser now ignores such entries (regression test in `tests/fixtures/extraneous-v3.json`).

## Limitations

- npm lockfiles only; `yarn.lock` and `pnpm-lock.yaml` are rejected with a clear message.
- v1 lockfiles do not record the project's own dependencies, so "direct" is inferred. v2 and v3 are exact.
- The graph reflects the lockfile, not your `node_modules`. Cycle detection ignores peer-dependency edges by default.
- OSV results are per exact `name@version` and do not mean your code is affected. "Possibly abandoned" is a heuristic (no registry change for 2+ years).
- Workspaces are covered only by a hand-made test. Lockfiles of 3,000+ packages were not tested.
- Tested in a Chromium-based browser only, not on a real phone, Firefox or Safari.

## Future work

- `yarn.lock` and `pnpm-lock.yaml` support
- Git-history hotspots (which commits added the most dependencies)
- CI integration: a GitHub Action that comments on pull requests when a change adds duplicates, cycles or vulnerabilities
- Open a lockfile from a GitHub URL; package size and license info
