# GitHub Action

The action downloads the Just Shipped executable for the runner, checks it against the checksum committed with the action for that release, and runs it. Nothing else is installed: no Node, no Bun, no npm.

## Usage

A workflow in the Pebble repository (`example/pebble`):

```yaml
name: Release notes

on:
  release:
    types: [published]

permissions:
  contents: write
  pull-requests: write

jobs:
  justshipped:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # the full history and tags, so the release range can be resolved
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: generate
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }} # optional: without a provider key the run is rules-only
```

The snippets here are pinned to the latest release's commit, with its version as a comment; each release updates them. Pin to a commit SHA like this rather than a tag, which can be moved. By default the action installs the executable of the release it is pinned to and accepts only the checksum recorded for it in the pinned commit, so the SHA pins both the action and the executable. The pins are updated a few minutes after each release, so a copy of this page from that gap pins the release before; for the newest pin, read [this page on `main`](https://github.com/cwaits6/justshipped/blob/main/docs/action.md).

## Preview and ship

The release flow is two commands. Both read the event GitHub gives the run (`GITHUB_EVENT_PATH`, `GITHUB_EVENT_NAME`), and both print why and exit 0 when the event is not theirs, so one workflow can call them on every event it listens to.

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
  release:
    types: [published]
  workflow_dispatch: # ship again by hand, for the version you give
    inputs:
      version:
        description: The released version to ship again, such as 1.2.0
        required: true
        type: string

permissions: {}

concurrency:
  group: release-notes-${{ github.event.pull_request.number || github.event.release.tag_name || inputs.version }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  preview:
    if: github.event_name == 'pull_request' && startsWith(github.head_ref, 'release-please--branches--')
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: preview
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}

  ship:
    if: github.event_name == 'release' || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: ship
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

| Command | Runs on | What it does |
| --- | --- | --- |
| `preview` | A release pull request: release-please, Changesets, a pull request labeled `release:preview`, or with semantic-release any pull request to the default branch. Also an approving review or a `/justshipped approve` comment, when [approving on the pull request](#approve-on-the-pull-request) is on | Generates the bundle, pushes its text files to `justshipped/<version>`, and creates or updates one comment on the pull request. Sends nothing to a target. With [`review.status`](config.md#review), also posts the readiness commit status. |
| `ship` | A published release, a pushed release tag when no release tool is configured, or a manual run | Takes the bundle from `justshipped/<version>` as it is (or generates it when there is no such branch), writes the Release body, attaches the bundle zip, runs every other target in the config, keeps the bundle where `outputs.keep.mode` says, and deletes the branch: it finishes the job. With `--check errors` (or `publish.check`) it stops before any of that when the readiness check finds an error. A re-run for a published release whose notes are already in place and whose branch is gone does nothing, so the notes that shipped are never replaced by a fresh draft. |

Neither runs on a computer without a saved event: `preview --local` and `ship --plan` rehearse them and send nothing. To send a bundle from your own computer, use `justshipped publish`. See [Which command when](release-flow.md#which-command-when).

Things to know:

- **One preview per update.** A release tool updates its pull request with a push and an edit of the description, which are two events. The `concurrency` group lets the newer event cancel the preview before it, so each update costs one run. A release run is never cancelled. Cancelling a preview partway is safe: the next run pushes the bundle branch and rewrites the one comment.
- **Edits are kept.** Change any text file on the `justshipped/<version>` branch. The next `preview` keeps your version and lists the file in the comment with a checkbox; tick it to have the file written again on the next run. `ship` uses the branch exactly as it is, so an edit made after the last preview still ships.
- **The version.** release-please and Changesets pull requests carry it. For a `release:preview` label or semantic-release with no `--version`, `preview` works it out from the conventional commits since the last stable release tag: a breaking change raises the major (the minor below 1.0.0), a `feat` the minor, a `fix` the patch. The comment and the command's output say it was worked out and from what. It needs the full history and tags (`fetch-depth: 0`); in a shallow checkout it stops and asks for `--version`. `--version` still wins, so the semantic-release example's dry run, which follows your own semantic-release rules, is kept. Only `preview` works a version out: it names the bundle branch, folder and comment, and nothing is tagged or bumped. [`release.infer_version`](config.md#release) sets the first version and what a range with no `feat` or `fix` does, or turns it off; `--no-infer-version` turns it off for one run. See [Ranges and versions](release-flow.md#ranges-and-versions).
- **The release must exist.** `ship` updates a published release and creates none, unless the Release target sets [`create_draft_release: true`](targets.md#forge-releases), which makes a draft release (never a published one, never a tag). When the tag has no release, `ship` says so and names the command that creates one. Its part of the body sits between `<!-- justshipped:start -->` and `<!-- justshipped:end -->`, after the release tool's own notes, and is replaced in place on a re-run.
- **The comment's author.** Only a comment by the token's own login is read and updated, so nobody else's comment can be taken over. The default is `github-actions[bot]`; pass `--bot <login>` when `github-token` belongs to another account or app.
- **Other workflows.** A pull request opened or updated with a workflow's own `GITHUB_TOKEN` does not run other workflows by itself: the preview waits, with a banner on the pull request, until someone with write access approves the run, and an edit to the title or body starts nothing. A release published with that token starts no workflow at all, and nothing reports it. Run your release tool with a personal access token or a GitHub App token so its pull request and release start this one, or start the preview with `workflow_run` ([Without a personal token](#without-a-personal-token)). `justshipped doctor` reads the workflow files and warns when the release tool runs with the default token.

Complete workflows for each release tool are in [`examples/workflows/`](../examples/workflows/).

### Block the merge until it is ready

With [`review.status`](config.md#review) on, `preview` posts the readiness check's result as a commit status on the pull request's head commit, so a branch rule can require it:

```yaml
review:
  status:
    enabled: true
    fail_on: errors # or warnings
    context: justshipped/ready
```

Give the preview job `statuses: write` beside its other permissions, then add `justshipped/ready` as a required status check in the branch rule (or ruleset) of the default branch. The status is `failure` when the check finds an error (any finding, with `fail_on: warnings`), else `success`; its description holds counts only, and it links to the preview comment. A status that cannot be posted is a warning: the preview still exits 0. To stop the ship instead, run `ship --check errors` (see [Gate ship on the check](ci.md#gate-ship-on-the-check)).

### Approve on the pull request

A team that reviews the release text on the release pull request can approve it there. Turn on one or both paths in the config (both are off by default, and either needs `share_on_branch`, so the approval reaches the ship in CI):

```yaml
review:
  share_on_branch: true
  require_approval: true # optional: ship sends approved pieces only
  pull_request:
    review: all # an approving review approves every piece; or named, or off
    comment: true # "/justshipped approve changelog social-bluesky rev=1a2b3c4"
    # require_revision: true # only a line that names the revision (rev=<sha>) approves
```

Then add [`examples/workflows/approve-on-pull-request.yml`](../examples/workflows/approve-on-pull-request.yml) beside the workflow that previews. It runs `preview` on `pull_request_review` (`submitted`) and `issue_comment` (`created`) events, checks out the default branch only (never the pull request's code), needs no model key, and runs in a concurrency group of its own for each review or comment, never the preview's, so a push to the pull request or a second comment does not cancel or replace an approval. A run beside a preview is safe: the approval is pushed only onto the branch tip it read, and one that is not for the text on the branch is refused. Its job needs `contents: write` (to record the approval on the bundle branch, and to read the author's permission) and `pull-requests: write` (for the reply); add `statuses: write` with `review.status`.

For each such event, the run:

1. does nothing unless the event is one the config turns on (an approving review, or a new comment on a pull request with a `/justshipped approve` line) and its author is a person, not a bot;
2. checks that the pull request is a release pull request;
3. asks GitHub for the author's permission on the repository, with the job's token. Only `write`, `maintain` and `admin` may approve. The comment's text, the author's name and the event's `author_association` are never used for it. Anyone else gets a reply that nothing was approved because only people with write access can approve here, and nothing more. When the permission cannot be read, nothing is approved and the run fails;
4. takes the bundle from the bundle branch and matches the named pieces against its own piece ids: an unknown id or a malformed line approves nothing, and the reply lists the ids there are;
5. checks that the approval is for the text on the bundle branch: its line names that bundle revision (`rev=<sha>`), or names none and the run's own preview comment (its author as GitHub reports it) showed that revision before the review or comment was written, by GitHub's time for the comment. A commit's date is never used. Otherwise nothing is approved, and the reply gives the line to copy for the text as it is now (see [Approve on the pull request](release-flow.md#approve-on-the-pull-request));
6. records each approval in `reviews.json`, with the piece's hash, the login as `by`, and pushes it to the bundle branch; then replies with what it approved.

An approval made this way holds for the text as it was approved, exactly like one made in the studio or with `justshipped review approve`: an edit afterwards sets the piece back to not reviewed. It only records approvals; it never sends anything.

### Run ship again by hand

Every workflow `justshipped init` writes, and each example it is copied from, also has a `workflow_dispatch` trigger with one input, `version`. Start it from the Actions tab (**Run workflow**) or with `gh workflow run justshipped.yml -f version=1.2.0`. `ship` reads the version from the event's inputs, never from the command line, and runs as it does for a release: it takes the bundle from `justshipped/<version>` when the branch is there, and what an earlier ship already sent is updated, not made again.

It is what a team that sets [`review.require_approval`](config.md#review) needs: a ship that left pieces waiting keeps the bundle branch, and after they are approved in the studio and pushed (**Push to release**, with `review.share_on_branch` on so the approvals travel with the branch), a run by hand sends them. It also writes the notes again for a release that was already shipped.

A run by hand queues in the concurrency group of its version, and once started it is never cancelled; of the runs waiting in a group, GitHub keeps the newest. The tag-push workflow has a group too, named by the tag (`v1.2.0` for a run by hand with the version `1.2.0`), so a run by hand also waits for the push's own run. In the tag-push workflow the step that creates the release is skipped for it: the release is already there.

A workflow written by an earlier `init` does not have the trigger. Add the `workflow_dispatch` block, the `|| inputs.version` in the group and the `|| github.event_name == 'workflow_dispatch'` in the ship job's `if` as shown above, or copy the file for your release tool from [`examples/workflows/`](../examples/workflows/) again. `justshipped doctor` says when approval is required and no workflow that ships can be started by hand.

## Launch kit page

With `launch-kit: true`, the action builds the newest release bundle into a read-only [launch kit page](kit.md) after the run (`justshipped kit`) and uploads the folder as a workflow artifact, and the preview comment gets one line linking the run's artifacts. Anyone on the team can download it from the run's page and open `index.html`: every piece as it will go out, its images, the readiness findings and the launch checklist, with a copy button on each piece. Nothing is approved, edited or sent from it.

```yaml
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: preview
          launch-kit: true
          launch-kit-retention-days: 14
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

- **Off by default.** The page holds the release's drafts, which are not public before it ships. On a public repository any signed-in GitHub user can download a run's artifacts, so turn it on only where the team alone should see them, such as a private repository.
- **Never on the changelog site.** The page is written to the runner's temporary folder, outside the repository, and uploaded with the official [`actions/upload-artifact`](https://github.com/actions/upload-artifact) pinned to a commit. Nothing under `internal/` is on it unless [`outputs.kit.internal`](config.md#outputs) is on.
- **The comment's line** is built from GitHub's own run values (`GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`), never from the pull request's text, and is left out when any of them is not the shape GitHub gives. It links the run's artifacts list, since the comment is posted before the upload.
- `launch-kit-args` passes arguments to `justshipped kit`, such as `--config apps/pebble/justshipped.yml` or a version. The action sets `--out` itself.

Other CI systems run `justshipped kit --out <dir>` and keep the folder however they keep artifacts: see [In CI](kit.md#in-ci).

## Monorepo

With an [`apps:`](config.md#apps) list in the config, one step handles every app: no job or step per app.

```yaml
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: generate # every app; or generate --app pebble-web
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

- Each app's bundle goes to its own folder (`releases/pebble-web/1.1.0/`, `releases/pebble-mobile/2.1.0/`), so one app's files never overwrite another's.
- The step adds a table to the job's summary page: one row per app with its version, bundle folder and result. A config with no `apps:` adds nothing, as before. The action has no outputs, with or without apps.
- One app failing does not stop the others. The step fails when any app failed, with the first failed app's exit code, and the log and the summary say which. An app whose tags do not reach `HEAD` fails with "Cannot tell the version": on a release of one app, pass `--app <id>` in `args` (with `--to <tag>` if `HEAD` is past it).
- `model.max_estimated_cost` holds each app's run on its own.
- `args: check` checks each app's newest bundle the same way.
- `preview` and `ship` (and `launch-kit`, which runs `kit`) still take one app per config: they refuse a config with `apps:`. Run them as one step per app with `args: preview --config apps/web/justshipped.config.yaml`, and `launch-kit-args: --config apps/web/justshipped.config.yaml`.

## Without a personal token

When the release tool runs with the workflow's own `GITHUB_TOKEN`, the `pull_request` runs for its pull request wait for someone to approve them, each time it is updated. A `workflow_run` workflow is started by the release workflow finishing, not by the pull request, so it needs no other token. This one previews a release-please pull request; `workflows` names the workflow that runs the release tool:

```yaml
name: Release notes preview

on:
  workflow_run:
    workflows: [Release] # the name of the workflow that runs release-please
    types: [completed]

permissions: {}

# A newer preview replaces the one before it. A run the job below refuses is in another group,
# so it cannot cancel a preview.
concurrency:
  group: release-notes-preview-${{ github.event.workflow_run.event }}-${{ github.event.workflow_run.conclusion }}
  cancel-in-progress: true

jobs:
  preview:
    # Only after the release workflow ran for a push, never for a pull request.
    if: github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push'
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      # No ref: a workflow_run job checks out the default branch, never the pull request's code.
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - name: Find the release pull request
        id: release-pr
        env:
          GH_TOKEN: ${{ github.token }}
          REPO: ${{ github.repository }}
          BRANCH_PREFIX: release-please--branches--
        run: |
          # The open pull request from the release tool's branch in this repository, written
          # as the payload a pull_request event would carry. Its text stays data in a file.
          gh api "repos/$REPO/pulls?state=open&per_page=100" > "$RUNNER_TEMP/pulls.json"
          jq --arg repo "$REPO" --arg prefix "$BRANCH_PREFIX" '
            [.[] | select(.head.repo.full_name == $repo and (.head.ref | startswith($prefix)))][0]
            | if . == null then empty
              else {action: "synchronize", number: .number, pull_request: ., repository: .base.repo} end
          ' "$RUNNER_TEMP/pulls.json" > "$RUNNER_TEMP/release-pr.json"
          if [ -s "$RUNNER_TEMP/release-pr.json" ]; then echo "found=true" >> "$GITHUB_OUTPUT"; fi
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        if: steps.release-pr.outputs.found == 'true'
        with:
          args: preview --event ${{ runner.temp }}/release-pr.json --event-name pull_request
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

For Changesets, set `BRANCH_PREFIX` to `changeset-release/`. With more than one open release pull request, the first one listed is previewed.

A `workflow_run` job has a write token and the repository's secrets whatever started the first workflow, so what it runs matters:

- **It never checks out or runs pull request code.** The checkout has no `ref`, so it is the default branch. Do not add `ref: ${{ github.event.workflow_run.head_sha }}` or a pull request's branch, and do not download and run artifacts of the first workflow. The pull request's own files are only read with `git show`, as data.
- **It follows the release workflow on a push only.** The `if` refuses a run of the release workflow that a pull request started, which a fork could have opened.
- **Only this repository's branch counts.** The pull request is found by the release tool's branch prefix and by its head being in this repository. A fork can name a branch anything; its pull request is not picked.
- **The pull request's text is data.** Its title and body go from the API into a JSON file through `jq`. Nothing from them is put in a command, and no `${{ }}` expression is used inside `run`.
- **The action is pinned** to a commit, like every other step that runs with the write token.

Two limits. The `release` event is stricter: a release published with the default token does not start `ship`, with nothing to approve, so `ship` still needs the release tool to have a token of its own, or a run by hand ([`examples/workflows/workflow-dispatch.yml`](../examples/workflows/workflow-dispatch.yml)). And an edit made to the pull request by hand (its title, a label) starts nothing here; the preview runs again the next time the release workflow does.

`justshipped publish [bundle] --to <id,...> [--plan]` runs the targets listed under `targets:` in the config on a bundle that is already on disk, and records each target's links in `published.json` in the bundle. `--plan` only says what would be done.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `args` | `generate` | Arguments passed to `justshipped`. Split on whitespace; no shell expansion or globbing is applied. |
| `version` | the pinned release | Release to run: `1.2.3` (a leading `v` is dropped) or `latest`. Unset, it is the release the action is pinned to. A release is accepted only if the pinned commit records its checksums: a stable release up to the pinned one, back to the first release that recorded them. A newer release, a pre-release, or `latest` resolving past the pin fails before a download; pin the action to a newer commit instead. |
| `working-directory` | `.` | Directory to run in. |
| `github-token` | `${{ github.token }}` | Token given to the run as `GITHUB_TOKEN`. |
| `launch-kit` | `false` | `true` builds the newest bundle into a read-only [launch kit page](#launch-kit-page) after the run and uploads it as a workflow artifact; the preview comment links the run's artifacts. |
| `launch-kit-args` | | Arguments passed to `justshipped kit`, such as `--config <path>` or a version. Split on whitespace, like `args`. |
| `launch-kit-name` | `justshipped-launch-kit` | Name of the launch kit artifact. |
| `launch-kit-retention-days` | `0` | Days the artifact is kept; `0` keeps the repository's default. |

Other settings, such as an AI provider key, are passed as environment variables on the step. Just Shipped reads secrets by environment variable name only.

```yaml
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          version: 1.2.3
          working-directory: apps/pebble
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

## Permissions

| Permission | Needed for |
| --- | --- |
| `contents: write` | Pushing the bundle branch and writing the Release body. |
| `pull-requests: write` | The preview comment on the release PR, and on the ship job the [launch checklist](targets.md#the-launch-checklist) comment on the merged release PR. Without it on the ship job the checklist is still printed and stored, and the run warns that the comment was not posted; set `publish.checklist.comment: false` to leave the comment out. |
| `statuses: write` | Only with [`review.status`](config.md#review): the readiness commit status `preview` posts on the release PR's head commit. Without it the run warns and the preview still succeeds. |

AI needs a provider key secret, such as `ANTHROPIC_API_KEY`, passed as an environment variable on the step. Without one the run is rules-only.

## Runners

| Runner | Executable |
| --- | --- |
| Linux x64, arm64 | `justshipped-linux-x64`, `justshipped-linux-arm64` |
| macOS x64, arm64 | `justshipped-darwin-x64`, `justshipped-darwin-arm64` |
| Windows x64 | `justshipped-windows-x64.exe` |

Any other platform fails with a message naming the supported set. The runner needs `bash`, `curl`, and `sha256sum` or `shasum`, which GitHub-hosted runners have (Git Bash on Windows).

## Checksum verification

After each stable release, the release workflow records the SHA-256 of every executable in `action/checksums/<version>.sha256` and pins the snippets in these docs to that commit. The action runs [`action/install.sh`](../action/install.sh), which:

1. resolves the version (unset means the release the action is pinned to; `latest` follows the release redirect, so no API token is needed) and reads the expected checksum for the runner's executable from the file committed with the action. Without one, the step fails before any download;
2. downloads the executable from that release;
3. computes its SHA-256 and compares it with the committed checksum. The release's own `SHA256SUMS` is not used.

If the checksums differ, the version or platform has no committed checksum, or no checksum tool is available, the step fails and nothing is installed or cached. The executable is saved with `actions/cache`, keyed on version, platform and the expected checksum, so later runs skip the download. A restored executable is checked against the committed checksum again before every run; if it differs, it is deleted and the step fails (delete the cache entry to download it again).

## Gitea and Forgejo Actions

The same action runs unchanged in Gitea Actions and Forgejo Actions. It is a composite action made of `bash` and `curl` steps plus `actions/cache`, all of which those runners support. Reference it by full URL if your instance does not resolve actions from GitHub by default:

```yaml
      - uses: https://github.com/cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
```

The executables are still downloaded from the Just Shipped release on GitHub, so the runner needs outbound access to `github.com`. `github-token` defaults to the instance's own job token.
