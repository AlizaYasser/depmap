# DepMap

**See why every package in your `package-lock.json` is installed, and what is duplicated, circular or vulnerable. All in your browser, nothing uploaded.**

[**Live demo**](https://alizayasser.github.io/depmap/) · [Report an issue](https://github.com/AlizaYasser/depmap/issues)

![DepMap showing the chain that installs serialize-javascript@4.0.0, flagged by an OSV advisory](docs/screenshot.jpg)

*A real analysis: `react-scripts@5.0.1` (1,287 packages). The highlighted chain shows what pulled in `serialize-javascript@4.0.0`; the red dot is a known vulnerability.*

## The problem

A typical JavaScript project has hundreds or thousands of packages in `node_modules`, but you only wrote a dozen of them into `package.json`. When something looks wrong you want to know:

- **Why is this package here?** Which dependency pulled it in?
- What is **duplicated** (the same package at several versions)?
- Are there **circular** dependencies?
- Which packages have **known vulnerabilities** or are **deprecated**?

`npm ls <package>` answers the first question one package at a time, as text. DepMap answers all of them visually, from the lockfile alone.

## Features

- **Open any `package-lock.json`** (lockfileVersion 1, 2 and 3) by dropping it on the page or using the file picker. Invalid files get a clear message instead of a crash.
- **Interactive graph** (Cytoscape.js): zoom, pan, search by name, double-click to reveal a package's dependencies.
- **"Why is this installed?"** Click a package to highlight the shortest chain from your project, with other equally short routes, dependents and dependencies in a side panel.
- **Filters:** hide dev dependencies, direct only, duplicates only, cycles only, vulnerable only, and a depth slider.
- **Summary:** total, direct vs transitive, dev-only, max depth, duplicate and cycle counts.
- **Vulnerability check (optional, on click):** queries the free [OSV](https://osv.dev) database in batches and marks vulnerable packages in red, with severity and advisory links.
- **Registry check (optional, on demand):** deprecation notices, newer versions and a "possibly abandoned" hint from the npm registry.
- **Export** the graph as PNG, the full analysis as JSON, or copy a short text summary to share.
- Light and dark mode, responsive layout.
- **Private by design:** the lockfile is parsed locally. The only network calls are the two optional checks above, and they send package names and versions only.

## How it works

The app is a static single-page site (Vite + TypeScript, no framework, no backend). `src/parser/` turns the three lockfile formats into one shape (v1's nested tree is flattened to the same install paths v2/v3 use). `src/graph/` resolves every dependency **the way Node does**: look in the package's own `node_modules`, then walk up the parent folders, so a package nested at `node_modules/a/node_modules/b` correctly finds the copy that `npm` actually installed. It then derives depth, direct/transitive status, duplicates, cycles (iterative Tarjan strongly-connected components) and shortest "why installed" chains (one breadth-first search, answering every query cheaply). `src/ui/` draws the result with Cytoscape, only ever adding the packages you asked to see: big graphs start collapsed to the first two levels, edges are cheap plain lines, and labels hide when zoomed out, so 1,000+ package graphs stay responsive on a laptop without a GPU. `src/api/` holds the OSV and registry clients, with batching, in-memory caching, timeouts and typed errors so a network problem only ever shows a small notice.

```
src/
  parser/   lockfile v1/v2/v3 -> common shape, Node-style resolution
  graph/    graph model, cycles, duplicates, shortest paths, stats
  ui/       Cytoscape view, side panel, filters (pure view logic is unit tested)
  api/      OSV + npm registry clients (batching, cache, error handling)
  export/   JSON report and text summary
scripts/    benchmark, npm-ls cross-check, test-data generator
test-data/  real lockfiles (small, medium, large; lockfile v1/v2/v3)
tests/      unit + integration tests
```

## Run locally

Needs Node 22.12+ (or 24).

```bash
git clone https://github.com/AlizaYasser/depmap.git
cd depmap
npm install
npm run dev
```

Then open <http://localhost:5173/depmap/>.

```bash
npm test          # unit + integration tests
npm run build     # type-check and build to dist/
npm run bench     # parse-time table for the lockfiles in test-data/
npm run crosscheck -- <project-dir>   # compare against `npm ls` (project needs node_modules)
```

## Results

Measured on an Intel Core i7-13620H, Node 24. Median of 10 runs after a warm-up; time covers JSON parsing, graph building and all analysis (`npm run bench`).

| Lockfile (real, from `test-data/`) | Format | Size | Packages | Edges | Parse + analyze |
|---|---|---|---|---|---|
| small: express | v1 | 22 KB | 69 | 126 | 0.4 ms |
| small: express | v2 | 51 KB | 69 | 126 | 0.3 ms |
| small: express | v3 | 29 KB | 69 | 126 | 0.3 ms |
| medium: axios, eslint, vitest, typescript... | v3 | 94 KB | 202 | 259 | 0.8 ms |
| large: react-scripts | v3 | 632 KB | 1,287 | 3,037 | 11.5 ms |

In the browser, laying out all 1,288 packages at once took about 150 ms; the default collapsed view of the same file (54 packages) took 45-105 ms. These were measured in the app's embedded browser, not on a low-end machine.

### Correctness against `npm ls`

`npm run crosscheck` installs nothing; it runs `npm ls --all --json` in a project that has `node_modules`, then compares it with DepMap's graph built from the lockfile:

1. every installed package (`name@version`),
2. every dependency edge (`A@1 -> B@2`),
3. "why is it installed": for every package, DepMap's shortest chain must be a real chain in npm's tree *and* as short as the shortest chain npm's tree contains.

| Project | Installed packages (`npm ls`) | Edges | Package diffs | Edge diffs | Chains valid | Chains shortest |
|---|---|---|---|---|---|---|
| small: express | 69 | 126 | 0 | 0 | 69 / 69 | 69 / 69 |
| medium: eslint, vitest, typescript... | 153 | 209 | 0 | 0 | 153 / 153 | 153 / 153 |
| large: react-scripts | 1,211 | 2,982 | 0 | 0 | 1,211 / 1,211 | 1,211 / 1,211 |
| a real-world React frontend app | 149 | 221 | 0 | 0 | 149 / 149 | 149 / 149 |

The lockfile also lists optional packages for other platforms (for example `fsevents` on macOS) that npm does not install on Linux, so `npm ls` cannot show them (0 to 48 per project); the script reports these separately and does not count them as differences.

**The cross-check caught a real bug.** On the react-scripts project, DepMap resolved a dependency to a package that the lockfile marks `"extraneous": true` (npm keeps such entries but does not install them), while `npm ls` resolved to a different version. The parser now ignores extraneous entries, with a regression test and fixture (`tests/fixtures/extraneous-v3.json`).

## Testing

`npm test` runs 78 tests (Vitest):

- hand-made 3 to 6 package lockfiles for a simple chain, a cycle, duplicates, nested `node_modules` resolution, dev vs prod vs optional, lockfile v1, workspaces and extraneous entries;
- Node-style resolution edge cases (scoped packages, walking up several levels, siblings' nested packages not being visible);
- every error message for unusable input;
- the real lockfiles in `test-data/`: they must parse, contain no unresolved required dependency, have every package reachable from the root, and v1, v2 and v3 of the same project must produce the same graph;
- the view filters, the report/export, and the network clients (batching at 1,000, caching, retries, offline, rate limits, malformed answers) using a fake `fetch`.

## Limitations

- **npm lockfiles only.** `yarn.lock` and `pnpm-lock.yaml` are detected and rejected with a clear message.
- **v1 lockfiles do not record the project's own dependencies,** so which packages are "direct" is inferred (a top-level package nobody else depends on). v2 and v3 are exact.
- The graph shows what the **lockfile** says. It does not read your `package.json` or `node_modules`. Optional packages for other operating systems appear in the graph although they would not be installed on your machine.
- Cycle detection ignores peer-dependency edges by default, because peer relationships loop back by design.
- Workspaces (monorepos) are supported through the lockfile's link entries but are only covered by a hand-made test, not a real monorepo.
- Vulnerability results come from OSV for the exact `name@version`. They say a vulnerability exists in that version, not that your code is affected. "Possibly abandoned" is a heuristic: no change on the registry for 2+ years.
- Large graphs start collapsed; showing everything for a 3,000+ package lockfile was not tested.
- Tested in a Chromium-based browser only; not tested on a real phone, Firefox or Safari.

## Future work

- `yarn.lock` and `pnpm-lock.yaml` support
- Git-history hotspots: which commits added the most dependencies
- CI integration: a GitHub Action that comments on pull requests when a change adds duplicates, cycles or vulnerabilities
- Open a lockfile from a GitHub URL
- Package size and license information
- Parse in a web worker for very large lockfiles

## Deploying your own copy

The workflow in `.github/workflows/deploy.yml` runs the tests, builds the site and publishes it to GitHub Pages on every push to `main`. One-time setup: in the repository go to **Settings → Pages** and set **Source** to **GitHub Actions**. If you rename the repository, change `base` in `vite.config.ts` to match.
