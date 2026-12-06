#!/usr/bin/env bash
# commit-msg hook: subject line must be English (ASCII) and at most 100 characters.
# git strips comments and leading blank lines, so the subject is the first non-blank, non-comment line.
subject="$(grep -v -e '^#' -e '^[[:space:]]*$' "$1" | head -n1)"
case "$subject" in "Merge "*|'Revert "'*|"fixup! "*|"squash! "*) exit 0 ;; esac
if [ "$(printf '%s' "$subject" | wc -m | tr -d ' ')" -gt 100 ]; then
  echo "commit-msg: subject is longer than 100 characters: $subject" >&2; exit 1
fi
if LC_ALL=C grep -q '[^ -~]' <<<"$subject"; then
  echo "commit-msg: subject must be English (ASCII only): $subject" >&2; exit 1
fi
