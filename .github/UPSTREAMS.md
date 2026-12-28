# Watching pi-claude-code

`Watch pi-claude-code` (`workflows/upstreams.yml`) runs Mondays at 07:23 UTC, or manually from Actions, and only on `main`. It lists new commits in pi's own `earendil-works/pi-claude-code`, and the state of its two image PRs, in one issue. Closing the issue acknowledges the current checkpoint; new commits reopen it.

It needs Actions, and Issues under **Settings → General**. No personal token is needed. GitHub disables schedules after 60 days without repository activity: re-enable the workflow from Actions, or with `gh workflow enable upstreams.yml`.
