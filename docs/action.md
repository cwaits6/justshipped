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

The snippets here are pinned to the latest release's commit, with its version as a comment; each release updates them. Pin to a commit SHA like this rather than a tag, which can be moved. By default the action installs the executable of the release it is pinned to and accepts only the checksum recorded for it in the pinned commit, so the SHA pins both the action and the executable.

## Preview and ship

The release flow is two commands. Both read the event GitHub gives the run (`GITHUB_EVENT_PATH`, `GITHUB_EVENT_NAME`), and both print why and exit 0 when the event is not theirs, so one workflow can call them on every event it listens to.

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
  release:
    types: [published]

permissions: {}

concurrency:
  group: release-notes-${{ github.event.pull_request.number || github.event.release.tag_name }}
  cancel-in-progress: false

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
    if: github.event_name == 'release'
    runs-on: ubuntu-latest
    permissions:
      contents: write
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
| `preview` | A release pull request: release-please, Changesets, a pull request labeled `release:preview`, or with semantic-release any pull request to the default branch | Generates the bundle, pushes its text files to `justshipped/<version>`, and creates or updates one comment on the pull request. |
| `ship` | A published release, a pushed release tag when no release tool is configured, or a manual run | Takes the bundle from `justshipped/<version>` as it is (or generates it when there is no such branch), writes the Release body, attaches the bundle zip, and deletes the branch. A re-run for a published release whose notes are already in place and whose branch is gone does nothing, so the notes that shipped are never replaced by a fresh draft. |

Things to know:

- **Edits are kept.** Change any text file on the `justshipped/<version>` branch. The next `preview` keeps your version and lists the file in the comment with a checkbox; tick it to have the file written again on the next run. `ship` uses the branch exactly as it is, so an edit made after the last preview still ships.
- **The version.** release-please and Changesets pull requests carry it. For a `release:preview` label or semantic-release, pass `--version` (the semantic-release example computes it with a dry run).
- **The release must exist.** `ship` updates a published release and never creates one. Its part of the body sits between `<!-- justshipped:start -->` and `<!-- justshipped:end -->`, after the release tool's own notes, and is replaced in place on a re-run.
- **The comment's author.** Only a comment by the token's own login is read and updated, so nobody else's comment can be taken over. The default is `github-actions[bot]`; pass `--bot <login>` when `github-token` belongs to another account or app.
- **Other workflows.** A pull request or release created with a workflow's own `GITHUB_TOKEN` does not start other workflows. Run your release tool with a personal access token or a GitHub App token so its pull request and release start this one.

Complete workflows for each release tool are in [`examples/workflows/`](../examples/workflows/).

`justshipped publish [bundle] --to <id,...> [--plan]` runs the targets listed under `targets:` in the config on a bundle that is already on disk, and records each target's links in `published.json` in the bundle. `--plan` only says what would be done.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `args` | `generate` | Arguments passed to `justshipped`. Split on whitespace; no shell expansion or globbing is applied. |
| `version` | the pinned release | Release to run: `1.2.3` (a leading `v` is dropped) or `latest`. Unset, it is the release the action is pinned to. A release is accepted only if the pinned commit records its checksums: a stable release up to the pinned one, back to the first release that recorded them. A newer release, a pre-release, or `latest` resolving past the pin fails before a download; pin the action to a newer commit instead. |
| `working-directory` | `.` | Directory to run in. |
| `github-token` | `${{ github.token }}` | Token given to the run as `GITHUB_TOKEN`. |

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
| `pull-requests: write` | The preview comment on the release PR. |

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
