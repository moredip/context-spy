# Notes for coding agents

## Git workflow

This project uses trunk-based development:

- For small changes, such as a docs edit, work on `main` and leave the
  changes uncommitted for review.
- Check with the human before you commit to `main` or merge into it.
- For longer tasks, such as implementing a plan, which will benefit from multiple atomic commits, create a short-lived
  feature branch off `main`. short-lived means on the order of hours, not days. Commit to it
  as you go.
- Don't create pull requests.
- Keep each commit small and working: run `npm test` before you commit.

## Plans

Save plans in `.ai/plans/`. Start each filename with the date you create
the plan, in `YYYY-MM-DD` format, for example
`.ai/plans/2026-12-08-token-display.md`.
