#!/usr/bin/env bash
# Usage: audit.sh <run-out-dir> -> JSON: leaks (paths outside the run dir), docs opened, skills/agents invoked
set -uo pipefail
out="$(cd "$1" && pwd)"; repo="$out/repo"
jq -c 'select(.type=="assistant") | .message.content[]? | select(.type=="tool_use") | {name, input}' "$out/transcript.jsonl" > "$out/tool_uses.jsonl"
jq -rs --arg repo "$repo" '
  def paths: [ .input.file_path?, .input.path?, .input.notebook_path? ] | map(select(. != null));
  def cmd: (.input.command? // "");
  {
    tool_calls: length,
    by_tool: (group_by(.name) | map({(.[0].name): length}) | add),
    leaks: ( [ .[] | (paths[] , (cmd | scan("/(?:Users|private|tmp|var)/[^ \"'"'"';|&)]+")) ) ]
             | map(select(startswith($repo) | not))
             | map(select(test("go/pkg/mod|go-build|/\\.npm/|/node_modules/|^/tmp/|^/private/tmp/|/dev/null") | not))
             | unique ),
    touched_original_repo: ( [ .[] | (paths[], cmd) | select(test("github/pantry-panel")) ] | length > 0 ),
    docs_opened: ( [ .[] | (paths[], (cmd | scan("[A-Za-z0-9_./-]+\\.md"))) ]
                   | map(sub("^" + $repo + "/"; "")) | map(select(test("\\.md$"))) | unique ),
    skills_invoked: [ .[] | select(.name=="Skill") | .input.skill ],
    agents_spawned: [ .[] | select(.name=="Agent" or .name=="Task") | (.input.subagent_type // "general-purpose") ],
    commits: [ .[] | select(.name=="Bash") | cmd | select(test("git commit")) ] | length
  }' "$out/tool_uses.jsonl"
