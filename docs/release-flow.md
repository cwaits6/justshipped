# Release flow

Just Shipped fits around the release tool you already use. It never creates a tag, never publishes a release, and commits nothing to your default branch. It creates a release only when you ask for it, and then only as a draft ([`create_draft_release`](targets.md#forge-releases), off by default). Where a shipped bundle stays afterwards is yours to choose: see [Keeping bundles](#keeping-bundles).

## The three steps

1. **Preview.** When a release pull request opens or updates, `justshipped preview` generates the bundle, pushes its text files and pictures behind the words to a branch of their own, `justshipped/<version>` (the **bundle branch**), and creates or updates one comment on the pull request showing the notes.
2. **Refine.** Edit the files on the bundle branch on GitHub, or locally in the [studio](studio.md): `justshipped studio --from-branch <version>` fetches the bundle branch into the local bundle folder and opens it (`justshipped pull <version>` does the fetch alone), and the studio's **Push to release** button commits and pushes for you. The preview comment ends with that exact command; [`review.studio_command`](config.md#review) sets how it is written. See [Open a preview's bundle](studio.md#open-a-previews-bundle). A file you edited is kept on the next preview; tick its box in the comment to have it written again. A kept file does not follow the release: when a change is merged after your edit, the run, the comment and `check` name the items the file does not mention (see [When an edited file falls behind](#when-an-edited-file-falls-behind)).
3. **Ship.** When the release is published, `justshipped ship` takes the bundle from the branch exactly as it is, draws the images again from their sidecars, writes the Release body, attaches the bundle zip, runs every other target in the config (scheduler drafts, a webhook, ...), keeps the bundle where [`outputs.keep.mode`](#keeping-bundles) says (nowhere by default), and deletes the branch.

With `review.require_approval: true` (see [`review`](config.md#review)), ship sends approved pieces only. If a target is skipped because its piece is not approved, ship keeps the bundle branch (making it if there was none), records there what it did send, and says which pieces wait. Approve them in the studio, **Push to release**, and run ship again by hand (`workflow_dispatch`): what was already sent is updated, not made again. Ship runs in CI, so it sees the approvals only when `review.share_on_branch` is on: approvals are kept on the computer they were made on by default. `justshipped doctor` and `justshipped check` say so when `require_approval` is on, a workflow runs ship, and `share_on_branch` is off. The workflows `justshipped init` writes can be started by hand with the version ([Run ship again by hand](action.md#run-ship-again-by-hand)); one written before that needs the `workflow_dispatch` trigger added.

The preview comment opens with [Is it ready?](#is-it-ready): what is still missing from the launch.

### Which command when

Three commands send or show things. Only `ship` and `publish` send to targets, and they send the same targets: there is no third way to send.

| Command | Runs | Needs | What it does |
| --- | --- | --- | --- |
| `preview` | In CI on the release pull request | A `pull_request` event (`--local` rehearses it on your computer with a saved event file) | Pushes the bundle branch and posts the comment. Sends nothing to a target |
| `ship` | In CI when the release is published, or by hand | A `release` (published), tag `push` or `workflow_dispatch` event (`--plan` rehearses it with a saved event file and sends nothing) | Takes the bundle from the bundle branch (or generates it), writes the Release body and attaches the zip, runs every other target, keeps the bundle and deletes the bundle branch. **This finishes the job on GitHub** |
| `publish` | Anywhere: your computer, or CI on any host | A bundle folder (`generate` makes one) | Runs every target in the config on that folder. **This finishes the job everywhere else**, and on GitHub when you ship from your own computer. It never touches a bundle branch |

`ship` on your own computer, without an event, stops with "No event to read": run `publish` there instead, with the bundle the studio or `pull` left in the bundle folder. Both take `--check errors` to stop before anything is sent when the launch is not ready (see [Is it ready?](#is-it-ready)).

### What the preview comment shows

From top to bottom: "Is it ready?", the changelog, the [sentences to check](outputs.md#sentences-to-check), then two short lists, the social and store text, the Classification table of every change, and the files kept because a person edited them, each with a box to tick.

- **Left out.** Each change that did not reach the public notes, with the one-sentence reason recorded for it: an internal change, one bundled into the generic line, one a label or a revert excluded. Rules-only runs fill it too. For example: `- chore: bump the linter: Its commit type is configured as internal.`
- **Unsure.** Each change whose classification or wording is a close call, with why. The reason is always one of a fixed set of sentences (see [Left out and unsure](outputs.md#left-out-and-unsure)); a model's own words are never shown here. Nothing is blocked: [`check`](#is-it-ready) counts them as the warning `unsure-entries`.

The lists are safe to show on a public pull request:

- **Security and embargoed changes are counted, never named**, in both lists: "2 security or embargoed changes are counted here, not named."
- **Titles and reasons are collected text**, shown as plain words: no markup, no link, no mention, and nothing that could pass for a line of the checklist. A title is cut at 80 characters.
- **Each list is capped.** It shows at most `max_rows` rows (10 by default), then "And N more. See `release.json`.", and never more than about 6,000 characters. The bundle's record always has every one.

**The Classification table** lists every change with its audience, importance and who decided. By default each commit, ticket or issue that a pull or merge request in the bundle covers is listed under that request, marked `↳`, rather than as a row of its own further down; one linked to two requests sits under the first. The headline counts every change once and says how many requests carry theirs: "**40** changes (5 pull requests with their commits and tickets) became **13** items: …". The table shows at most 100 rows, nested ones included, then "And N more changes."; it is plain Markdown table syntax, which GitHub, GitLab and Gitea render alike, and its cells are escaped as before. [`review.change_table: flat`](config.md#review) keeps every change a row of its own and the headline without the count. Either way it is layout only: the bundle keeps every change.

**A worked-out version.** When the version was [worked out from the commits](#ranges-and-versions), a line under the heading says so and from what: "Version worked out from 12 commits since v1.2.0 (2 features, 3 fixes, 0 breaking changes): a minor release. Pass `--version` to name it."

Both lists come from the record in `release.json` (`leftOut` and `unsure`), so a comment for a bundle written before they were recorded shows neither. [`review.left_out`](config.md#review) and [`review.unsure`](config.md#review) turn each list off in the comment and set its row limit; with both off, the comment is laid out as it was before the lists existed. The lists are sections of their own, apart from the Classification table. Re-runs update the comment in place, and the tick boxes are read back as before.

**After ship: the launch checklist.** Ship creates drafts; posting them is yours. So `ship` (and `publish`) ends by saying what each target made and listing what still needs a person: each draft with its link, each piece to paste by hand (Slack, Discord, Product Hunt, Hacker News, Reddit, the clips), the store submission, the pieces held back because they are not approved, and the open warnings. The list is kept in the bundle (`launch-checklist.md`), shown with tick boxes in the studio, and posted as a comment on the release's merged pull request. See [The launch checklist](targets.md#the-launch-checklist); [`publish.checklist`](config.md#publish) chooses its sections or turns it off.

**When the tag has no release** (a local `publish`, or a tag pushed with no release made), the Release target says so and names the command that creates one; with `create_draft_release: true` it makes a draft release itself. See [Forge releases](targets.md#forge-releases).

**Exit codes.** `ship` exits 0 when every target ran, also when approvals held pieces back (its output then says "Partly sent" and names them); 7 with `--strict` or [`publish.strict`](config.md#publish) when a piece was held back or a target skipped or sent nothing; 6 when a target failed; 2 when the config is not valid, which includes a target entry that is not valid: nothing is sent then, unless [`publish.skip_invalid`](config.md#publish) lets the valid targets run (still exit 2, with each target not sent named). See [What a run prints](targets.md#what-a-run-prints).

`ship` checks every target's settings, the Release target it adds itself included, before it generates anything or pushes the bundle branch: a target that is not valid stops the run with exit 2 and nothing made.

Both commands read the GitHub event and do nothing, with exit 0, on an event that is not theirs, so one workflow can call them on every event. To try them on your own computer first, see [Rehearse it before the first release](#rehearse-it-before-the-first-release).

```yaml
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: preview # or: ship
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

AI in CI needs a provider key secret. Without one, and with no `model.provider` in the config, the run is rules-only; a provider named in the config whose key is missing fails with exit 5, and so does a model whose call fails in a stage that decides or writes public text, with the cause printed and nothing written (see [When the model fails](config.md#when-the-model-fails)). Add `--no-ai` to `args` for a rules-only run. [GitHub Action](action.md) has the inputs and permissions.

## Rehearse it before the first release

`preview` and `ship` normally run in CI, on a release pull request and on a published release. Both can be tried on your own computer first, start to finish, with nothing pushed, posted or sent:

| Command | What it does | What it writes | What it never does |
| --- | --- | --- | --- |
| `justshipped preview --local` | Everything `preview` does up to the push: reads the event, generates the bundle, builds the comment | The bundle folder, and the comment body in `preview-comment-<version>.md` beside it (or where `--comment-file` says). It prints the file's path | Push the bundle branch, read or post the comment, ask for a token |
| `justshipped ship --plan` | Everything `ship` does up to its targets: reads the event, checks every target's settings, takes the bundle from the bundle branch (or generates it), then asks each target what it would do, like [`publish --plan`](targets.md) | The bundle folder | Write the Release body, upload the zip, create a draft, push or delete the bundle branch, move the "since last run" marker, write `published.json` or the launch checklist |

Both read an event from a file, as CI hands it to them. In the app's repository (Pebble here), save two small payloads:

`pr.json`, a pull request labeled `release:preview`:

```json
{
  "action": "opened",
  "pull_request": { "number": 7, "state": "open", "labels": [{ "name": "release:preview" }] },
  "repository": { "full_name": "example/pebble", "default_branch": "main" }
}
```

`release.json`, a published release:

```json
{
  "action": "published",
  "release": { "tag_name": "v1.2.0", "draft": false, "prerelease": false },
  "repository": { "full_name": "example/pebble", "default_branch": "main" }
}
```

Then, in order:

```sh
# 1. The preview: the bundle, and the comment as a file to read.
justshipped preview --local --no-ai --version 1.2.0 --event pr.json --event-name pull_request

# 2. The ship: what the Release target and every other target would do.
justshipped ship --plan --no-ai --event release.json --event-name release
```

```
> Pebble 1.2.0: Preview: pull request labeled release:preview.
✓ Wrote the bundle to releases/1.2.0
✓ Wrote the preview comment to releases/preview-comment-1.2.0.md (952 bytes)
Nothing was pushed or posted.
```

```
> Plan for Pebble 1.2.0: Ship: the release was published.
✓ Generated the bundle in releases/1.2.0: no justshipped/1.2.0 branch to take it from
github-release: Update the release example/pebble v1.2.0
  - update the Release body (merge)
  - upload Pebble-1.2.0-bundle.zip (new)
Nothing was sent, pushed or deleted.
```

Drop `--no-ai` to rehearse with your model (that costs what a real run costs). A release pull request of your release tool works as the event too: `--version` is only needed for the `release:preview` label. `--json` on either command prints the same facts as one object (`local: true` and `commentFile`; `plan: true`, `targets`, `wouldDeleteBranch`, `wouldKeepBranch`, `wouldAdvanceMarker`).

The variables a run reads, and which of them a rehearsal needs:

| Variable | What it is | `preview --local` | `ship --plan` | The real run in CI |
| --- | --- | --- | --- | --- |
| `GITHUB_EVENT_PATH` | The event payload file | Or `--event` | Or `--event` | Set by the workflow |
| `GITHUB_EVENT_NAME` | `pull_request`, `release`, `push` or `workflow_dispatch` | Or `--event-name` | Or `--event-name` | Set by the workflow |
| `GITHUB_REPOSITORY` | `owner/name` | Not needed when the payload has `repository.full_name` or `origin` names it | The same | Set by the workflow |
| `GITHUB_TOKEN` | The token for comments and the Release | Not needed, and never asked for. A `github` source still reads pull requests with it when it is set | Optional: with it the Release target's plan can see the release, a draft included | Needed |
| `GITHUB_API_URL` | The API root, for GitHub Enterprise Server | Not read | Optional | Optional |

What to know before you rely on a rehearsal:

- **A plan reads.** Like `publish --plan`, a target's plan may ask its service what is there, with `GET` requests only. The Release target looks the release up, so before the release exists its line says so and names the command that makes one (`gh release create v1.2.0 --draft`), and the plan exits 6: the real `ship` would say the same. Make a draft release first, or set [`create_draft_release: true`](targets.md#forge-releases), to see the rest of its plan. The plans of the other targets are printed either way.
- **The API address must be `https`.** That rule is unchanged, so a stand-in API on a plain `http://` address is not a way to rehearse `ship`: it stops with exit 2 and `targets (github-release).api_url: Expected an https API root …`. Since this check now runs first, it stops before anything is generated or pushed.
- **No remote is needed.** A rehearsal pushes nothing, so a repository with no `origin` is fine: it is treated as having no bundle branch. When `origin` has the bundle branch, the rehearsal takes the bundle from it as the real run would.
- **Your local edits are safe.** If the bundle folder holds edits the bundle branch does not have, a rehearsal does not replace them: it uses the folder as it is and warns that the real run starts from the branch. Push the edits (**Push to release** in the studio) or take the branch's copy with `justshipped pull <version> --take-branch`.
- **A rehearsal is not the run.** It cannot show that the workflow's token may push a branch or comment. `justshipped doctor` checks credentials, and the first real preview on a pull request checks the rest without publishing anything.

### When git fails

`preview`, `ship`, `pull` and the studio's **Push to release** say a known git failure in one plain sentence, the same everywhere:

| What happened | What is said |
| --- | --- |
| The repository has no `origin` remote | This repository has no `origin` remote, so there is nowhere to push. Add a remote, then try again. |
| The key or token was refused | Git could not sign in to `origin`. Check that the key or token git uses here may write to the repository (in a workflow, the job needs contents: write), then try again. |
| The host cannot be reached | Git could not reach `origin`. Check the network and the remote's address (git remote -v), then try again. |
| The bundle branch changed meanwhile | `justshipped/1.2.0` changed on `origin` while this ran, so nothing was pushed. Run it again to start from the branch as it is now. |
| A branch rule or hook refused the push | `origin` refused the push to `justshipped/1.2.0`: a branch rule or a hook there does not allow it. Allow it for justshipped/ branches, then try again. |
| The remote repository is not there | The repository `origin` points at was not found, or git may not see it from here. Check the remote's address (git remote -v) and what the key or token may read. |

A sentence names the remote and the branch only, never the remote's address, which can hold a token. `--verbose` on `preview`, `ship`, `pull` and `studio --from-branch` adds a `git said:` line with git's own text, with any user and password in an address removed. The studio never shows git's own text. A git failure that is none of these is still printed in git's words, with the same removal.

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
| `written-without-model` | warning | A model was set up and the rules wrote some files instead: a call failed and the run was allowed to write by rules (`--allow-rules-fallback`), or the token cap was reached. `release.json` records who wrote each file (`writtenBy`, or `model.rulesWritten` in an older bundle); a file a person edited since is not counted. Run `generate --retry-fallbacks` once the model works: it asks the model only for those files. |
| `top-item-no-screenshot` | warning | `outputs.screenshots` is on and the most important item has no screenshot. Add a `screenshot: /path` line to its pull request. |
| `top-item-no-image` | warning | Screenshots are off, images are on, and no image features the most important item. |
| `unchecked-claims` | warning | A file holds a sentence the [claim check](outputs.md#sentences-to-check) flagged, still in the text, and nobody has approved that piece since. Cleared by approving the piece (`justshipped review approve <piece>`, or in the studio), by `justshipped claims add "<sentence>"` for a sentence that is true in every release, or by editing the sentence. A sentence you wrote yourself is not flagged. Never raised with `claims.level: off`. |
| `destination-credentials` | error | A target in the config names a variable (`*_env`, its default included) that is not set. Only the name is shown. |
| `destination-settings` | error | A target's settings are not valid, as `doctor` would report them. |
| `store-over-limit` | error | App Store or Google Play text, in any language, is over the store's limit (4,000 and 500 characters). |
| `social-over-limit` | error | A social post, in any language, is over its channel's limit. |
| `social-thread-over-limit` | error | A post of a social thread (`social/<channel>.thread.md`) is over its channel's limit; the finding names which posts. |
| `launch-over-limit` | error | A Product Hunt tagline or description, a Show HN title or a Reddit title or body is over the site's limit. A first comment has no documented limit, so it is not measured. |
| `docs-may-need-update` | warning | A listed item touches a path in [`release.docs_paths`](config.md#release) and no file under `docs/` changed in the release. |
| `prerelease-announced` | warning | The release is a pre-release and still has social posts or store text that would be shared. |
| `pieces-not-approved` | warning | [`review.require_approval`](config.md#review) is on and some pieces are not approved: `publish` and `ship` will hold them back. It says how many of how many, and names them. |
| `edited-file-missing-items` | warning, an error with `--strict` | A file a person edited, in any language, does not mention an item that is new since the edit, or still mentions one the release no longer lists on its own. One finding per file, naming the items. See [When an edited file falls behind](#when-an-edited-file-falls-behind). |
| `edited-file-old-item-name` | warning | A file a person edited still uses the title of an item that a person has since renamed. One finding per file, naming both titles. Never an error: the file is the person's. See [Renaming an item](outputs.md#renaming-an-item). |
| `item-rename-not-applied` | warning | An item's rename is on record and the files do not carry it: no run since the edit, [`review.item_renames`](config.md#review) is `mark`, or none of its changes is listed on its own now. |
| `images-no-public-address` | warning | The release has images, a target in the config takes images by public address only (Buffer, the email targets, dev.to, Hashnode, the webhook with `images: url`) and has no address of its own, and [`outputs.images.public`](targets.md#public-image-addresses) gives them none: it is `none`, or `site` with no `https` `outputs.site.url`, or `release` with no forge Release target that uploads them (none configured, or each with `image_assets: false`). With `publish --to`, a Release target counts only when it is chosen too. Under `release` there is no finding when an earlier run already recorded the images' addresses in `published.json`, since `publish` hands those to the target. One finding per target. |
| `approvals-not-shared` | error | [`review.require_approval`](config.md#review) is on, a workflow in `.github/workflows` runs `ship`, and `review.share_on_branch` is off: approvals stay on the reviewer's computer, so CI would send nothing. Only `justshipped check` reports it, since it is the one that reads the workflow files. |
| `unsure-entries` | warning | The run recorded changes whose classification or wording is a close call (`unsure` in `release.json`), and nobody has decided them since. The message gives the count and names no change. Look at them in the studio's "What's in this release" screen or the preview comment's "Unsure" list, and move the ones that sit in the wrong place: a change a person has placed is no longer counted. Never an error, so `--strict` does not fail on it. Not raised with [`review.unsure.check: false`](config.md#review), or for a bundle written before the list was recorded. |

By default `check` only reports and exits 0. With `--strict` it exits 7 when any finding is an error, so CI can stop `ship` until the launch is ready (see [any CI](ci.md#gate-ship-on-the-check)). In CI, run it where the same secrets as `ship` are set, or every target reads as missing its credentials. `check --from-branch <version>` checks the bundle on the bundle branch, as `ship` would take it, without touching the local bundle folder.

Nothing is blocked by the findings unless you ask for it, in one of two places:

- **The ship.** `ship --check errors` (or [`publish.check: errors`](config.md#publish)) runs the check on the bundle `ship` took, before anything is sent, and stops on an error: nothing is sent, pushed, kept or deleted, the findings are named, and it exits 7. `warnings` stops on any finding. `publish` takes the same flag and setting.
- **The merge.** With [`review.status.enabled`](config.md#review), `preview` posts the result as a commit status (`justshipped/ready` by default) on the pull request's head commit: `failure` when an error is found (or any finding, with `fail_on: warnings`), else `success`. Make it a required status check in a branch rule, and the release pull request cannot merge until the launch is ready. The job needs `statuses: write`; a status that cannot be posted is a warning, and the preview still succeeds.

The comment's "Is it ready?" line says which of these is on: "Nothing is blocked" only when neither would stop on what it found.

### Approve on the pull request

A team that reviews the release text on the release pull request can approve pieces there, with [`review.pull_request`](config.md#review) (both off by default, and either needs `review.share_on_branch: true`):

- `review: all`: an approving pull request review approves every piece, or only the pieces a `/justshipped approve <piece>...` line in the review names. `review: named`: only the pieces the review names; a review that names none approves nothing.
- `comment: true`: a comment with a line `/justshipped approve changelog social-bluesky` approves those pieces.

Piece ids are the ones `justshipped review` lists (`changelog`, `post`, `social-<channel>`, ...). Only the line itself counts: quoted lines (and the lines a quote runs on to before a blank line), code blocks (fenced, or indented four spaces) are skipped, and a line that is not exactly the command and piece ids approves nothing. Only a person the forge says has write access to the repository can approve: the run asks GitHub with its own token, and nothing the person wrote, nor the event's `author_association`, is trusted for it. Anyone else gets a reply that says nothing was approved and why.

An approval is for a bundle revision the person could have seen. The preview comment shows the revision of the text it shows, and the line to copy: `/justshipped approve changelog social-bluesky rev=1a2b3c4`. An approval counts when either:

- its line ends with `rev=<sha>` (7 to 40 lower-case hex digits; not `@<sha>`, which GitHub would read as a mention of a user) and the text on the bundle branch is the text at that commit; or
- it names no revision, and the preview comment showed the text now on the bundle branch before the review or comment was written (by GitHub's own time for the comment). With [`review.pull_request.require_revision: true`](config.md#review) only the first counts.

A commit's date is never used: a commit made before the approval can be pushed after it. A change to `reviews.json` alone, such as an earlier approval, does not change the text. Otherwise nothing is approved, and the reply gives the line to copy for the text as it is now; when the preview comment does not show that text yet, run the preview again. The approval is recorded in `reviews.json` on the bundle branch with the hash of the piece, so an edit or a regeneration afterwards sets the piece back to not reviewed. The run replies on the pull request with what it approved. These events run `preview` (it does not generate for them), from the workflow in [`examples/workflows/approve-on-pull-request.yml`](../examples/workflows/approve-on-pull-request.yml); see [Approve on the pull request](action.md#approve-on-the-pull-request).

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

The same report names a kept file that still uses the old title of an item [a person renamed](outputs.md#renaming-an-item): "still uses the old name of 1 item: “Update stuff”, now “Smoother scrolling everywhere”" (`renamed` in `--json`, with `from` and `to`; `edited-file-old-item-name` in `check`, always a warning). A rename never rewrites a kept file, and `append` does not change a name in one: change it by hand, or have the file written again. This covers text pieces and image sidecars, in every language.

## What counts as a release pull request

| Release tool | Preview runs on | Example workflow |
| --- | --- | --- |
| release-please | its release PR | [`release-please.yml`](../examples/workflows/release-please.yml) |
| Changesets | the "Version Packages" PR | [`changesets.yml`](../examples/workflows/changesets.yml) |
| semantic-release | pull requests to the default branch, with the version from a dry run, or [worked out from the commits](#ranges-and-versions) when none is passed | [`semantic-release.yml`](../examples/workflows/semantic-release.yml) |
| none | any pull request labeled `release:preview`, with `--version` or the version [worked out from the commits](#ranges-and-versions) | |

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
- In a monorepo, set `release.tag_pattern` (`web@*`) and `release.paths` (`[apps/web]`) so only that app's tags and changes count. Each app finds its own previous release by its own pattern, past the other apps' tags, and a commit that touches two apps counts for both. Either list the apps in one config under [`apps:`](config.md#apps), each with its own `tag_pattern` and `paths`, so one `generate` runs every app into its own folder (`--app <id>` picks some); or give each app a config of its own and pass it with `--config`. `preview` and `ship` need the second way for now: their bundle branch (`justshipped/<version>`), pull request comment and kept folder are named by version only, so they refuse a config with `apps:`.
- Squash-merge and merge-commit histories both work. When a pull request and its commits are both collected, the pull request is what is listed.

### A preview's version from its commits

A `release:preview` label or a semantic-release pull request carries no version. When none is passed with `--version`, `preview` works it out from the conventional commits in the range it is about to collect: from the last stable release tag reachable from `HEAD` (a pre-release tag is skipped, as the range skips it) to `HEAD`, merge commits left out, and with [`release.paths`](config.md#release) only the commits that touch them. Each commit's subject is read by a fixed grammar, `type(scope)!: text`, and its body for a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer. The text is only read: never run, and never part of a path or a command. The result must be a plain version such as `1.3.0` before it names the bundle branch or folder.

| Situation | Result |
| --- | --- |
| `--version` given | That version; nothing is worked out. |
| A breaking change (`feat!:`, or the footer), from 1.0.0 up | The next major: `1.4.2` → `2.0.0` |
| A breaking change below 1.0.0 | The next minor: `0.4.2` → `0.5.0` |
| A `feat`, and no breaking change | The next minor |
| A `fix`, and no `feat` or breaking change | The next patch |
| Commits, but no `feat`, `fix` or breaking change | The next patch; with `release.infer_version.without_feat_or_fix: stop`, no preview, and the reason says so |
| No commits since the tag | No preview: there is nothing to list |
| No release tag reachable, including when every tag is not a version (`nightly`, `v1.2`) or does not match `release.tag_pattern` | A first release: `release.infer_version.first`, `1.0.0` by default |
| A shallow checkout | No preview: a missing tag would give a wrong version, so fetch the full history and tags (`fetch-depth: 0`) or pass `--version` |
| `release.version_source` is `build_number` or `date` | No preview: those are not semver versions, so pass `--version` |
| `release.infer_version.enabled: false`, or `--no-infer-version` | No preview, with the same reason as before this existed |

A version worked out this way is the preview's only: it names the bundle branch, the bundle folder and the comment. Nothing is tagged, no version file, `CHANGELOG` or marker is written, and `ship`, `publish` and `generate` never work a version out. Your release tool still decides the version that ships, so pass `--version` when its rules differ from these. Approving on a label-started pull request (`/justshipped approve`, an approving review) still needs `--version`, since those events run on another checkout.

## Untagged releases

For continuous deployment with no tags, each run covers everything since the last shipped release. The end of the last shipped release is kept in a git ref, `justshipped/<app>/last` by default, and versions are dates such as `2026.11.30`. See [`merge-to-main.yml`](../examples/workflows/merge-to-main.yml) and [`release.untagged`](config.md#release).

## Other hosts

`preview` and `ship` are for GitHub, and so are the readiness status and approving on the pull request. On GitLab, Gitea, Forgejo or any other CI, run `justshipped generate` and then `justshipped publish`, with a `gitlab-release` or `gitea-release` target for the Release body: see [GitLab CI/CD](gitlab.md), [any CI](ci.md) and [Targets](targets.md).

## Keeping bundles

After a ship the bundle branch is deleted, and by default the zip attached to the Release is the only copy of the bundle. That is enough to read the notes later, but the [changelog site](site.md), `justshipped roundup`, `justshipped voice learn`, `justshipped engagement` and a second ship of the same version all read bundles from the bundle folder. `outputs.keep.mode` says where each shipped bundle is kept for them:

| `outputs.keep.mode` | What `ship` does after every target succeeded | Needs |
| --- | --- | --- |
| `none` (default) | Nothing. The zip on the Release is the only copy. | |
| `branch` | Commits the bundle to a branch of its own, `justshipped/bundles` (set another with `outputs.keep.branch`), under `<bundle_dir>/<version>/`. One commit per ship; every earlier version stays. | `contents: write`, which `ship` already has |
| `pr` | Opens a draft pull request that adds `<bundle_dir>/<version>/` to your default branch, or updates the one it opened. Nothing reaches the default branch until a person merges it. | `pull-requests: write` on the ship job, and **Settings > Actions > General > Allow GitHub Actions to create and approve pull requests** |

```yaml
outputs:
  keep:
    mode: branch
```

Nothing is ever committed to your default branch directly, in any mode.

**The keep branch** has no history in common with your code, so it never shows up in a merge. It holds the same files as the bundle branch (text files, the pictures behind the words, `release.json` without what names `internal/`) plus `published.json`, and never `internal/`, the notes for requesters, `reviews.json`, `engagement.json` or the rendered images. The tool makes the branch itself and marks it with a `.justshipped-bundles.json` file: a branch of that name it did not make is refused, as are your default branch and the branch checked out. Two ships at once both land: the push is never forced.

**Reading kept bundles.** With `mode: branch`, `site`, `roundup`, `voice learn` and `engagement` find the kept bundles with no flag, once the branch is in the clone. That is one step in a workflow, after the checkout:

```sh
git fetch --no-tags --depth=1 origin "+refs/heads/justshipped/bundles:refs/remotes/origin/justshipped/bundles"
```

Each kept version is then written into the bundle folder, unless a folder for that version is already there: a bundle on disk is never replaced. In your own clone, `git fetch origin` already fetches the branch, and the folders appear under `releases/` as untracked files; add the bundle folder to `.gitignore`, or delete a folder to have it read from the branch again. A release page built from the keep branch has no blog picture, since rendered images are not kept there; a site built `--from-releases` has it, since the zip is the whole bundle.

**Shipping the same version again.** `mode: branch` keeps `published.json`, which holds the ids of the drafts each scheduler made. The next `ship` of that version reads it from the keep branch and updates those drafts instead of creating new ones. `mode: pr` and the zip do not carry `published.json`, so with them a second ship by hand makes new drafts, as with `none`.

**If keeping fails**, the ship fails (exit 6) after the targets ran: the bundle branch is kept with what was sent recorded on it, and the next run finishes the ship and keeps again. A config that can never keep (a bundle folder outside the repository, or with `mode: pr` a target of your own with the id `keep`) is refused before any target runs (exit 2), so nothing is sent.

**`mode: pr` settings.** `outputs.keep.pr.branch` is the branch the pull request comes from (default `justshipped-bundles/{version}`), `base` the branch it targets (default: the repository's default branch). `host`, `repo`, `api_url` and `token_env` default to the forge the run is on. The pull request has the whole bundle, rendered images included. When its branch already exists and this run did not record making it (a second ship from a fresh checkout), the branch is left alone with a warning: the pull request keeps the bundle of the first ship, and the run says no pull request was opened or updated instead of saying the bundle was kept. Delete that branch first to have the second ship open a new one.

### On GitLab, Gitea and other CI

There is no `ship` there, so keep the bundle with a command of its own after `publish`:

```sh
justshipped generate
justshipped publish
justshipped keep          # does what outputs.keep.mode says; --mode branch or --mode pr for one run
```

`justshipped keep --plan` says what it would do and changes nothing. What each forge needs:

| Forge | `branch` | `pr` |
| --- | --- | --- |
| GitHub | The job's token with `contents: write`. | `GITHUB_TOKEN` with `pull-requests: write`. |
| GitLab | A push credential on `origin`: the CI job token cannot push by default, so set the remote to use a project access token with `write_repository`, or allow job-token pushes in the project's CI/CD settings. | `GITLAB_TOKEN`, a project or personal access token with the `api` scope. A CI job token cannot open a merge request. |
| Gitea, Forgejo | The job's token with write access to the repository. | `GITEA_TOKEN`; outside Gitea or Forgejo Actions set `outputs.keep.pr.api_url` too. |

`keep` signs its commit as the Actions bot on GitHub, with git's configured identity elsewhere, and with a fixed `Just Shipped` identity when the runner has none.

## Re-runs

Every step can run again safely. The preview comment, the Release body, the zip asset and a pull request are updated in place, and a scheduler updates the drafts it made instead of creating new ones, using the ids recorded in the bundle's `published.json`. A scheduler that fails part-way records the drafts it had made, so the next run creates only what is missing. After a ship that succeeded, that file survives only with [`outputs.keep.mode: branch`](#keeping-bundles). Details are in [Targets](targets.md#re-runs).
