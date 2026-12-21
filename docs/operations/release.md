# Release runbook

> For maintainers. Using tiklive? See [docs/user](../user/).

tiklive ships as one npm package, `tiklive`. Releases use
[Changesets](https://github.com/changesets/changesets) and GitHub Actions, on two channels, with no approvals:

- **Nightly:** built on a schedule, at most every six hours, when `main` has new commits and pending changesets.
  Merging a PR doesn't build one by itself.
- **Stable:** every Monday, the latest nightly is promoted if it hasn't been released yet. One button does the
  same at any other time.

This follows [T3 Code's release flow](https://github.com/pingdotgg/t3code/blob/main/docs/operations/release.md).

## Changesets

Contributors add a changeset in any PR that changes the published package:

```sh
bun run changeset        # pick the bump (patch, minor or major) and write a one-line summary
```

Commit the generated `.changeset/*.md` file. Only `tiklive` is versioned. The workspace packages `contracts`,
`core` and `client` are private, so Changesets ignores them and they're bundled into `tiklive`.

A PR without a changeset (docs, CI, tests) doesn't release anything when it merges.

## Nightly

Only the maintainer can merge to `main`: they're the only collaborator with write access. CI (`ci.yml`) runs on
every push to `main`, but releasing is separate. The **Release** workflow (`release.yml`) runs every hour, and its
first job decides whether a nightly is due: the last nightly is at least six hours old and `main` has commits it
doesn't have. Otherwise the run stops there, so a busy day of merges makes at most four nightlies, and a quiet day
none. When one is due:

1. CI runs against `main`'s head commit. If it fails, nothing ships.
2. With pending changesets, `changeset version --snapshot nightly` versions them as a nightly of the next version,
   for example `0.6.0-nightly.20261012173210` while `0.6.0` is pending. Nothing is committed: the changesets
   stay pending on `main` until a stable release.
3. `tiklive` is published under the npm `nightly` dist-tag (`npx tiklive@nightly`). `latest` doesn't move.
4. The commit is tagged `vX.Y.Z-nightly.<timestamp>` and gets a GitHub prerelease with the pending changelog.
   Prereleases are never marked latest.

To build a nightly of `main` right away (to ship sooner than the schedule, or to retry a failed one): Actions → **Release** →
**Run workflow** on `main`, channel `nightly`.

## Stable

The **Release** workflow runs a stable release every Monday at 14:45 UTC. If the latest nightly was already released,
there's nothing new and the run does nothing. To release at another time: Actions → **Release** → **Run workflow** on
`main`, channel `stable`.

A stable release promotes the **latest nightly**, not the tip of `main`, so a stable release only ships code that already ran as a nightly. Changes merged after that nightly
wait for the next release.

1. On the nightly's commit, `changeset version` bumps the version (the one the nightly previewed:
   `0.6.0-nightly.*` ships as `0.6.0`) and writes the `CHANGELOG.md` entries. The workflow commits that as
   "Release: vX.Y.Z" and merges it into `main` (a fast-forward when nothing landed after the nightly).
2. `tiklive` is published to npm under `latest` (trusted publishing, OIDC, no tokens).
3. The `vX.Y.Z` GitHub Release is created on that commit with the server's changelog as notes.

To change what the stable release contains, change what's on `main` and wait for (or start) the next nightly.

### When something fails

- **CI fails on a push:** no nightly was published. Fix it in a new PR.
- **A nightly fails to publish:** run **Release** with channel `nightly`. A new nightly version is cut each run.
- **The version commit can't be merged into `main`** (a conflict): nothing was published. Fix `main`, wait for the
  next nightly, and promote that.
- **npm publish fails after the version commit:** fix the cause, then use **Re-run failed jobs**, or run
  **Release** with channel `stable` again. It finds the version commit on `main` and continues from there.
- **The GitHub Release fails:** npm already has the version. Use **Re-run failed jobs**.

Useful commands:

- `bun run release -- --dry-run` packs the package and shows what would be published, without publishing.
- A version with a prerelease suffix publishes under a dist-tag named after it: `0.6.0-nightly.*` under `nightly`,
  `0.3.0-next.1` under `next`.

## Environment and secrets

The release jobs run in a GitHub environment named `release`. It allows only the `main` branch and has no required
reviewers, and only the maintainer can push to `main`. Publishing needs no secrets.

npm's trusted publisher for `tiklive` is set to GitHub repository `talkaboutdesign/tiklive`, workflow
`release.yml`, environment `release`, and allows direct publishing (not stage-only).

## One-time migration: the rename to `tiklive`

The four `@tiklive/*` packages (`server`, `core`, `contracts`, `client`) became one package, `tiklive`. Do these
steps once, in order.

1. **First publish of `tiklive`, by hand, before the next release.** npm can only attach a trusted publisher to
   a package that already exists. Right after this change merges, and before running **Release**, publish the
   current version (`0.3.0`) from an up-to-date `main`:

   ```sh
   bun install && bun run build
   bun run release --otp=123456     # the 2FA code from your authenticator app
   ```

   Don't publish a newer version by hand: the Release workflow only creates the GitHub Release when it publishes
   the version itself.

2. **Add the trusted publisher** on npmjs.com for the `tiklive` package: GitHub repository
   `talkaboutdesign/tiklive`, workflow `release.yml`, environment `release`.
3. **Deprecate the old packages**, so installs point to the new name:

   ```sh
   npm deprecate @tiklive/server "Moved to tiklive"
   npm deprecate @tiklive/core "Moved to tiklive"
   npm deprecate @tiklive/contracts "Moved to tiklive"
   npm deprecate @tiklive/client "Moved to tiklive"
   ```

The import map (old name → new name) is in [library.md](../user/library.md#migrating-from-the-old-packages).
