# Release flow

Just Shipped fits around the release tool you already use. It never creates a tag or a release, and it commits nothing to your default branch.

## The three steps

1. **Preview.** When a release pull request opens or updates, `justshipped preview` generates the bundle, pushes its text files and pictures behind the words to a branch of their own, `justshipped/<version>` (the **bundle branch**), and creates or updates one comment on the pull request showing the notes.
2. **Refine.** Edit the files on the bundle branch on GitHub, or locally in the [studio](studio.md), whose **Push to release** button commits and pushes for you. A file you edited is kept on the next preview; tick its box in the comment to have it written again. A kept file does not follow the release: when a change is merged after your edit, the run, the comment and `check` name the items the file does not mention (see [When an edited file falls behind](#when-an-edited-file-falls-behind)).
3. **Ship.** When the release is published, `justshipped ship` takes the bundle from the branch exactly as it is, draws the images again from their sidecars, writes the Release body, attaches the bundle zip, runs every other target in the config (scheduler drafts, a webhook, ...), and deletes the branch.

With `review.require_approval: true` (see [`review`](config.md#review)), ship sends approved pieces only. If a target is skipped because its piece is not approved, ship keeps the bundle branch (making it if there was none), records there what it did send, and says which pieces wait. Approve them in the studio, **Push to release**, and run ship again by hand (`workflow_dispatch`): what was already sent is updated, not made again. Ship runs in CI, so it sees the approvals only when `review.share_on_branch` is on: approvals are kept on the computer they were made on by default.

The preview comment opens with [Is it ready?](#is-it-ready): what is still missing from the launch.

Both commands read the GitHub event and do nothing, with exit 0, on an event that is not theirs, so one workflow can call them on every event.

```yaml
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: preview # or: ship
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

AI in CI needs a provider key secret. Without one, and with no `model.provider` in the config, the run is rules-only; a provider named in the config whose key is missing fails with exit 5, and so does a model whose call fails in a stage that decides or writes public text, with the cause printed and nothing written (see [When the model fails](config.md#when-the-model-fails)). Add `--no-ai` to `args` for a rules-only run. [GitHub Action](action.md) has the inputs and permissions.

## Is it ready?

`justshipped check [bundle]` tells you what is missing from a release's launch before it ships, so nothing goes out half-ready. It is a check, not a writer: it never changes the bundle and never fixes anything for you. It uses rules only, with no model call, so it costs nothing to run in CI. The same list opens the preview comment and sits at the top of the [studio](studio.md)'s launch kit.

```sh
justshipped check                  # the newest bundle
justshipped check 2.1.0 --json     # one JSON object: { bundle, ready, findings }
justshipped check --strict         # exit 7 when any finding is an error
```

Each finding has a fixed id (scripts can match on it), a plain sentence and where to fix it:

| Id | Kind | When |
| --- | --- | --- |
| `written-without-model` | warning | A model was set up, its call failed, and the run was allowed to write by rules (`--allow-rules-fallback`): `release.json` lists files the rules wrote. Run `generate` again once the model works. |
| `top-item-no-screenshot` | warning | `outputs.screenshots` is on and the most important item has no screenshot. Add a `screenshot: /path` line to its pull request. |
| `top-item-no-image` | warning | Screenshots are off, images are on, and no image features the most important item. |
| `unchecked-claims` | warning | A file holds a sentence the [claim check](outputs.md#sentences-to-check) flagged, still in the text, and nobody has approved that piece since. |
| `destination-credentials` | error | A target in the config names a variable (`*_env`, its default included) that is not set. Only the name is shown. |
| `destination-settings` | error | A target's settings are not valid, as `doctor` would report them. |
| `store-over-limit` | error | App Store or Google Play text, in any language, is over the store's limit (4,000 and 500 characters). |
| `social-over-limit` | error | A social post, in any language, is over its channel's limit. |
| `launch-over-limit` | error | A Product Hunt tagline or description, a Show HN title or a Reddit title or body is over the site's limit. A first comment has no documented limit, so it is not measured. |
| `docs-may-need-update` | warning | A listed item touches a path in [`release.docs_paths`](config.md#release) and no file under `docs/` changed in the release. |
| `prerelease-announced` | warning | The release is a pre-release and still has social posts or store text that would be shared. |
| `edited-file-missing-items` | warning, an error with `--strict` | A file a person edited, in any language, does not mention an item that is new since the edit, or still mentions one the release no longer lists on its own. One finding per file, naming the items. See [When an edited file falls behind](#when-an-edited-file-falls-behind). |

By default `check` only reports and exits 0. With `--strict` it exits 7 when any finding is an error, so CI can stop `ship` until the launch is ready (see [any CI](ci.md#gate-ship-on-the-check)). In CI, run it where the same secrets as `ship` are set, or every target reads as missing its credentials.

## When an edited file falls behind

The first edit you make to a file keeps that file whole from then on: later runs never reword it. They also never add to it, so on a release pull request that keeps receiving merges, an edited changelog can miss a feature the posts written after it mention.

That gap is never silent. When an edit is first kept, `release.json` records which items the release listed (`covers`, on the file's text override). Every later run compares that with the release's items now and, for each kept text file (the changelog, the post, social posts, store text, the newsletter, chat and launch copy, the versions for other readers, and each of them in every language), says:

- which items it **does not mention**: new since your edit;
- which items it **still mentions** although the release no longer lists them on their own: the change was removed, or bundled into the small fixes. An item whose change became a security, embargoed, excluded or internal one is counted, never named.

You see it in four places:

- `generate` and `preview` print it under "Kept a person's edits in …", repeat it as a warning, and list it in `--json` as `editedFiles` (`file`, `missing`, `gone`, `goneNotNamed`, `appended`). A kept file gets no check mark: it was not written.
- `justshipped check` reports `edited-file-missing-items`, a warning that `--strict` turns into an error (exit 7).
- The preview comment shows that finding under "Is it ready?" and a count beside the kept files.
- The studio's Refine screen for the file lists the items.

To clear it, bring the file up to date yourself (editing it again starts the comparison from the release as it is then), have it written again (tick its box in the comment, **Reset to AI version** in the studio, or `generate --fresh`), or let the tool add the new items:

```sh
justshipped generate --edited-files append   # this run only; also on preview and ship
```

```yaml
review:
  edited_files: append   # every run; the default is keep
```

With `append`, the items that are new since your edit are added to an edited `changelog.md` in the changelog's own form, at the end of their section (`## New`, `## Improved`, `## Fixed`), above the generic and security lines when they end it; a section the file lacks is added beside the ones it has. No line you wrote is reworded, removed or moved, and the run names what it added. Translations are then made from the changelog with the items in it. A changelog with none of those sections, or whose section holds no list, is kept as it is with the warning: the tool cannot tell where a new item goes. The same holds for every other piece and for a changelog you edited in another language: a post is prose with no place per item, so it is kept, with the warning. `append` never removes an item the release no longer lists.

A file kept by a version that did not record its items says nothing until its next run, which records them.

## What counts as a release pull request

| Release tool | Preview runs on | Example workflow |
| --- | --- | --- |
| release-please | its release PR | [`release-please.yml`](../examples/workflows/release-please.yml) |
| Changesets | the "Version Packages" PR | [`changesets.yml`](../examples/workflows/changesets.yml) |
| semantic-release | pull requests to the default branch, with the version from a dry run | [`semantic-release.yml`](../examples/workflows/semantic-release.yml) |
| none | any pull request labeled `release:preview` | |

The tool is inferred from the repository, or set with [`release.tool`](config.md#release).

## Single-shot mode

With no release pull request, generate and ship in one run:

- on a tag push: [`tag-push.yml`](../examples/workflows/tag-push.yml)
- by hand, for a version you name: [`workflow-dispatch.yml`](../examples/workflows/workflow-dispatch.yml)

When `ship` finds no bundle branch it generates the bundle in the same run. If the published release's body already holds the notes, the run does nothing, so a re-run never replaces reviewed notes; a manual run writes them again.

## Ranges and versions

By default a release ends at `HEAD` and starts at the previous release tag. `v1.2.3` and `1.2.3` are both release tags.

```sh
justshipped generate --to v2.0.0          # the release that ends at this tag
justshipped generate v1.0.0..v2.0.0       # an explicit range
justshipped generate --version 2.0.0      # name the version yourself
```

- When `HEAD` has commits after the last release tag and you name neither, the run stops with "Cannot tell the version", names that tag and prints both commands: `--to <tag>` for the last release, `--version <next>` for the unreleased work.
- A stable release starts at the previous stable tag; a pre-release at the previous tag of any kind. A pre-release bundle skips social and store outputs unless [`release.prerelease`](config.md#release) turns them on.
- In a monorepo, set `release.tag_pattern` (`web@*`) and `release.paths` (`[apps/web]`) so only that app's tags and changes count.
- Squash-merge and merge-commit histories both work. When a pull request and its commits are both collected, the pull request is what is listed.

## Untagged releases

For continuous deployment with no tags, each run covers everything since the last shipped release. The end of the last shipped release is kept in a git ref, `justshipped/<app>/last` by default, and versions are dates such as `2026.11.30`. See [`merge-to-main.yml`](../examples/workflows/merge-to-main.yml) and [`release.untagged`](config.md#release).

## Other hosts

`preview` and `ship` are for GitHub. On GitLab, Gitea, Forgejo or any other CI, run `justshipped generate` and then `justshipped publish`, with a `gitlab-release` or `gitea-release` target for the Release body: see [GitLab CI/CD](gitlab.md), [any CI](ci.md) and [Targets](targets.md).

## Re-runs

Every step can run again safely. The preview comment, the Release body, the zip asset and a pull request are updated in place, and a scheduler updates the drafts it made instead of creating new ones, using the ids recorded in the bundle's `published.json`. Details are in [Targets](targets.md#re-runs).
