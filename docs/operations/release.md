# Release runbook

> For maintainers. Using tiklive? See [docs/user](../user/).

tiklive ships as one npm package, `tiklive`. Releases use
[Changesets](https://github.com/changesets/changesets) and GitHub Actions, on two channels, with no approvals:

- **Nightly** runs when a push to `main` adds or updates a `tiklive` changeset.
- **Stable** promotes the latest nightly when the maintainer runs the workflow manually.

## Changesets

Contributors add a changeset in any PR that changes the published package:

```sh
bun run changeset        # pick the bump (patch, minor or major) and write a one-line summary
```

Commit the generated `.changeset/*.md` file. Only `tiklive` is versioned. The workspace packages `contracts`,
`core` and `client` are private, so Changesets ignores them and they're bundled into `tiklive`.

Changes limited to repository docs, CI or tests usually need no changeset. The package README,
license and bundled overlays ship with `tiklive`, so include a changeset when editing them.

## Nightly

Neither channel runs on a timer. Pull requests run CI as usual. On `main`, GitHub starts **Release** only for
pushes that touch `.changeset/*.md` (excluding `README.md`) or a manual request. The first job checks that the
push added or updated a patch, minor or major bump for `tiklive` since the last nightly. Deletions, empty
changesets and commits already covered by a nightly stop there. An unchanged pending changeset can't trigger
another nightly on an unrelated merge.

1. Release calls **CI** once for the eligible commit on `main`. If any check fails, nothing ships.
2. `changeset version --snapshot nightly` versions the pending changesets as a nightly of the next version,
   for example `0.6.0-nightly.20261012173210` while `0.6.0` is pending. Nothing is committed: the changesets
   stay pending on `main` until a stable release.
3. `tiklive` is published under the npm `nightly` dist-tag (`npx tiklive@nightly`). `latest` doesn't move.
4. The commit is tagged `vX.Y.Z-nightly.<timestamp>` and gets a GitHub prerelease with the pending changelog.
   Prereleases are never marked latest.

To retry a failed nightly, choose Actions → **Release** → **Run workflow** on `main`, channel `nightly`.
The retry checks all changesets since the last nightly and still requires passing CI.

## Stable

Choose Actions → **Release** → **Run workflow** on `main`, channel `stable`. If there is no nightly or its
stable tag already exists, the workflow stops before the publishing job.

A stable release promotes the **latest nightly**, not the tip of `main`, so a stable release only ships code that already ran as a nightly. Changes merged after that nightly
wait for the next release.

1. On the nightly's commit, `changeset version` bumps the version (the one the nightly previewed:
   `0.6.0-nightly.*` ships as `0.6.0`) and writes the `CHANGELOG.md` entries. The workflow commits that as
   "Release: vX.Y.Z" and merges it into `main` (a fast-forward when nothing landed after the nightly).
2. `tiklive` is published to npm under `latest` (trusted publishing, OIDC, no tokens).
3. The `vX.Y.Z` GitHub Release is created on that commit with the server's changelog as notes.

To change what the stable release contains, merge the change with a changeset and promote the resulting nightly.

### When something fails

- **CI fails on a push:** fix it in a new PR. If the fix needs no changeset, retry the nightly manually.
- **A nightly fails to publish:** run **Release** with channel `nightly`.
- **The version commit can't be merged into `main`** (a conflict): nothing was published. Fix `main`, wait for the
  next nightly, and promote that.
- **npm publish fails after the version commit:** fix the cause, then use **Re-run failed jobs**, or run
  **Release** with channel `stable` again. It finds the version commit on `main` and continues from there.
- **The GitHub Release fails:** npm already has the version. Use **Re-run failed jobs**.

Useful commands:

- Run `bun run build` first. Then `bun run release -- --dry-run` checks the registry and packs any unpublished version without publishing it.
- A prerelease uses its identifier as the npm dist-tag. For example, `X.Y.Z-nightly.<timestamp>` uses `nightly`.

## Environment and secrets

Only the maintainer can push to `main`. The GitHub environment named `release` allows only `main` and has no
required reviewers. Both npm jobs use this environment for trusted publishing with deployment tracking disabled.
GitHub records a deployment when the **GitHub Release** job starts after a successful publish with a version.

npm's trusted publisher for `tiklive` is set to GitHub repository `talkaboutdesign/tiklive`, workflow
`release.yml`, environment `release`, and allows direct publishing (not stage-only).

## Earlier package names

The former `@tiklive/*` packages are now subpaths of `tiklive`. The
[import map for existing users](../user/library.md#migrating-from-the-old-packages) lists each replacement.
Use the release workflow above for all releases.
