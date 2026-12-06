#!/usr/bin/env bash
# Fail when code, rules or skills cite a repo doc path that does not exist.
# Scans tracked code and agent-facing text (not the archive or past plans, which are history).
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
status=0
while IFS=: read -r file line ref; do
  [ -e "$ref" ] && continue
  echo "$file:$line: missing $ref"; status=1
done < <(git ls-files -- backend frontend .claude CLAUDE.md README.md specs/*.md openspec/specs \
           ':!openspec/changes/archive' ':!**/node_modules/**' ':!.claude/skills/playwright-cli' \
         | xargs grep -HnoE '(openspec|specs|docs|\.claude)/[A-Za-z0-9_./-]+\.(md|ya?ml|json|sh)' 2>/dev/null \
         | grep -v '<' | sort -u)
exit $status
