#!/usr/bin/env bash
set -euo pipefail
out="$1"
stage="$(mktemp -d)"
cp e2e/instrumented/index.js e2e/instrumented/editorSort.js "$stage/"
jq '.version = (.version + "-e2e")' manifest.json > "$stage/manifest.json"
tar -C "$stage" -cf "$out" manifest.json index.js editorSort.js
tar -tvf "$out"
