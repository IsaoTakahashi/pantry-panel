#!/usr/bin/env bash
# Self-test for tools/alloy/check.sh, plus the check that formal.yml's paths
# filter covers every Alloy model and the implementation files it lists, and
# that the workflow runs check.sh on every model.
#   tools/alloy/test.sh
# Exit 0 = every case behaves as expected.
set -euo pipefail

ALLOY_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$ALLOY_DIR/../.." && pwd)
CHECK="$ALLOY_DIR/check.sh"
TESTDATA="$ALLOY_DIR/testdata"
WORKFLOW="$REPO/.github/workflows/formal.yml"

TMP_BASE=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TMP_BASE%/}/alloy-test.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

failures=0
cases=0
LAST_LOG=
pass() { echo "ok    $1"; }
fail() { echo "FAIL  $1"; failures=$((failures + 1)); }

# run_case NAME WANT_EXIT [PATTERN...] -- CMD...
# Runs CMD, compares its exit code with WANT_EXIT, and requires each PATTERN
# (an extended regex) to appear in its output.
run_case() {
  local name=$1 want=$2
  shift 2
  local patterns=()
  while [ "$1" != "--" ]; do patterns+=("$1"); shift; done
  shift
  cases=$((cases + 1))
  local log="$WORK/case-$cases.log"
  LAST_LOG=$log
  local got=0
  "$@" >"$log" 2>&1 || got=$?
  if [ "$got" != "$want" ]; then
    fail "$name: exit $got, want $want"
    sed 's/^/        /' "$log"
    return
  fi
  local p
  for p in "${patterns[@]+"${patterns[@]}"}"; do
    if ! grep -qE "$p" "$log"; then
      fail "$name: output lacks /$p/"
      sed 's/^/        /' "$log"
      return
    fi
  done
  pass "$name"
}

# no_verdicts NAME: fails when the last case printed a verdict line.
no_verdicts() {
  if grep -qE '^(OK|DIFF) ' "$LAST_LOG"; then
    fail "$1: Alloy ran anyway"
  fi
}

# scratch NAME: copies the verdicts fixture into a fresh root laid out like the
# repo, so a case can change files without touching the real tree. Prints the
# copied model dir.
scratch() {
  local dir="$WORK/$1/tools/alloy/testdata/verdicts"
  mkdir -p "$(dirname "$dir")"
  cp -R "$TESTDATA/verdicts" "$dir"
  echo "$dir"
}

MODEL=model/Verdicts.als

# --- verdicts ---------------------------------------------------------------

run_case "verdicts match: check and run, SAT and UNSAT" 0 \
  '^OK +Verdicts/Bounded: check UNSAT \(expect 0\)' \
  '^OK +Verdicts/NeverTwo: check SAT \(expect 1\)' \
  '^OK +Verdicts/ReachesTwo: run SAT \(expect 1\)' \
  '^OK +Verdicts/ReachesThree: run UNSAT \(expect 0\)' \
  -- "$CHECK" "$TESTDATA/verdicts"

run_case "model that does not compile is a verdict error (exit 1)" 1 \
  '^DIFF +Broken: error' \
  -- "$CHECK" "$TESTDATA/broken"

dir=$(scratch check-differs)
sed -i.bak 's/^\(check Bounded .*\) expect 0$/\1 expect 1/' "$dir/$MODEL"
run_case "check verdict differs from expect (exit 1)" 1 \
  '^DIFF +Verdicts/Bounded: check UNSAT \(expect 1\)' '^OK +Verdicts/NeverTwo' \
  -- env ALLOY_ROOT="$WORK/check-differs" "$CHECK" "$dir"

dir=$(scratch counterexample-unexpected)
sed -i.bak 's/^\(check NeverTwo .*\) expect 1$/\1 expect 0/' "$dir/$MODEL"
run_case "unexpected counterexample (exit 1)" 1 \
  '^DIFF +Verdicts/NeverTwo: check SAT \(expect 0\)' \
  -- env ALLOY_ROOT="$WORK/counterexample-unexpected" "$CHECK" "$dir"

dir=$(scratch run-differs)
sed -i.bak 's/^\(run ReachesThree .*\) expect 0$/\1 expect 1/' "$dir/$MODEL"
run_case "unreachable run expected reachable (exit 1)" 1 \
  '^DIFF +Verdicts/ReachesThree: run UNSAT \(expect 1\)' \
  -- env ALLOY_ROOT="$WORK/run-differs" "$CHECK" "$dir"

dir=$(scratch no-expect)
printf 'check NoExpect { always C.n >= 0 } for 3 Int, 5 steps\n' >>"$dir/$MODEL"
run_case "command without expect (exit 3)" 3 \
  'NoExpect.*no expect' \
  -- env ALLOY_ROOT="$WORK/no-expect" "$CHECK" "$dir"

dir=$(scratch same-name)
printf 'check Bounded { always C.n >= 0 } for 3 Int, 5 steps expect 0\n' >>"$dir/$MODEL"
run_case "two commands with one name (exit 3)" 3 \
  'own name' \
  -- env ALLOY_ROOT="$WORK/same-name" "$CHECK" "$dir"

dir=$(scratch no-model)
rm "$dir/$MODEL"
run_case "model dir without a model (exit 3)" 3 \
  'no .als' \
  -- env ALLOY_ROOT="$WORK/no-model" "$CHECK" "$dir"

# --- drift ------------------------------------------------------------------

dir=$(scratch drift)
printf '# a comment that --rehash keeps\n' | cat - "$dir/covered.tsv" >"$dir/covered.tsv.new"
mv "$dir/covered.tsv.new" "$dir/covered.tsv"
echo "changed" >>"$dir/impl.txt"
run_case "covered file changed (exit 2)" 2 \
  '^OK +Verdicts/Bounded' '^DRIFT' '^ {8}tools/alloy/testdata/verdicts/impl.txt$' \
  'run: tools/alloy/check.sh --rehash ' \
  -- env ALLOY_ROOT="$WORK/drift" "$CHECK" "$dir"

run_case "--rehash records the current hashes" 0 \
  -- env ALLOY_ROOT="$WORK/drift" "$CHECK" --rehash "$dir"
if grep -qx '# a comment that --rehash keeps' "$dir/covered.tsv"; then
  pass "--rehash keeps comment lines"
else
  fail "--rehash dropped the comment line of covered.tsv"
fi

run_case "no drift after --rehash (exit 0)" 0 \
  '^OK +Verdicts/Bounded' \
  -- env ALLOY_ROOT="$WORK/drift" "$CHECK" "$dir"

dir=$(scratch missing-file)
rm "$dir/impl.txt"
run_case "covered file missing (exit 2)" 2 \
  'tools/alloy/testdata/verdicts/impl.txt \(missing\)' \
  -- env ALLOY_ROOT="$WORK/missing-file" "$CHECK" "$dir"

run_case "--rehash with a missing file (exit 3)" 3 \
  'missing' \
  -- env ALLOY_ROOT="$WORK/missing-file" "$CHECK" --rehash "$dir"

dir=$(scratch drift-and-diff)
echo "changed" >>"$dir/impl.txt"
sed -i.bak 's/^\(check Bounded .*\) expect 0$/\1 expect 1/' "$dir/$MODEL"
run_case "drift does not hide a verdict difference (exit 1)" 1 \
  '^DIFF +Verdicts/Bounded' 'tools/alloy/testdata/verdicts/impl.txt' \
  -- env ALLOY_ROOT="$WORK/drift-and-diff" "$CHECK" "$dir"

# --- migrations.txt ---------------------------------------------------------

dir=$(scratch migrations)
mkdir -p "$WORK/migrations/backend/db/migrations"
touch "$WORK/migrations/backend/db/migrations/001_a.sql" "$WORK/migrations/backend/db/migrations/002_b.sql"
printf '001_a.sql\n002_b.sql\n' >"$dir/migrations.txt"
run_case "recorded migrations unchanged (exit 0)" 0 \
  '^OK +Verdicts/Bounded' \
  -- env ALLOY_ROOT="$WORK/migrations" "$CHECK" "$dir"

touch "$WORK/migrations/backend/db/migrations/003_c.sql"
rm "$WORK/migrations/backend/db/migrations/001_a.sql"
run_case "migration added or removed (exit 2)" 2 \
  '^DRIFT' '^ {8}backend/db/migrations/003_c\.sql \(new\)$' \
  '^ {8}backend/db/migrations/001_a\.sql \(removed\)$' \
  -- env ALLOY_ROOT="$WORK/migrations" "$CHECK" "$dir"

run_case "--rehash records the current migrations" 0 \
  'migrations.txt' \
  -- env ALLOY_ROOT="$WORK/migrations" "$CHECK" --rehash "$dir"
if [ "$(cat "$dir/migrations.txt")" = $'002_b.sql\n003_c.sql' ]; then
  pass "--rehash writes the sorted migration names"
else
  fail "--rehash wrote migrations.txt: $(cat "$dir/migrations.txt")"
fi

run_case "no migration drift after --rehash (exit 0)" 0 \
  '^OK +Verdicts/Bounded' \
  -- env ALLOY_ROOT="$WORK/migrations" "$CHECK" "$dir"

# --- infrastructure -----------------------------------------------------------

echo "not the Alloy jar" >"$WORK/fake.jar"
run_case "jar hash mismatch stops before Alloy (exit 3)" 3 \
  'hash mismatch' \
  -- env ALLOY_JAR="$WORK/fake.jar" "$CHECK" "$TESTDATA/verdicts"
no_verdicts "jar hash mismatch"

run_case "no mise stops before Alloy (exit 3)" 3 \
  'java' \
  -- env ALLOY_MISE="$WORK/no-such-mise" "$CHECK" "$TESTDATA/verdicts"
no_verdicts "no mise"

# A mise that makes Alloy's exec run only the first command, as when the JVM
# dies part way: the receipt then holds fewer commands than the model has.
cat >"$WORK/partial-mise" <<'EOF'
#!/usr/bin/env bash
args=()
seen=0
for a in "$@"; do
  args+=("$a")
  if [ "$a" = exec ]; then
    seen=$((seen + 1))
    [ "$seen" = 2 ] && args+=(-c 0)
  fi
done
exec mise "${args[@]}"
EOF
chmod +x "$WORK/partial-mise"
run_case "run that stops part way (exit 1)" 1 \
  '^OK +Verdicts/Bounded' '^DIFF +Verdicts: error, Alloy exited 0 after 1 of 4' \
  -- env ALLOY_MISE="$WORK/partial-mise" "$CHECK" "$TESTDATA/verdicts"

run_case "model dir without covered.tsv (exit 3)" 3 \
  -- "$CHECK" "$TESTDATA"

# --- formal.yml ---------------------------------------------------------------

# shellcheck source=../formal/workflow.sh
. "$REPO/tools/formal/workflow.sh"

# uncovered YML DIR...: prints each path the workflow's paths filter misses
# (the model dir's .als files and every file in its covered.tsv), and each
# model dir that no step passes to check.sh.
uncovered() {
  local yml=$1
  shift
  local dir rel path wanted
  for dir in "$@"; do
    rel=${dir#"$REPO"/}
    if ! [ -f "$yml" ] || ! grep -qE "tools/alloy/check\.sh +$rel( |$)" "$yml"; then
      echo "no check.sh step: $rel"
    fi
    wanted=()
    while IFS= read -r path; do wanted+=("${path#"$REPO"/}"); done < <(find "$dir/model" -name '*.als' | sort)
    while IFS= read -r path; do wanted+=("$path"); done < <(covered_paths "$dir/covered.tsv")
    workflow_unfiltered "$yml" "${wanted[@]}"
  done
}

cat >"$WORK/formal-missing.yml" <<'EOF'
on:
  pull_request:
    paths:
      - 'tools/alloy/testdata/verdicts/model/*.als'
jobs:
  alloy:
    steps:
      - run: tools/alloy/check.sh tools/alloy/testdata/verdictsX
EOF
missing=$(uncovered "$WORK/formal-missing.yml" "$TESTDATA/verdicts")
if [ "$missing" = $'no check.sh step: tools/alloy/testdata/verdicts\ntools/alloy/testdata/verdicts/model/lib/counter.als\ntools/alloy/testdata/verdicts/impl.txt' ]; then
  pass "workflow check catches a missing step, a module under lib/ and a covered file"
else
  fail "workflow check: got: $missing"
fi

models=()
for covered in "$REPO"/tools/alloy/*/covered.tsv; do
  [ -f "$covered" ] && [ "$(dirname "$covered")" != "$TESTDATA" ] && models+=("$(dirname "$covered")")
done
if [ "${#models[@]}" -gt 0 ]; then
  missing=$(uncovered "$WORKFLOW" "${models[@]}")
  if [ -z "$missing" ]; then
    pass "formal.yml covers and checks ${#models[@]} Alloy model(s)"
  else
    fail "formal.yml misses:"
    while IFS= read -r path; do echo "        $path"; done <<<"$missing"
  fi
else
  fail "no Alloy model under tools/alloy/*/ has covered.tsv"
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "test: $failures case(s) failed"
  exit 1
fi
echo "test: all cases passed"
