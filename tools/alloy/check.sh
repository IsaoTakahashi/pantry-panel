#!/usr/bin/env bash
# Run every command of one Alloy model directory and compare each verdict with
# the command's own `expect`, then compare covered.tsv with the implementation.
#   tools/alloy/check.sh <model-dir>           check
#   tools/alloy/check.sh --rehash <model-dir>  record the current hashes in covered.tsv
#
# <model-dir> holds:
#   model/<Name>.als      one or more models to run; every command in them needs
#                         an explicit `expect 0` or `expect 1`
#                         check ... expect 0: no counterexample within the scope
#                         check ... expect 1: a counterexample exists
#                         run   ... expect 1: an instance exists (reachability)
#   model/lib/*.als       modules the models open (not run on their own)
#   covered.tsv           <repo-relative path><TAB><git hash-object of the file>
#   migrations.txt        optional: the file names in backend/db/migrations when
#                         the model was last compared with them, one per line. A
#                         migration added or removed since then is drift, like a
#                         changed covered file; --rehash records the current names
#
# Alloy's `exec` exits 1 when some verdict differs from its `expect` (0 when all
# match), but the exit code does not name the command, and it does not tell a
# mismatch from a crash or a run that stopped part way. So this reads each
# command's verdict from <out>/receipt.json: a command with a "solution" is SAT;
# "expects" is absent for expect 0, 1 for expect 1 (Alloy also turns expect 2
# and up into 1), and -1 when the command has no expect.
#
# Exit codes:
#   0  every verdict matches its expectation, no drift
#   1  some verdict differs from its expectation (a model that does not compile
#      counts as a verdict)
#   2  every verdict matches, but a covered file changed or is missing, or a
#      migration was added or removed (migrations.txt)
#   3  the check itself could not run (bad arguments, files, jar hash, a command
#      without expect, two commands with one name)
#
# Environment overrides (used by tools/alloy/test.sh):
#   ALLOY_ROOT    root that covered.tsv paths are relative to (default: repo root)
#   ALLOY_JAR     Alloy jar path (default: cached under ~/.cache/pantry-panel-alloy)
#   ALLOY_MISE    mise command that provides java (default: mise)
#   ALLOY_SOLVER  SAT solver for exec -s (default: sat4j, pure Java)
set -euo pipefail

ALLOY_VERSION=6.2.0
ALLOY_SHA256=6b8c1cb5bc93bedfc7c61435c4e1ab6e688a242dc702a394628d9a9801edb78d

REPO=$(cd "$(dirname "$0")/../.." && pwd)
ROOT=${ALLOY_ROOT:-$REPO}
MISE=${ALLOY_MISE:-mise}
SOLVER=${ALLOY_SOLVER:-sat4j}
JAR=${ALLOY_JAR:-${XDG_CACHE_HOME:-$HOME/.cache}/pantry-panel-alloy/alloy-$ALLOY_VERSION.jar}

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
[ -f "$DIR/covered.tsv" ] || die "$DIR/covered.tsv is missing"

# --- covered files ------------------------------------------------------------

# shellcheck source=../formal/covered.sh
. "$REPO/tools/formal/covered.sh"

MIGRATIONS=backend/db/migrations

# migration_names: the file names in $ROOT/$MIGRATIONS, sorted bytewise so the
# listing does not depend on the locale.
migration_names() {
  [ -d "$ROOT/$MIGRATIONS" ] || die "no directory $ROOT/$MIGRATIONS for $DIR/migrations.txt"
  find "$ROOT/$MIGRATIONS" -mindepth 1 -maxdepth 1 -type f -exec basename {} \; | LC_ALL=C sort
}

if [ "$rehash" = 1 ]; then
  covered_rehash "$ROOT" "$DIR/covered.tsv"
  echo "check: recorded current hashes in $DIR/covered.tsv"
  if [ -f "$DIR/migrations.txt" ]; then
    names=$(migration_names)
    printf '%s\n' "$names" >"$DIR/migrations.txt"
    echo "check: recorded the current migrations in $DIR/migrations.txt"
  fi
  exit 0
fi

covered_drift "$ROOT" "$DIR/covered.tsv"

# A migration added since the model was last compared is "<path> (new)", one
# removed is "<path> (removed)"; formal.yml reads the path before the space.
if [ -f "$DIR/migrations.txt" ]; then
  names=$(migration_names)
  while IFS= read -r name; do
    COVERED_DRIFTED+=("$MIGRATIONS/$name (new)")
  done < <(LC_ALL=C comm -13 <(grep -v '^[[:space:]]*$' "$DIR/migrations.txt" | LC_ALL=C sort) <(printf '%s\n' "$names"))
  while IFS= read -r name; do
    COVERED_DRIFTED+=("$MIGRATIONS/$name (removed)")
  done < <(LC_ALL=C comm -23 <(grep -v '^[[:space:]]*$' "$DIR/migrations.txt" | LC_ALL=C sort) <(printf '%s\n' "$names"))
fi

models=()
for file in "$DIR"/model/*.als; do
  [ -f "$file" ] && models+=("$file")
done
[ "${#models[@]}" -gt 0 ] || die "$DIR/model holds no .als file"

# --- Alloy ------------------------------------------------------------------------

"$MISE" exec -C "$REPO" java -- java -version >/dev/null 2>&1 ||
  die "cannot run java through '$MISE exec java'; install mise, then run: mise install java"

if [ -z "${ALLOY_JAR:-}" ] && [ ! -f "$JAR" ]; then
  mkdir -p "$(dirname "$JAR")"
  curl -fsSL -o "$JAR.tmp" "https://github.com/AlloyTools/org.alloytools.alloy/releases/download/v$ALLOY_VERSION/org.alloytools.alloy.dist.jar" ||
    die "could not download Alloy $ALLOY_VERSION"
  mv "$JAR.tmp" "$JAR"
fi
[ -f "$JAR" ] || die "no jar at $JAR"
echo "$ALLOY_SHA256  $JAR" | shasum -a 256 -c --quiet - >/dev/null 2>&1 ||
  die "Alloy jar hash mismatch; delete $JAR and rerun"

# verdicts RECEIPT: one line per command, "<name> <check|run> <SAT|UNSAT> <expects>",
# in the order Alloy ran them. expects is 0, 1, or -1 (no expect in the model).
verdicts() {
  python3 -I -c '
import json, sys
commands = json.load(open(sys.argv[1]))["commands"]
for name, c in commands.items():
    print(name, c.get("type", "?"), "SAT" if "solution" in c else "UNSAT", c.get("expects", 0))
' "$1"
}

TMP_BASE=${TMPDIR:-/tmp}
OUT_DIR=$(mktemp -d "${TMP_BASE%/}/alloy-$NAME.XXXXXX")
status=0
for file in "${models[@]}"; do
  model=$(basename "$file" .als)
  out="$OUT_DIR/$model"
  log="$OUT_DIR/$model.log"
  start=$SECONDS
  # mise exec -C runs from the repo root to pick up .mise.toml's java, so every path is absolute.
  alloy=0
  "$MISE" exec -C "$REPO" java -- java --enable-native-access=ALL-UNNAMED -jar "$JAR" \
    exec -f -s "$SOLVER" -o "$out" "$file" >"$log" 2>&1 || alloy=$?
  secs=$((SECONDS - start))
  if [ ! -f "$out/receipt.json" ]; then
    echo "DIFF  $model: error, Alloy wrote no receipt (does the model compile?) — ${secs}s — log: $log"
    status=1
    continue
  fi
  rows=$(verdicts "$out/receipt.json") || die "$model: cannot read $out/receipt.json"
  # receipt.json keys commands by name, so two commands with one name would
  # silently collapse into one. Alloy prints one "NN. " line per command run.
  ran=$(grep -cE '^[0-9]+\. +(check|run) ' "$log" || true)
  listed=$(grep -c . <<<"$rows" || true)
  [ "$ran" = "$listed" ] ||
    die "$model: Alloy ran $ran command(s) but receipt.json lists $listed; give every command its own name"
  [ "$listed" -gt 0 ] || die "$model: the model has no commands"
  # The commands the model declares, to catch a run that stopped part way.
  # The listing pads the index: "9 . Check ...", "10. Check ...".
  declared=$("$MISE" exec -C "$REPO" java -- java --enable-native-access=ALL-UNNAMED -jar "$JAR" \
    commands "$file" 2>/dev/null | grep -cE '^[0-9]+ *\. (Check|Run) ' || true)
  diffs=0
  while read -r cmd type got expects; do
    case "$expects" in
      0) want=UNSAT ;;
      1) want=SAT ;;
      -1) die "$model: command '$cmd' has no expect; add expect 0 or expect 1" ;;
      *) die "$model: command '$cmd' has expect $expects; use expect 0 or expect 1" ;;
    esac
    if [ "$got" = "$want" ]; then
      echo "OK    $model/$cmd: $type $got (expect $expects)"
    else
      echo "DIFF  $model/$cmd: $type $got (expect $expects) — instance in $out"
      diffs=$((diffs + 1))
      status=1
    fi
  done <<<"$rows"
  # Alloy exits 1 when a verdict differs from its expect. Non-zero with
  # every verdict matching, or fewer commands run than declared, means the run
  # did not finish (the JVM died, say), so the verdicts above are not all of them.
  if [ "$ran" != "$declared" ] || { [ "$alloy" != 0 ] && [ "$diffs" = 0 ]; }; then
    echo "DIFF  $model: error, Alloy exited $alloy after $ran of $declared command(s) — log: $log"
    status=1
  fi
  echo "      $model: $listed command(s), ${secs}s"
done
echo "check: Alloy logs and instances in $OUT_DIR"

if ! covered_report "tools/alloy/check.sh --rehash ${DIR#"$REPO"/}"; then
  [ "$status" = 0 ] && status=2
fi
exit "$status"
