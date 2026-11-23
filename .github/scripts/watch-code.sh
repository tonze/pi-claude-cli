#!/usr/bin/env bash
set -euo pipefail
source .github/scripts/upstream-issue.sh
repo=earendil-works/pi-claude-code
title='Recheck pi-claude-code for screenshot workloads'
issue=$(issue_record "$title")
# The comparison that selected this fork reviewed this commit. Later runs use
# the checkpoint written only after the issue was successfully published.
previous=$(jq -r '.body // ""' <<<"$issue" | sed -nE 's/^<!-- reviewed: ([a-f0-9]{40}) -->$/\1/p' | tail -1)
previous=${previous:-d5b5e04c314d3452d357174d16d10dda34daa2d2}
latest=$(gh api "repos/$repo/commits/main" --jq .sha)
if [[ "$previous" == "$latest" ]]; then exit 0; fi
body=$(mktemp)
{
  printf 'New changes since the [last check](https://github.com/%s/compare/%s...%s):\n\n' "$repo" "$previous" "$latest"
  gh api --paginate "repos/$repo/compare/$previous...$latest?per_page=100" --jq '.commits[] | "- [\(.sha[0:8])](\(.html_url))"'
  for pr in 32 68; do
    state=$(gh api "repos/$repo/pulls/$pr" --jq 'if .merged then "merged" else .state + ", not merged" end')
    if [[ "$pr" == 32 ]]; then what='first-message image'; else what='image pruning'; fi
    printf '\n[%s, #%s](https://github.com/%s/pull/%s): %s.\n' "$what" "$pr" "$repo" "$pr" "$state"
  done
  printf '\n<!-- reviewed: %s -->\n' "$latest"
} > "$body"
publish_issue "$issue" "$title" "$body"
