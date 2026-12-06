#!/usr/bin/env bash
# PreToolUse hook (Bash): enforce the branch / PR workflow mechanically.
#   git commit    -> branch must be `{issue}-{slug}` with an existing issue (never main)
#   gh pr create  -> an inline body must contain `Closes #N`
# Commit message format is enforced by lefthook's commit-msg hook.
# Fail-open: anything we cannot parse or check is allowed (exit 0). No `set -e` on purpose.

command="$(jq -r '.tool_input.command // empty' 2>/dev/null)"
[ -z "$command" ] && exit 0

deny() { echo "$1" >&2; exit 2; }
# Match a subcommand only where a command starts, not inside strings like grep patterns.
runs() { grep -qE "(^|[;&|(]|&&|\|\|)[[:space:]]*$1" <<<"$command"; }

if runs 'git commit'; then
  # A branch created earlier in the same command (git switch -c / checkout -b) is the commit target.
  branch="$(grep -oE 'git (switch|checkout) (-c|-b) [^ ;&|]+' <<<"$command" | tail -1 | awk '{print $4}')"
  [ -z "$branch" ] && branch="$(git -C "${CLAUDE_PROJECT_DIR:-.}" symbolic-ref --short -q HEAD 2>/dev/null)"
  [ -z "$branch" ] && exit 0
  if ! [[ "$branch" =~ ^[0-9]+-[a-z0-9-]+$ ]]; then
    deny "Blocked: commits must be on a '{issue}-{slug}' branch (current: '$branch').
Create an issue first (gh issue create), then: git switch -c <issue-number>-<slug>"
  fi
  issue="${branch%%-*}"
  if [[ "$issue" =~ ^0+$ ]]; then
    deny "Blocked: '$issue' is not an issue number. Create an issue (gh issue create) and use its number."
  fi
  # The issue must exist. Only a definite "not found" blocks; no gh / no network fails open.
  if command -v gh >/dev/null 2>&1; then
    err="$(cd "${CLAUDE_PROJECT_DIR:-.}" && gh issue view "$issue" --json number 2>&1 >/dev/null)"
    if grep -q "Could not resolve to an issue" <<<"$err"; then
      deny "Blocked: issue #$issue does not exist. Create it (gh issue create) and use its number."
    fi
  fi
fi

if runs 'gh pr create'; then
  # Only an inline literal body can be checked; --fill, --body-file, editor or $VAR bodies fail open.
  grep -qE -- '(--body|-b)[ =]' <<<"$command" || exit 0
  grep -qE -- '--body-file|-F ' <<<"$command" && exit 0
  if ! grep -q '<<' <<<"$command" && grep -qE -- '(--body|-b)[ =]"?\$' <<<"$command"; then exit 0; fi
  if ! grep -qiE 'closes #[0-9]+' <<<"$command"; then
    deny "Blocked: the PR body must contain 'Closes #<issue-number>' so merging closes the issue."
  fi
fi
exit 0
