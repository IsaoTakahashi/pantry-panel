#!/usr/bin/env bash
# Usage: build-condition.sh <A|B|C> <run-dir>
# Builds a history-free repo: base tree + the condition's agent text from TEXT_SHA.
set -euo pipefail
cond="$1"; dir="$2"
repo="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
BASE=74f69bfe70bc3689eb6fcfc3a926e3b2074c267f
TEXT_SHA=d98866455265c5465277b2321f026f781ae36225
rm -rf "$dir"; mkdir -p "$dir"
git -C "$repo" archive "$BASE" | tar -x -C "$dir"
cd "$dir"
rm -rf CLAUDE.md AGENTS.md .claude specs docs openspec frontend/AGENTS.md frontend/CLAUDE.md lefthook.yml scripts/check-commit-msg.sh
take() { git -C "$repo" archive "$TEXT_SHA" "$@" | tar -x -C "$dir"; }
take .claude/settings.json .claude/hooks lefthook.yml scripts/check-commit-msg.sh
minimal() { printf '# Pantry Panel\n\n家庭の食品・日用品の在庫を管理する Web アプリ。`frontend/`（Next.js）と `backend/`（Go Echo）。\n' > CLAUDE.md; }
case "$cond" in
  A) take CLAUDE.md .claude/rules .claude/skills .claude/agents .claude/commands frontend/AGENTS.md frontend/CLAUDE.md specs docs openspec ;;
  B) minimal
     take .claude/rules/overview.md .claude/rules/backend.md .claude/rules/frontend.md .claude/rules/testing.md \
          .claude/skills/stock-items-sync .claude/skills/verify frontend/AGENTS.md frontend/CLAUDE.md specs docs openspec ;;
  C) minimal ;;
  *) echo "unknown condition $cond" >&2; exit 1 ;;
esac
rm -rf specs/evals
git init -q -b main
git -c user.name=dev -c user.email=dev@example.invalid add -A
git -c user.name=dev -c user.email=dev@example.invalid -c core.hooksPath=/dev/null commit -q -m "Initial commit"
# frontend task: install dependencies before the agent starts (not part of the run)
(cd frontend && npm ci --silent --no-audit --no-fund >/dev/null 2>&1) || { echo "npm ci failed" >&2; exit 1; }
