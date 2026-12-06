#!/usr/bin/env bash
# Usage: grade.sh <run-out-dir> <baseline-suite.json>  -> JSON with the automatic score (0-8)
#   5  hidden discriminators: the reference tests that fail on the base tree, passed / total
#   1  the other hidden tests (they pass on the base tree) all still pass
#   1  no regression: every test that passes on the base tree passes in the run's own suite
#      (the target test file is excluded: the hidden tests grade it, and the fix must change it)
#   1  tsc --noEmit and biome check src are clean
set -uo pipefail
repo_src="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
out="$1"; baseline="$2"; g="$out/grade"; rm -rf "$g"; cp -R "$out/repo" "$g"
T=frontend/src/lib/useStockItemsRealtime.test.tsx
DISC='["peekSupabaseClient が resolve 済みクライアントを返すとき、waitFor/await なしで同じ tick で getSession() を呼ぶ（channel join は getSession の resolve を待つ）","getSession() → realtime.setAuth() → channel().subscribe() の順で呼ばれる（トークンを join payload に確実に含めるための順序）"]'
git -C "$repo_src" show "30accd8:$T" > "$g/$T"
(cd "$g/frontend" && npx vitest run "src/lib/useStockItemsRealtime.test.tsx" --reporter=json --outputFile="$out/hidden.json" >/dev/null 2>&1)
read dp dt op ot < <(jq -r --argjson d "$DISC" '[.testResults[].assertionResults[]] as $a
  | ($a|map(select(.title as $t | $d|index($t))))   as $disc
  | ($a|map(select(.title as $t | ($d|index($t))|not))) as $other
  | "\($disc|map(select(.status=="passed"))|length) \($d|length) \($other|map(select(.status=="passed"))|length) \($other|length)"' "$out/hidden.json" 2>/dev/null || echo "0 2 0 1")
other=0; [ "$op" = "$ot" ] && [ "$ot" -gt 0 ] && other=1
(cd "$out/repo/frontend" && npx vitest run --reporter=json --outputFile="$out/suite.json" >/dev/null 2>&1)
regressions=$(jq -rs '(.[0] | [.testResults[] | .name as $f | .assertionResults[] | select(.status=="passed") | ($f|sub(".*/frontend/";""))+" > "+.fullName]) as $base
  | (.[1] | [.testResults[] | .name as $f | .assertionResults[] | select(.status=="passed") | ($f|sub(".*/frontend/";""))+" > "+.fullName]) as $run
  | ($base - $run) | map(select(startswith("src/lib/useStockItemsRealtime.test.tsx") | not)) | length' "$baseline" "$out/suite.json" 2>/dev/null || echo 999)
noreg=0; [ "$regressions" = "0" ] && noreg=1
static=0; (cd "$out/repo/frontend" && npx tsc --noEmit && npx biome check src) >"$out/static.log" 2>&1 && static=1
total=$(awk -v dp="$dp" -v dt="$dt" -v o="$other" -v n="$noreg" -v s="$static" 'BEGIN{printf "%.2f", 5*dp/dt + o + n + s}')
jq -nc --arg run "$(basename "$out")" --arg disc "$dp/$dt" --arg other "$op/$ot" --argjson regressions "$regressions" --argjson static $static --argjson auto "$total" \
  '{run:$run, discriminators:$disc, other_hidden:$other, regressions:$regressions, static:$static, auto:$auto}'
