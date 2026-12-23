#!/usr/bin/env bash
# Self-test for tools/tla/check.sh, plus the check that formal.yml's paths
# filter covers every model and the implementation files it lists, and that
# the workflow runs check.sh on every model.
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

# scratch NAME [CFG...]: copies the verdicts fixture into a fresh root laid out
# like the repo, so a case can change files without touching the real tree.
# Keeps only the named configs (default: Pass) to save TLC runs, with their
# lines of expect.tsv. Prints the copied model dir.
scratch() {
  local root="$WORK/$1"
  shift
  local keep=("${@:-Pass}")
  local dir="$root/tools/tla/testdata/verdicts"
  mkdir -p "$(dirname "$dir")"
  cp -R "$TESTDATA/verdicts" "$dir"
  local cfg name
  for cfg in "$dir"/model/*.cfg; do
    name=$(basename "$cfg" .cfg)
    printf '%s\n' "${keep[@]}" | grep -qx "$name" || rm "$cfg"
  done
  grep -E "^($(IFS='|'; echo "${keep[*]}"))	" "$TESTDATA/verdicts/expect.tsv" >"$dir/expect.tsv"
  echo "$dir"
}

# --- verdicts ---------------------------------------------------------------

run_case "verdicts match: pass, invariant fail, temporal fail" 0 \
  '^OK +Pass: pass' '^OK +SafetyFail: fail .*Small' '^OK +LivenessFail: fail .*ReachesNever' \
  -- "$CHECK" "$TESTDATA/verdicts"

run_case "syntax error is verdict error (exit 1)" 1 \
  '^DIFF +Broken: error' \
  -- "$CHECK" "$TESTDATA/broken"

dir=$(scratch wrong-expect)
printf 'Pass\tfail\tBounded\n' >"$dir/expect.tsv"
run_case "verdict differs from expectation (exit 1)" 1 \
  '^DIFF +Pass: pass \(expected fail\)' \
  -- env TLA_ROOT="$WORK/wrong-expect" "$CHECK" "$dir"

dir=$(scratch no-expect)
cp "$dir/model/Pass.cfg" "$dir/model/Extra.cfg"
run_case "config without an expectation (exit 1)" 1 \
  'Extra' \
  -- env TLA_ROOT="$WORK/no-expect" "$CHECK" "$dir"

dir=$(scratch missing-cfg)
printf 'Gone\tpass\tBounded\n' >>"$dir/expect.tsv"
run_case "expectation without a config (exit 1)" 1 \
  'Gone' \
  -- env TLA_ROOT="$WORK/missing-cfg" "$CHECK" "$dir"

dir=$(scratch two-columns)
printf 'Pass\tpass\n' >"$dir/expect.tsv"
run_case "expect.tsv line without properties (exit 3)" 3 \
  'Pass' \
  -- env TLA_ROOT="$WORK/two-columns" "$CHECK" "$dir"

# --- which property ------------------------------------------------------------

dir=$(scratch other-invariant SafetyFail)
printf 'SafetyFail\tfail\tBounded\n' >"$dir/expect.tsv"
printf 'SPECIFICATION Spec\nCONSTANT Max = 3\nINVARIANTS\n    Bounded\n    Small\nCHECK_DEADLOCK FALSE\n' >"$dir/model/SafetyFail.cfg"
run_case "fail from another invariant than expected (exit 1)" 1 \
  '^DIFF +SafetyFail: .*Small' \
  -- env TLA_ROOT="$WORK/other-invariant" "$CHECK" "$dir"

dir=$(scratch not-in-cfg SafetyFail)
printf 'SafetyFail\tfail\tBounded\n' >"$dir/expect.tsv"
run_case "expected failing property absent from the config (exit 1)" 1 \
  '^DIFF +SafetyFail: .*Bounded' \
  -- env TLA_ROOT="$WORK/not-in-cfg" "$CHECK" "$dir"

dir=$(scratch two-temporal LivenessFail)
printf 'SPECIFICATION Spec\nCONSTANT Max = 3\nPROPERTIES\n    ReachesMax\n    ReachesNever\nCHECK_DEADLOCK FALSE\n' >"$dir/model/LivenessFail.cfg"
run_case "temporal fail with two temporal properties is ambiguous (exit 1)" 1 \
  '^DIFF +LivenessFail: .*ReachesMax' \
  -- env TLA_ROOT="$WORK/two-temporal" "$CHECK" "$dir"

dir=$(scratch pass-missing-property)
printf 'Pass\tpass\tBounded,Small\n' >"$dir/expect.tsv"
run_case "pass config missing a listed property (exit 1)" 1 \
  '^DIFF +Pass: .*Small' \
  -- env TLA_ROOT="$WORK/pass-missing-property" "$CHECK" "$dir"

# --- drift ------------------------------------------------------------------

dir=$(scratch drift)
printf '# a comment that --rehash keeps\n' | cat - "$dir/covered.tsv" >"$dir/covered.tsv.new"
mv "$dir/covered.tsv.new" "$dir/covered.tsv"
echo "changed" >>"$dir/impl.txt"
run_case "covered file changed (exit 2)" 2 \
  '^OK +Pass: pass' 'tools/tla/testdata/verdicts/impl.txt' \
  -- env TLA_ROOT="$WORK/drift" "$CHECK" "$dir"

run_case "--rehash records the current hashes" 0 \
  -- env TLA_ROOT="$WORK/drift" "$CHECK" --rehash "$dir"
if grep -qx '# a comment that --rehash keeps' "$dir/covered.tsv"; then
  pass "--rehash keeps comment lines"
else
  fail "--rehash dropped the comment line of covered.tsv"
fi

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
printf 'Pass\tfail\tBounded\n' >"$dir/expect.tsv"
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

run_case "no mise stops before TLC (exit 3)" 3 \
  'java' \
  -- env TLA_MISE="$WORK/no-such-mise" "$CHECK" "$TESTDATA/verdicts"
if grep -qE '^(OK|DIFF) ' "$LAST_LOG"; then
  fail "no mise: TLC ran anyway"
fi

run_case "model dir without expect.tsv (exit 3)" 3 \
  -- "$CHECK" "$TESTDATA"

# --- formal.yml ---------------------------------------------------------------

# glob_regex PATTERN: GitHub's filter glob as an extended regex. ** matches
# any characters, * and ? stop at /.
glob_regex() {
  local glob=$1 out="" c
  while [ -n "$glob" ]; do
    case "$glob" in
      '**'*) out+='.*'; glob=${glob:2} ;;
      '*'*) out+='[^/]*'; glob=${glob:1} ;;
      '?'*) out+='[^/]'; glob=${glob:1} ;;
      *)
        c=${glob:0:1}
        case "$c" in [.+\(\)\[\]\{\}\|^\$\\]) out+="\\$c" ;; *) out+=$c ;; esac
        glob=${glob:1}
        ;;
    esac
  done
  echo "^$out\$"
}

# uncovered YML DIR...: prints each path the workflow's paths filter misses
# (the model dir's expect.tsv and every file in its covered.tsv), and each
# model dir that no step passes to check.sh.
uncovered() {
  local yml=$1
  shift
  local regexes=()
  if [ -f "$yml" ]; then
    while IFS= read -r p; do regexes+=("$(glob_regex "$p")"); done < <(awk '
      /^[[:space:]]*paths:/ { inside = 1; next }
      inside && /^[[:space:]]*-[[:space:]]/ {
        sub(/^[[:space:]]*-[[:space:]]*/, ""); gsub(/["\047]/, ""); print; next
      }
      inside && !/^[[:space:]]*(#|$)/ { inside = 0 }
    ' "$yml")
  fi
  local dir rel path re hit
  for dir in "$@"; do
    rel=${dir#"$REPO"/}
    if ! [ -f "$yml" ] || ! grep -qE "tools/tla/check\.sh +$rel( |$)" "$yml"; then
      echo "no check.sh step: $rel"
    fi
    local wanted=("$rel/expect.tsv")
    while IFS=$'\t' read -r path _; do
      case "$path" in '' | \#*) continue ;; esac
      wanted+=("$path")
    done <"$dir/covered.tsv"
    for path in "${wanted[@]}"; do
      hit=0
      for re in "${regexes[@]+"${regexes[@]}"}"; do
        if [[ "$path" =~ $re ]]; then hit=1; break; fi
      done
      [ "$hit" = 1 ] || echo "$path"
    done
  done
}

missing=$(uncovered "$TESTDATA/formal-missing-path.yml" "$TESTDATA/verdicts")
if grep -qx 'tools/tla/testdata/verdicts/impl.txt' <<<"$missing" &&
  grep -qx 'no check.sh step: tools/tla/testdata/verdicts' <<<"$missing"; then
  pass "workflow check catches a missing path and a missing check.sh step"
else
  fail "workflow check missed something (got: $missing)"
fi

missing=$(uncovered "$TESTDATA/formal-glob.yml" "$TESTDATA/verdicts")
if [ "$missing" = $'tools/tla/testdata/verdicts/expect.tsv\ntools/tla/testdata/verdicts/impl.txt' ]; then
  pass "paths check reads * as GitHub does (stops at /)"
else
  fail "paths check glob: got: $missing"
fi

models=()
for covered in "$REPO"/tools/*/covered.tsv; do
  [ -f "$covered" ] && models+=("$(dirname "$covered")")
done
if [ "${#models[@]}" -gt 0 ]; then
  missing=$(uncovered "$WORKFLOW" "${models[@]}")
  if [ -z "$missing" ]; then
    pass "formal.yml covers and checks ${#models[@]} model(s)"
  else
    fail "formal.yml misses:"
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
