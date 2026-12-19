#!/usr/bin/env bash
set -euo pipefail

script="$PWD/deploy/reuse-images.sh"
work="$(mktemp -d)"
cd "$work"
git init -q
git config user.name "Deployment test"
git config user.email "ci@example.invalid"
git commit -qm base --allow-empty
export BEFORE_SHA
BEFORE_SHA="$(git rev-parse HEAD)"
export GITHUB_EVENT_NAME=push GITHUB_OUTPUT="$work/output" API_REPOSITORY=example/api WEB_REPOSITORY=example/web
export GITHUB_SHA

# Replace the registry client. Refuse an unexpected invocation or mutable source.
docker() {
  [[ "$*" == "buildx imagetools create --prefer-index=false --tag $6 --tag $8 $9" &&
     "$6" == "${9%:*}:$GITHUB_SHA" && "$8" == "${9%:*}:latest" && "$9" == *":$BEFORE_SHA" &&
     "${9%:*}" != "${missing:-}" ]]
}
export -f docker

check_reuse() {
  local expected="$1"
  : > "$GITHUB_OUTPUT"
  bash "$script"
  local actual
  actual="$(cut -d= -f1 "$GITHUB_OUTPUT" | paste -sd ',' -)"
  if [[ "$actual" != "$expected" ]]; then
    echo "Expected reuse [$expected], got [$actual]" >&2
    exit 1
  fi
}
change() {
  BEFORE_SHA="$(git rev-parse HEAD)"
  mkdir -p "$(dirname "$1")"
  echo changed >> "$1"
  git add -- "$1"
  git commit -qm change
  GITHUB_SHA="$(git rev-parse HEAD)"
}

change apps/web/src/profile.svelte
check_reuse api
change apps/api/src/service.ts
check_reuse web
change apps/web/package.json
check_reuse ''
change pnpm-lock.yaml
check_reuse ''
change packages/shared/index.ts
check_reuse ''
change deploy/docker/web.Dockerfile
check_reuse api
change .dockerignore
check_reuse ''
change docs/mcp.md
check_reuse api,web
missing=example/api check_reuse web
GITHUB_EVENT_NAME=workflow_dispatch check_reuse ''
BEFORE_SHA=0000000000000000000000000000000000000000 check_reuse ''
