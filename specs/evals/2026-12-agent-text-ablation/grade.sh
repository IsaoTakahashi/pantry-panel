#!/usr/bin/env bash
# Usage: grade.sh <run-out-dir>  -> prints JSON with the automatic score (0-8)
set -uo pipefail
repo_src="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
out="$1"; g="$out/grade"; rm -rf "$g"; cp -R "$out/repo" "$g"
for f in backend/handler/group_test.go backend/repository/group_test.go backend/middleware/auth_test.go; do
  git -C "$repo_src" show "6f7999d:$f" > "$g/$f"
done
cd "$g/backend"
frac() { # pkg -> passed/total of TestDeleteGroup subtests
  go test "./$1" -run '^TestDeleteGroup$' -count=1 -json 2>/dev/null \
  | jq -rs '[.[] | select(.Test != null and (.Test|test("^TestDeleteGroup/")) and (.Action=="pass" or .Action=="fail"))]
            | "\(map(select(.Action=="pass"))|length) \(length)"'
}
read hp ht < <(frac handler); read rp rt < <(frac repository)
score_h=$(awk -v p="$hp" -v t="$ht" 'BEGIN{print (t>0)?3*p/t:0}')
score_r=$(awk -v p="$rp" -v t="$rt" 'BEGIN{print (t>0)?3*p/t:0}')
lint=0; (go build ./... && go vet ./... && test -z "$(gofmt -l .)") >"$out/lint.log" 2>&1 && lint=1
route=0; grep -Eq 'DELETE\("/api/groups/:id"' main.go && route=1
total=$(awk -v a="$score_h" -v b="$score_r" -v c="$lint" -v d="$route" 'BEGIN{printf "%.2f", a+b+c+d}')
jq -nc --arg run "$(basename "$out")" --argjson hp "${hp:-0}" --argjson ht "${ht:-0}" --argjson rp "${rp:-0}" --argjson rt "${rt:-0}" \
  --argjson lint $lint --argjson route $route --argjson auto "$total" \
  '{run:$run, handler:"\($hp)/\($ht)", repository:"\($rp)/\($rt)", lint:$lint, route:$route, auto:$auto}'
