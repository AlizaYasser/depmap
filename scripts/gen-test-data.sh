#!/usr/bin/env bash
# Regenerates the real lockfiles in test-data/ from test-data/projects/*/package.json.
# Needs network access (npm resolves versions from the registry) but installs nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
gen() { # name, lockfile-version, output-name
  rm -rf "$work/$1" && mkdir -p "$work/$1"
  cp "test-data/projects/$1/package.json" "$work/$1/"
  (cd "$work/$1" && npm install --package-lock-only --ignore-scripts --no-audit --no-fund --lockfile-version="$2" >/dev/null)
  cp "$work/$1/package-lock.json" "test-data/$3.json"
  echo "$3.json: $(wc -c < "test-data/$3.json") bytes"
}
gen small-express 3 small-express-v3
gen small-express 2 small-express-v2
gen small-express 1 small-express-v1
gen medium-tooling 3 medium-tooling-v3
gen large-react-scripts 3 large-react-scripts-v3
rm -rf "$work"
