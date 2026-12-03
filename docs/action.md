# GitHub Action

The action downloads the Just Shipped executable for the runner, checks it against the release's `SHA256SUMS`, and runs it. Nothing else is installed: no Node, no Bun, no npm.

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
      - uses: cwaits6/justshipped@v1
        with:
          args: generate
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }} # optional: without a provider key the run is rules-only
```

Pin the action to a tag or, better, a commit SHA. Set `version` to pin the executable as well.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `args` | `generate` | Arguments passed to `justshipped`. Split on whitespace; no shell expansion or globbing is applied. |
| `version` | `latest` | Release to run: `latest`, `v1.2.3`, or `1.2.3`. Anything else fails before a download. |
| `working-directory` | `.` | Directory to run in. |
| `github-token` | `${{ github.token }}` | Token given to the run as `GITHUB_TOKEN`. |

Other settings, such as an AI provider key, are passed as environment variables on the step. Just Shipped reads secrets by environment variable name only.

```yaml
      - uses: cwaits6/justshipped@v1
        with:
          version: v1.2.3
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

Every release carries the executables and a `SHA256SUMS` file. The action runs [`action/install.sh`](../action/install.sh), which:

1. resolves the version (`latest` follows the release redirect, so no API token is needed);
2. downloads the executable for the runner and `SHA256SUMS` from that release;
3. computes the SHA-256 of the download and compares it with the line for that file.

If the checksums differ, the file has no line in `SHA256SUMS`, or no checksum tool is available, the step fails and nothing is installed or cached. Only a verified executable is saved with `actions/cache`, keyed on version and platform, so later runs skip the download.

## Gitea and Forgejo Actions

The same action runs unchanged in Gitea Actions and Forgejo Actions. It is a composite action made of `bash` and `curl` steps plus `actions/cache`, all of which those runners support. Reference it by full URL if your instance does not resolve actions from GitHub by default:

```yaml
      - uses: https://github.com/cwaits6/justshipped@v1
```

The executables are still downloaded from the Just Shipped release on GitHub, so the runner needs outbound access to `github.com`. `github-token` defaults to the instance's own job token.
