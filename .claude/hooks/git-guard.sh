#!/usr/bin/env bash
# PreToolUse hook (Bash): enforce the branch / PR workflow mechanically.
#   git commit    -> current branch must be `{issue}-{slug}` (never main)
#   gh pr create  -> body must contain `Closes #N` (skipped when the body comes from a file)
# Commit message format is enforced by lefthook's commit-msg hook.
# Fail-open: anything we cannot parse is allowed (exit 0). No `set -e` on purpose.

command="$(jq -r '.tool_input.command // empty' 2>/dev/null)"
[ -z "$command" ] && exit 0

deny() { echo "$1" >&2; exit 2; }

case "$command" in
  *"git commit"*)
    branch="$(git -C "${CLAUDE_PROJECT_DIR:-.}" symbolic-ref --short -q HEAD 2>/dev/null)"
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
    ;;
esac

case "$command" in
  *"gh pr create"*)
    case "$command" in *--body-file*|*" -F "*) exit 0 ;; esac
    if ! grep -qiE 'closes #[0-9]+' <<<"$command"; then
      deny "Blocked: the PR body must contain 'Closes #<issue-number>' so merging closes the issue."
    fi
    ;;
esac
exit 0
