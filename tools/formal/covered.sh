# shellcheck shell=bash
# covered.tsv drift detection shared by tools/tla/check.sh and tools/alloy/check.sh.
# Source this file; it defines functions only.
#
# covered.tsv lines: <repo-relative path><TAB><git hash-object of the file>.
# Lines that are blank or start with # are comments and --rehash keeps them.
#
# The caller defines die (prints and exits 3).

# covered_rehash ROOT COVERED: records the current hash of every listed file.
# Dies (exit 3) without changing COVERED when a listed file is missing.
covered_rehash() {
  local root=$1 covered=$2 tmp="$2.tmp" line path missing
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ "$line" =~ ^[[:space:]]*(#|$) ]]; then
      printf '%s\n' "$line"
      continue
    fi
    path=${line%%$'\t'*}
    [ -f "$root/$path" ] || { echo "MISSING $path"; continue; }
    printf '%s\t%s\n' "$path" "$(git hash-object "$root/$path")"
  done <"$covered" >"$tmp"
  if grep -q '^MISSING ' "$tmp"; then
    missing=$(sed -n 's/^MISSING //p' "$tmp")
    rm -f "$tmp"
    die "cannot rehash, files are missing: $missing"
  fi
  mv "$tmp" "$covered"
}

# covered_drift ROOT COVERED: sets the array COVERED_DRIFTED to each listed
# file that changed ("<path>") or is gone ("<path> (missing)").
covered_drift() {
  local root=$1 covered=$2 path want
  COVERED_DRIFTED=()
  while IFS=$'\t' read -r path want; do
    if [ ! -f "$root/$path" ]; then
      COVERED_DRIFTED+=("$path (missing)")
    elif [ "$(git hash-object "$root/$path")" != "$want" ]; then
      COVERED_DRIFTED+=("$path")
    fi
  done < <(grep -vE '^[[:space:]]*(#|$)' "$covered" || true)
}

# covered_report REHASH_CMD: prints the DRIFT block for COVERED_DRIFTED (the
# CI steps in formal.yml read these lines) and returns 1 when there is drift.
covered_report() {
  [ "${#COVERED_DRIFTED[@]}" -gt 0 ] || return 0
  echo "DRIFT covered files changed since the model was last compared with them:"
  printf '        %s\n' "${COVERED_DRIFTED[@]}"
  echo "        Re-check the model against these files, then run: $1"
  return 1
}
