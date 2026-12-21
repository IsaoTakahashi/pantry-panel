#!/usr/bin/env bash
# Model-check one model directory under every TLC config and compare each
# verdict with expect.tsv, then compare covered.tsv with the implementation.
#   tools/tla/check.sh <model-dir>           check
#   tools/tla/check.sh --rehash <model-dir>  record the current hashes in covered.tsv
#
# <model-dir> holds:
#   model/<Spec>.tla   exactly one spec
#   model/<Name>.cfg   one TLC config per setting
#   expect.tsv         <Name><TAB>pass|fail   (# starts a comment)
#   covered.tsv        <repo-relative path><TAB><git hash-object of the file>
#
# Exit codes:
#   0  every verdict matches its expectation, no drift
#   1  some verdict differs from its expectation (error counts as a verdict)
#   2  every verdict matches, but a covered file changed or is missing
#   3  the check itself could not run (bad arguments, files, jar hash)
#
# Environment overrides (used by tools/tla/test.sh):
#   TLA_ROOT  root that covered.tsv paths are relative to (default: repo root)
#   TLA_JAR   tla2tools.jar path (default: cached under ~/.cache/pantry-panel-tla)
set -euo pipefail

TLA_VERSION=1.7.4
TLA_SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88

REPO=$(cd "$(dirname "$0")/../.." && pwd)
ROOT=${TLA_ROOT:-$REPO}
JAR=${TLA_JAR:-${XDG_CACHE_HOME:-$HOME/.cache}/pantry-panel-tla/tla2tools-$TLA_VERSION.jar}

die() { echo "check: $*" >&2; exit 3; }

rehash=0
if [ "${1:-}" = "--rehash" ]; then
  rehash=1
  shift
fi
[ $# = 1 ] || die "usage: $0 [--rehash] <model-dir>"
[ -d "$1" ] || die "no such directory: $1"
DIR=$(cd "$1" && pwd)
NAME=$(basename "$DIR")
[ -f "$DIR/expect.tsv" ] || die "$DIR/expect.tsv is missing"
[ -f "$DIR/covered.tsv" ] || die "$DIR/covered.tsv is missing"

# Prints the non-comment, non-blank lines of a TSV file.
rows() { grep -vE '^[[:space:]]*(#|$)' "$1" || true; }

# --- covered files ------------------------------------------------------------

if [ "$rehash" = 1 ]; then
  tmp="$DIR/covered.tsv.tmp"
  while IFS=$'\t' read -r path _; do
    [ -f "$ROOT/$path" ] || die "cannot rehash, file is missing: $path"
    printf '%s\t%s\n' "$path" "$(git hash-object "$ROOT/$path")"
  done < <(rows "$DIR/covered.tsv") >"$tmp"
  mv "$tmp" "$DIR/covered.tsv"
  echo "check: recorded current hashes in $DIR/covered.tsv"
  exit 0
fi

drifted=()
while IFS=$'\t' read -r path want; do
  if [ ! -f "$ROOT/$path" ]; then
    drifted+=("$path (missing)")
  elif [ "$(git hash-object "$ROOT/$path")" != "$want" ]; then
    drifted+=("$path")
  fi
done < <(rows "$DIR/covered.tsv")

# --- configs and expectations -------------------------------------------------

specs=("$DIR"/model/*.tla)
[ "${#specs[@]}" = 1 ] && [ -f "${specs[0]}" ] || die "$DIR/model must hold exactly one .tla file"
SPEC=${specs[0]}

status=0
expected=()
while IFS=$'\t' read -r cfg want _; do
  case "$want" in
    pass | fail) expected+=("$cfg:$want") ;;
    *) die "expect.tsv: '$cfg' has expectation '$want', want pass or fail" ;;
  esac
done < <(rows "$DIR/expect.tsv")

for file in "$DIR"/model/*.cfg; do
  [ -f "$file" ] || continue
  cfg=$(basename "$file" .cfg)
  if ! printf '%s\n' "${expected[@]+"${expected[@]}"}" | grep -q "^$cfg:"; then
    echo "DIFF  $cfg: config has no line in expect.tsv"
    status=1
  fi
done

# --- TLC ------------------------------------------------------------------------

if [ -z "${TLA_JAR:-}" ] && [ ! -f "$JAR" ]; then
  mkdir -p "$(dirname "$JAR")"
  curl -fsSL -o "$JAR.tmp" "https://github.com/tlaplus/tlaplus/releases/download/v$TLA_VERSION/tla2tools.jar" ||
    die "could not download tla2tools $TLA_VERSION"
  mv "$JAR.tmp" "$JAR"
fi
[ -f "$JAR" ] || die "no jar at $JAR"
echo "$TLA_SHA256  $JAR" | shasum -a 256 -c --quiet - >/dev/null 2>&1 ||
  die "tla2tools.jar hash mismatch; delete $JAR and rerun"

TMP_BASE=${TMPDIR:-/tmp}
OUT_DIR=$(mktemp -d "${TMP_BASE%/}/tla-$NAME.XXXXXX")
for entry in "${expected[@]+"${expected[@]}"}"; do
  cfg=${entry%%:*}
  want=${entry##*:}
  if [ ! -f "$DIR/model/$cfg.cfg" ]; then
    echo "DIFF  $cfg: expect.tsv names it, but model/$cfg.cfg is missing"
    status=1
    continue
  fi
  log="$OUT_DIR/$cfg.log"
  start=$SECONDS
  # mise exec -C runs from the repo root to pick up .mise.toml's java, so every path is absolute.
  mise exec -C "$REPO" java -- java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
    -workers auto -cleanup -metadir "$OUT_DIR/$cfg.states" \
    -config "$DIR/model/$cfg.cfg" "$SPEC" >"$log" 2>&1 || true
  secs=$((SECONDS - start))
  if grep -q "Model checking completed. No error has been found." "$log"; then
    got=pass
  elif grep -qE "is violated|Temporal properties were violated" "$log"; then
    got=fail
  else
    got=error
  fi
  what=$(grep -oE 'Invariant [A-Za-z0-9_]+ is violated|Temporal properties were violated' "$log" | head -1 || true)
  states=$(grep -oE '[0-9,]+ distinct states found' "$log" | tail -1 || true)
  detail="${what:+$what; }${states:-no state count}, ${secs}s"
  if [ "$got" = "$want" ]; then
    echo "OK    $cfg: $got (expected $want) — $detail"
  else
    echo "DIFF  $cfg: $got (expected $want) — $detail — log: $log"
    status=1
  fi
done
echo "check: TLC logs and counterexamples in $OUT_DIR"

if [ "${#drifted[@]}" -gt 0 ]; then
  echo "DRIFT covered files changed since the model was last compared with them:"
  printf '        %s\n' "${drifted[@]}"
  echo "        Re-check the model against these files, then run: tools/tla/check.sh --rehash ${DIR#"$REPO"/}"
  [ "$status" = 0 ] && status=2
fi
exit "$status"
