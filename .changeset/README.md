# Changesets

This folder holds the pending [changesets](https://github.com/changesets/changesets) of the repo. Run `pnpm changeset` to add one.

## Writing a changeset

Changeset summaries are copied verbatim into the public changelog. Write them as changelog entries.

- Public-facing only: what users see, get, or must do. Never internal refactors, file moves, or renamed internals.
- Top level is plain paragraphs, never bullets. Changesets renders each file as `- <commit>: <first line>`, so a leading `- ` becomes a bullet inside a bullet.
- Start every top-level paragraph with a past-tense changelog verb: `Added`, `Removed`, `Updated`, `Upgraded`, `Deprecated`, `Replaced`, `Fixed`, `Changed`, `Renamed`.
- Nested levels are bullets with details of their paragraph, placed directly under it with no blank line. Prefer starting them with a verb, but skip it when it reads unnaturally.
- Describe what changed. A verb like `Kept` or `Preserved` says nothing happened; name the fix instead.
- One paragraph per discrete change, separated by a blank line.
- When users must act (breaking change, new required config), say what to do and link the migration guide.

```md
<!-- BAD: bullet at the top level, present tense, describes behavior that did not change, mixes unrelated changes -->
- Keep the published catalog when the worker fails to start, and print more logs in `--check`.

<!-- GOOD -->
Fixed a worker that fails to start replacing the published catalog.

Updated `output-worker --check` to cover more of the worker startup:
- Loads the project's hook files, so a broken hook file fails the check.
- Validates the shutdown and log level variables when set.
```
