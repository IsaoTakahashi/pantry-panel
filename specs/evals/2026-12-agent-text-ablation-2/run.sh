#!/usr/bin/env bash
# Usage: run.sh <A|B|C> <n> <root>  (task 2)   -> <root>/<cond><n>/{repo,transcript.jsonl}
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cond="$1"; n="$2"; root="$3"; out="$root/$cond$n"
mkdir -p "$out"
bash "$here/build-condition.sh" "$cond" "$out/repo"
cd "$out/repo"
claude -p "$(cat "$here/task.txt")" \
  --model claude-sonnet-5-5 --setting-sources project --strict-mcp-config \
  --output-format stream-json --verbose \
  --allowedTools Bash Edit Write Read Glob Grep Agent Skill TodoWrite Task WebSearch WebFetch \
  --disallowedTools "Bash(gh:*)" "Bash(git push:*)" \
  > "$out/transcript.jsonl" 2> "$out/stderr.log"
echo "exit=$?" > "$out/exit"
