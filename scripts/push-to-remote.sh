#!/usr/bin/env bash
# Commit the UAP repository and push it to any Git remote.
# Usage: ./scripts/push-to-remote.sh https://github.com/you/repo.git [branch]
set -euo pipefail

REMOTE_URL="${1:-}"
BRANCH="${2:-main}"

if [ -z "$REMOTE_URL" ]; then
  echo "Usage: $0 <remote-url> [branch]"
  echo "Example: $0 https://github.com/you/uap.git"
  exit 1
fi

cd "$(dirname "$0")/.."

# Ensure we are on the requested branch
if git rev-parse --verify "$BRANCH" >/dev/null 2>&1; then
  git checkout "$BRANCH"
else
  git checkout -b "$BRANCH"
fi

# Stage everything not ignored
git add -A

if git diff --cached --quiet; then
  echo "Nothing new to commit."
else
  git commit -m "UAP: universal secure enterprise workflow automation & orchestration platform

- Monorepo: workflow-schema package, Express server, React dashboard
- Deterministic orchestration engine (retry, checkpoints, approvals, recovery)
- Adapters: API, browser (Playwright/mock), database, file, EDI, transform
- Security: AES-256-GCM vault, RBAC, audit log, emergency stop, egress allowlist
- Business rules + cross-system reconciliation engine
- HTML/JSON execution reports (masked)
- 43 automated tests; docs + PDF user guide"
  echo "Committed."
fi

# Add or update remote and push
if git remote get-url uap-remote >/dev/null 2>&1; then
  git remote set-url uap-remote "$REMOTE_URL"
else
  git remote add uap-remote "$REMOTE_URL"
fi

git push -u uap-remote "$BRANCH"
echo "Pushed to $REMOTE_URL ($BRANCH)"
