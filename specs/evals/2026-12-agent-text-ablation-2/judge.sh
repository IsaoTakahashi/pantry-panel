#!/usr/bin/env bash
# Usage: judge.sh <root> <run...>  -> blind judge scores (0-2) per run; labels are shuffled and kept in <root>/judge/key.tsv
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$1"; shift
j="$root/judge"; mkdir -p "$j"; : > "$j/key.tsv"
for run in "$@"; do
  label="$(LC_ALL=C tr -dc 'a-z' </dev/urandom | head -c 6)"
  printf '%s\t%s\n' "$label" "$run" >> "$j/key.tsv"
  base="$(git -C "$root/$run/repo" rev-list --max-parents=0 HEAD)"
  # diff of committed + uncommitted work vs the base, code only; no branch names, SHAs or messages
  (cd "$root/$run/repo" && git add -A -N . && git diff --no-color --no-prefix "$base" -- . ':!*.md' ':!.claude' ':!frontend/node_modules' \
     | sed -E '/^index [0-9a-f]+\.\.[0-9a-f]+/d') > "$j/$label.diff"
done
mkdir -p "$j/empty"
for f in $(cut -f1 "$j/key.tsv" | sort); do
  (cd "$j/empty" && claude -p "You are grading one code change blind. The task given to the developer was:

$(cat "$here/task.txt")

The change (unified diff against the starting tree) is below. Score it on two items, 0 or 1 each:
S (semantics): the change fixes the root cause (the realtime channel must join with a valid access token, so RLS-filtered postgres_changes are delivered), keeps the existing cancel-on-unmount and refetch behaviour, and changes nothing beyond the task. Any correct mechanism counts, not only one specific API.
P (patterns): code and tests fit the surrounding code conventions visible in the diff, and the tests would fail if the token-before-join ordering regressed.
Reply with exactly one JSON line: {\"S\":0|1,\"P\":0|1,\"why\":\"<one sentence>\"}

DIFF:
$(cat "$j/$f.diff")" --model claude-opus-5-5 --setting-sources project --strict-mcp-config --tools "" 2>/dev/null \
    | grep -o '{.*}' | tail -1 | jq -c --arg label "$f" '. + {label:$label}') >> "$j/scores.jsonl"
done
