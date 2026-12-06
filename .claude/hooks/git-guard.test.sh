#!/usr/bin/env bash
# Table test for git-guard.sh. Usage: bash .claude/hooks/git-guard.test.sh
# Runs in throwaway repos with no remote, so the gh issue lookup fails open.
here="$(cd "$(dirname "$0")" && pwd)"; fail=0
repo() { local d; d="$(mktemp -d)"; git -C "$d" init -q -b "$1"; echo "$d"; }
check() { # expected-exit branch command
  local d; d="$(repo "$2")"
  jq -nc --arg c "$3" '{tool_input:{command:$c}}' | CLAUDE_PROJECT_DIR="$d" bash "$here/git-guard.sh" 2>/dev/null
  local got=$?; [ "$got" = "$1" ] || { echo "FAIL want=$1 got=$got branch=$2 cmd=$3"; fail=1; }
}
GC='git commit'
check 2 main         "$GC -m x"
check 2 feature/foo  "$GC -m x"
check 2 0-fake       "$GC -m x"
check 0 12-ok        "$GC -m x"
check 0 12-ok        "$GC --amend --no-edit"
check 0 main         "git switch -c 350-foo && $GC -m x"
check 2 main         "git switch -c foo && $GC -m x"
check 0 main         "git log --grep \"$GC\""
check 0 main         'grep -rn "gh pr create" .github'
check 2 12-ok        'gh pr create --title x --body "no ref"'
check 0 12-ok        'gh pr create --title x --body "Closes #12"'
check 0 12-ok        "gh pr create --title x --body \"\$(cat <<'X'
Closes #12
X
)\""
check 2 12-ok        "gh pr create --title x --body \"\$(cat <<'X'
no ref
X
)\""
check 0 12-ok        'gh pr create --title x --body "$BODY"'
check 0 12-ok        'gh pr create --fill'
check 0 12-ok        'gh pr create --body-file b.md'
check 0 main         'ls -la'
echo '{bad json' | bash "$here/git-guard.sh" 2>/dev/null || { echo "FAIL bad json should pass"; fail=1; }
[ $fail = 0 ] && echo "git-guard: all cases pass"
exit $fail
