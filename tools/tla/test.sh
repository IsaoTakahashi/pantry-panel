#!/usr/bin/env bash
# Self-test for tools/tla/check.sh, plus the check that formal.yml's paths
# filter covers every model and the implementation files it lists.
#   tools/tla/test.sh
# Exit 0 = every case behaves as expected.
set -euo pipefail

TLA_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$TLA_DIR/../.." && pwd)
CHECK="$TLA_DIR/check.sh"
TESTDATA="$TLA_DIR/testdata"
WORKFLOW="$REPO/.github/workflows/formal.yml"

TMP_BASE=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TMP_BASE%/}/tla-test.XXXXXX")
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

# scratch NAME: copies the verdicts fixture into a fresh root laid out like the
# repo, so a case can change files without touching the real tree. Keeps only
# the Pass config to save TLC runs. Prints the copied model dir.
scratch() {
  local root="$WORK/$1"
  local dir="$root/tools/tla/testdata/verdicts"
  mkdir -p "$(dirname "$dir")"
  cp -R "$TESTDATA/verdicts" "$dir"
  rm "$dir/model/SafetyFail.cfg" "$dir/model/LivenessFail.cfg"
  printf 'Pass\tpass\n' >"$dir/expect.tsv"
  echo "$dir"
}

# --- verdicts ---------------------------------------------------------------

run_case "verdicts match: pass, invariant fail, temporal fail" 0 \
  '^OK +Pass: pass' '^OK +SafetyFail: fail' '^OK +LivenessFail: fail' \
  -- "$CHECK" "$TESTDATA/verdicts"

run_case "syntax error is verdict error (exit 1)" 1 \
  '^DIFF +Broken: error' \
  -- "$CHECK" "$TESTDATA/broken"

dir=$(scratch wrong-expect)
printf 'Pass\tfail\n' >"$dir/expect.tsv"
run_case "verdict differs from expectation (exit 1)" 1 \
  '^DIFF +Pass: pass \(expected fail\)' \
  -- env TLA_ROOT="$WORK/wrong-expect" "$CHECK" "$dir"

dir=$(scratch no-expect)
cp "$dir/model/Pass.cfg" "$dir/model/Extra.cfg"
run_case "config without an expectation (exit 1)" 1 \
  'Extra' \
  -- env TLA_ROOT="$WORK/no-expect" "$CHECK" "$dir"

dir=$(scratch missing-cfg)
printf 'Pass\tpass\nGone\tpass\n' >"$dir/expect.tsv"
run_case "expectation without a config (exit 1)" 1 \
  'Gone' \
  -- env TLA_ROOT="$WORK/missing-cfg" "$CHECK" "$dir"

# --- drift ------------------------------------------------------------------

dir=$(scratch drift)
echo "changed" >>"$dir/impl.txt"
run_case "covered file changed (exit 2)" 2 \
  '^OK +Pass: pass' 'tools/tla/testdata/verdicts/impl.txt' \
  -- env TLA_ROOT="$WORK/drift" "$CHECK" "$dir"

run_case "--rehash records the current hashes" 0 \
  -- env TLA_ROOT="$WORK/drift" "$CHECK" --rehash "$dir"

run_case "no drift after --rehash (exit 0)" 0 \
  '^OK +Pass: pass' \
  -- env TLA_ROOT="$WORK/drift" "$CHECK" "$dir"

dir=$(scratch missing-file)
rm "$dir/impl.txt"
run_case "covered file missing (exit 2)" 2 \
  'tools/tla/testdata/verdicts/impl.txt' \
  -- env TLA_ROOT="$WORK/missing-file" "$CHECK" "$dir"

dir=$(scratch drift-and-diff)
echo "changed" >>"$dir/impl.txt"
printf 'Pass\tfail\n' >"$dir/expect.tsv"
run_case "drift does not hide a verdict difference (exit 1)" 1 \
  '^DIFF +Pass' 'tools/tla/testdata/verdicts/impl.txt' \
  -- env TLA_ROOT="$WORK/drift-and-diff" "$CHECK" "$dir"

# --- infrastructure -----------------------------------------------------------

echo "not the tla2tools jar" >"$WORK/fake.jar"
run_case "jar hash mismatch stops before TLC (exit 3)" 3 \
  'hash mismatch' \
  -- env TLA_JAR="$WORK/fake.jar" "$CHECK" "$TESTDATA/verdicts"
if grep -qE '^(OK|DIFF) ' "$LAST_LOG"; then
  fail "jar hash mismatch: TLC ran anyway"
fi

run_case "model dir without expect.tsv (exit 3)" 3 \
  -- "$CHECK" "$TESTDATA"

# --- formal.yml paths ---------------------------------------------------------

# uncovered YML DIR...: prints each path the workflow's paths filter misses:
# the model dir itself (its expect.tsv) and every file in its covered.tsv.
uncovered() {
  local yml=$1
  shift
  local patterns=()
  if [ -f "$yml" ]; then
    while IFS= read -r p; do patterns+=("$p"); done < <(awk '
      /^[[:space:]]*paths:/ { inside = 1; next }
      inside && /^[[:space:]]*-[[:space:]]/ {
        sub(/^[[:space:]]*-[[:space:]]*/, ""); gsub(/["\047]/, ""); print; next
      }
      inside && !/^[[:space:]]*(#|$)/ { inside = 0 }
    ' "$yml")
  fi
  local dir path pat hit
  for dir in "$@"; do
    local wanted=("${dir#"$REPO"/}/expect.tsv")
    while IFS=$'\t' read -r path _; do
      case "$path" in '' | \#*) continue ;; esac
      wanted+=("$path")
    done <"$dir/covered.tsv"
    for path in "${wanted[@]}"; do
      hit=0
      for pat in "${patterns[@]+"${patterns[@]}"}"; do
        # shellcheck disable=SC2053 # $pat is a glob on purpose
        [[ "$path" == $pat ]] && { hit=1; break; }
      done
      [ "$hit" = 1 ] || echo "$path"
    done
  done
}

missing=$(uncovered "$TESTDATA/formal-missing-path.yml" "$TESTDATA/verdicts")
if echo "$missing" | grep -qx 'tools/tla/testdata/verdicts/impl.txt'; then
  pass "paths check catches a covered file missing from the workflow"
else
  fail "paths check missed tools/tla/testdata/verdicts/impl.txt (got: $missing)"
fi

models=()
for covered in "$REPO"/tools/*/covered.tsv; do
  [ -f "$covered" ] && models+=("$(dirname "$covered")")
done
if [ "${#models[@]}" -gt 0 ]; then
  missing=$(uncovered "$WORKFLOW" "${models[@]}")
  if [ -z "$missing" ]; then
    pass "formal.yml paths cover ${#models[@]} model(s)"
  else
    fail "formal.yml paths miss:"
    while IFS= read -r path; do echo "        $path"; done <<<"$missing"
  fi
else
  pass "no model has covered.tsv yet; nothing to compare with formal.yml"
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "test: $failures case(s) failed"
  exit 1
fi
echo "test: all cases passed"
