#!/usr/bin/env bash
set -euo pipefail

# A manual deployment deliberately refreshes both base images and all layers.
if [[ "$GITHUB_EVENT_NAME" != push || ! "${BEFORE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] ||
   ! git cat-file -e "$BEFORE_SHA^{commit}" 2>/dev/null; then
  echo "No previous push revision available. Building both images."
  exit 0
fi

reuse_image() {
  local service="$1" repository="$2"
  # Both Dockerfiles install the entire workspace before copying service sources.
  # Keep these paths in sync with their COPY instructions.
  if ! git diff --quiet "$BEFORE_SHA" "$GITHUB_SHA" -- \
    .dockerignore .gitattributes package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json \
    apps/api/package.json apps/web/package.json infra/package.json packages/ \
    "apps/$service/" "deploy/docker/$service.Dockerfile" "deploy/docker/$service.Dockerfile.dockerignore"; then
    echo "$service inputs changed or unavailable. Building image."
    return
  fi

  # Copy the previous release manifest in ECR, never select a mutable latest tag as input.
  if docker buildx imagetools create --prefer-index=false \
    --tag "$repository:$GITHUB_SHA" --tag "$repository:latest" "$repository:$BEFORE_SHA"; then
    echo "$service=true" >> "$GITHUB_OUTPUT"
    echo "Reused $service from $BEFORE_SHA."
  else
    echo "::warning::Could not reuse $service from ECR. Building image."
  fi
}

reuse_image api "$API_REPOSITORY"
reuse_image web "$WEB_REPOSITORY"
