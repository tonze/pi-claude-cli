# Look up only the workflow's own issue, including a previously closed one.
issue_record() {
  gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/issues?state=all&per_page=100" |
    jq -c --arg title "$1" 'first(.[][] | select(.pull_request == null and .user.login == "github-actions[bot]" and .title == $title)) // {}'
}

publish_issue() {
  local number
  number=$(jq -r '.number // empty' <<<"$1")
  if [[ -n "$number" ]]; then
    gh api --silent -X PATCH "repos/$GITHUB_REPOSITORY/issues/$number" -f state=open -F "body=@$3"
  else
    gh api --silent "repos/$GITHUB_REPOSITORY/issues" -f "title=$2" -F "body=@$3"
  fi
}
