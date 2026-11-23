#!/usr/bin/env bash
set -euo pipefail
source .github/scripts/upstream-issue.sh
repo=dmmulroy/pi-claude-cli
branch=automation/upstream-main
git fetch --no-tags "https://github.com/$repo.git" refs/heads/main
up=$(git rev-parse FETCH_HEAD)
base=$(git rev-parse origin/main)
if git merge-base --is-ancestor "$up" "$base"; then exit 0; fi

# Continue the automation branch without rewriting its history. Merge objects,
# not a working tree: upstream code never runs in this write-enabled job.
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
head=$(git rev-parse --verify --quiet "origin/$branch" || printf '%s' "$base")
for target in "$base" "$up"; do
  if git merge-base --is-ancestor "$target" "$head"; then continue; fi
  if tree=$(git merge-tree --write-tree "$head" "$target"); then
    head=$(git commit-tree "$tree" -p "$head" -p "$target" -m "Merge $target into the fork update")
  else
    code=$?
    if [[ "$code" != 1 ]]; then exit "$code"; fi
    title='Upstream merge conflict: pi-claude-cli'
    body=$(mktemp)
    printf 'Merging `%s` into `%s` conflicts. Resolve the update to [upstream main](https://github.com/%s/commit/%s) manually. No branch was changed.\n' "$target" "$head" "$repo" "$up" > "$body"
    publish_issue "$(issue_record "$title")" "$title" "$body"
    exit 0
  fi
done
git push origin "$head:refs/heads/$branch"
pr=$(gh pr list -R "$GITHUB_REPOSITORY" --head "$branch" --base main --state open --json number --jq '.[0].number // empty')
if [[ -z "$pr" ]]; then
  gh pr create -R "$GITHUB_REPOSITORY" --base main --head "$branch" --title 'Merge upstream pi-claude-cli' --body 'Review the upstream changes with the local account-routing patch. The weekly workflow tests the exact PR head.'
fi
gh api --silent "repos/$GITHUB_REPOSITORY/statuses/$head" -f state=pending -f context='upstream / tests'
printf 'candidate=%s\n' "$head" >> "$GITHUB_OUTPUT"
