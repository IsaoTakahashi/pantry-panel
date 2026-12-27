# shellcheck shell=bash
# Reads .github/workflows/formal.yml for the self-tests of tools/tla and
# tools/alloy. Source this file; it defines functions only.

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

# workflow_unfiltered YML PATH...: prints each PATH that the workflow's paths
# filter does not match (every PATH when YML is missing).
workflow_unfiltered() {
  local yml=$1
  shift
  local regexes=() p re hit
  if [ -f "$yml" ]; then
    while IFS= read -r p; do regexes+=("$(glob_regex "$p")"); done < <(awk '
      /^[[:space:]]*paths:/ { inside = 1; next }
      inside && /^[[:space:]]*-[[:space:]]/ {
        sub(/^[[:space:]]*-[[:space:]]*/, ""); gsub(/["\047]/, ""); print; next
      }
      inside && !/^[[:space:]]*(#|$)/ { inside = 0 }
    ' "$yml")
  fi
  for p in "$@"; do
    hit=0
    for re in "${regexes[@]+"${regexes[@]}"}"; do
      if [[ "$p" =~ $re ]]; then hit=1; break; fi
    done
    [ "$hit" = 1 ] || echo "$p"
  done
}

# covered_paths COVERED: prints the paths covered.tsv lists.
covered_paths() {
  local path
  while IFS=$'\t' read -r path _; do
    case "$path" in '' | \#*) continue ;; esac
    echo "$path"
  done <"$1"
}
