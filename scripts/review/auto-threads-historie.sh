#!/usr/bin/env bash
# History check of a PR branch for private names (REVIEW-1): the names are read from a file outside
# the repo, one per line, so this public script never holds them. Prints one count per commit and
# the total over `git log -p <base>..<head>`; 0 = clean.
# Usage: auto-threads-historie.sh <checkout> <names file> [base] [head]
set -u
REPO=$1 NAMES=$2 BASE=${3:-origin/main} HEAD=${4:-HEAD}
PAT=$(paste -sd'|' "$NAMES")
for c in $(git -C "$REPO" rev-list "$BASE..$HEAD"); do
  echo "$(git -C "$REPO" log -1 --format='%h %s' "$c"): $(git -C "$REPO" show "$c" | grep -icE "$PAT")"
done
echo "total git log -p $BASE..$HEAD: $(git -C "$REPO" log -p "$BASE..$HEAD" | grep -icE "$PAT")"
