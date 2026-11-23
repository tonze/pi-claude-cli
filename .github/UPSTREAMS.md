# Upstream checks

`Watch upstreams` runs Mondays at 07:23 UTC, or manually from Actions. It runs only on the fork's default branch. Enable Actions in the fork, enable Issues under **Settings → General**, and allow GitHub Actions to create pull requests under **Settings → Actions → General → Workflow permissions**. No personal token is needed. The workflow requests write access only for its publishing jobs; the candidate's tests run separately with read-only access and no persisted Git credentials.

The sync job merges upstream into `automation/upstream-main` without force-pushing. Review the resulting PR and its `upstream / tests` status before merging it. If a merge conflicts, resolve it manually from the fork issue. Don't reuse the automation branch for other work. A second issue tracks new `pi-claude-code` commits and the two image PRs; closing the issue acknowledges the current checkpoint. New commits reopen it.

Scheduled workflows are disabled by default in forks. After the workflow reaches `main`, enable it in Actions and use **Run workflow** to check it. GitHub also disables schedules after 60 days without repository activity. Re-enable the workflow from Actions (or `gh workflow enable upstreams.yml`) after an inactive period; manual dispatch is available between weekly checks.
