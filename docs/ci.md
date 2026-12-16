# Any CI

Just Shipped runs anywhere a Linux command or a container runs. There are two ways to get it into a job:

- **The executable**, downloaded from a release and checked against the release's `SHA256SUMS`.
- **The Docker image**, `ghcr.io/cwaits6/justshipped`, which also carries Chromium for screenshots.

GitHub Actions has its own [action](action.md) and GitLab CI/CD its own [component](gitlab.md).

Either way, the job needs the repository's **full history and tags** (no shallow clone), because the release range is resolved from them. The result is the release bundle in `releases/`: save that folder as the job's artifact, leaving out `releases/**/internal/**`.

> [!WARNING]
> `internal/` in a bundle holds notes for your team only, such as the support memo. Never save it to an artifact store that may be public: on a public project, job artifacts can often be downloaded by anyone who can see the pipeline. Exclude it from the artifact, as the examples here and the [GitLab component](gitlab.md) do. The bundle's `release.json` is the full manifest even then: it names every output, internal ones included, and may hold the text of a person's edits to them. On a public project, keep the artifact to project members (on GitLab, `access: developer` under the job's `artifacts`).

To give the team one page to look over instead of raw files, run `justshipped kit --out <dir>` after the run and keep that folder as an artifact too: see [Launch kit page](kit.md#in-ci). It holds the release's drafts, so the same care applies.

While it works, `generate`, `preview`, `ship` and `roundup` write one line per stage to standard error ("Sorting 12 changes..."), so a job log shows where a slow run is. No spinner is drawn in CI, standard output is unchanged, and `--json` runs print none. `--no-progress`, `--quiet` or [`cli.progress: false`](config.md#cli) turns the lines off; `--verbose` and `JUSTSHIPPED_LOG=<file>` say more, with secrets removed ([FAQ](faq.md)).

Secrets are read by environment variable name only. For AI, give the job a provider key such as `ANTHROPIC_API_KEY` from your CI's secret store. Without one the run is rules-only.

Before the first run, `justshipped doctor` checks the set-up: git, the config, the credentials, and the settings of each first-party and `exec` target as `publish` checks them. What depends on the bundle (a roundup, a docs update) and every third-party target are left to `publish --plan`. On GitHub it also reads the files in `.github/workflows` (as data; nothing in them is run) and warns when the release tool runs with the workflow's own `GITHUB_TOKEN`: the preview of the pull request such a run creates waits until someone approves it, and the release it publishes starts no other workflow, with nothing to say so. See [Without a personal token](action.md#without-a-personal-token).

Two more things `doctor` catches before a run does:

- **Approvals that cannot reach CI.** With [`review.require_approval`](config.md#review) on and a workflow in `.github/workflows` that runs `ship`, the `approvals` check fails when `review.share_on_branch` is off: approvals stay on the reviewer's computer, so the ship in CI would find none and send nothing. Turn `review.share_on_branch` on, or publish from the computer where the pieces were approved. With sharing on, it warns when no workflow that ships can be started by hand, since ship has to run again once the waiting pieces are approved ([Run ship again by hand](action.md#run-ship-again-by-hand)). This check is about CI, not about a run on this computer, so it prints `✗` and "Some checks failed." and leaves the exit code as it was.
- **An agent CLI that is not ready.** With `model.provider: claude-code` or `codex`, the `model` check says whether the CLI is installed and signed in, and exits 3 when it is missing or signed out. It asks the CLI's own status command (`claude auth status`, `codex login status`), each call given 10 seconds, with the API key variables a run drops left out. It never runs a prompt, so it costs nothing and does not catch a wrong model name, and it never prints what the CLI answers. When the CLI does not tell (an older Claude Code with no `auth status`, an answer it cannot read, a call that hangs), the line is a warning that says it could not check, never "ok".

When a model is set up and a call that decides or writes public text fails (sorting, grouping, writing or rewriting; a revoked key, a rate limit, a provider outage, a model CLI that hangs), the job **fails with exit 5** and prints the cause with any secret removed. Nothing is written or shared, and a bundle from an earlier run is left as it was, so commit subjects never reach a public Release body under a green check. A failed call in art direction, the claim check or docs updates alone changes no public text, so it stays a warning. To let such a run go on and write by rules what the model could not, pass `--allow-rules-fallback` to `generate`, `preview` or `ship`, or set `model.allow_rules_fallback: true`; text an earlier run wrote with the model is kept, and `justshipped check` then reports `written-without-model`. See [When the model fails](config.md#when-the-model-fails).

## Install the executable with curl

```sh
set -eu
version=1.2.3
asset=justshipped-linux-x64   # or justshipped-linux-arm64
base="https://github.com/cwaits6/justshipped/releases/download/$version"

curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$asset" "$base/$asset"
curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o SHA256SUMS "$base/SHA256SUMS"

# Stops here, before anything is made executable, when the download does not match.
grep " $asset\$" SHA256SUMS | sha256sum -c -

chmod +x "$asset"
./"$asset" generate
```

Pin `version` to a release rather than following the latest one, so a job's result does not change on its own. On macOS, use `shasum -a 256 -c -` in place of `sha256sum -c -`.

`SHA256SUMS` comes from the same release as the executable, so it catches a damaged download, not a replaced one. For a checksum fixed in source control, compare against `action/checksums/<version>.sha256` in the repository instead, which the release workflow commits after each stable release, or keep the digest in your own CI config.

## Run the Docker image

```sh
docker run --rm \
  --user "$(id -u):$(id -g)" \
  -v "$PWD:/work" \
  -e ANTHROPIC_API_KEY \
  ghcr.io/cwaits6/justshipped:1.2.3 generate
```

- The image's entrypoint is `justshipped` and its working directory is `/work`, so mount the repository there and pass the arguments.
- The image runs as a non-root user. `--user "$(id -u):$(id -g)"` makes it write `releases/` as the user who owns the checkout.
- `-e ANTHROPIC_API_KEY` passes the variable through by name; its value never appears in the command.
- Pin the image to a version tag, or to a digest.

## Try it before CI runs it

`preview` and `ship` can be rehearsed on your own computer, with nothing pushed, posted or sent:

```sh
justshipped preview --local --no-ai --version 1.2.0 --event pr.json --event-name pull_request
justshipped ship --plan --no-ai --event release.json --event-name release
```

`preview --local` writes the comment to a file and prints its path; `ship --plan` says what the Release target and every other target would do. [Rehearse it before the first release](release-flow.md#rehearse-it-before-the-first-release) has the two event files to copy, the variables each command reads (`GITHUB_EVENT_PATH`, `GITHUB_EVENT_NAME`, `GITHUB_REPOSITORY`, `GITHUB_TOKEN`) and what a rehearsal cannot show.

## Gate ship on the check

`justshipped check --strict` exits **7** when the launch has an error finding: a target with no credentials or settings `doctor` would fail, or store text or a social post over its limit, or `review.require_approval` with a workflow that runs `ship` while `review.share_on_branch` is off (`approvals-not-shared`: CI would send nothing). It exits 0 when there is none (warnings do not fail it), and 2 when the config is not valid. Without `--strict` it only reports and exits 0. It checks a bundle already in the job (`releases/<version>/`) and exits 1 when there is none, so run it after the step that makes or restores the bundle and before the step that sends it, with the same secrets:

```sh
justshipped generate && justshipped check --strict && justshipped publish
```

`publish --check errors` does the same in one step: it runs the check (as `--strict` does) on the bundle it is given and sends nothing when the check finds an error. `--check warnings` stops on any finding, and `--check off` turns the check off for one run. With `--to`, the check reads only the destinations it names. A roundup folder is not a release bundle, so the check does not read it: the run warns and sends it. [`publish.check`](config.md#publish) sets it for every run.

`ship` fetches its bundle from the bundle branch itself. To gate it, give it the same flag or setting: `ship --check errors` runs the check on the bundle it fetched (after its images are drawn again), and a ship it stops sends nothing, pushes nothing, keeps nothing and deletes nothing. The output names each finding that stopped it, `--json` prints `{ "ran": true, "blocked": true, "check": "errors", "findings": [...] }`, and the exit code is 7, as `check --strict` uses. A ship that holds pieces back under `--strict` also exits 7; the output tells the two apart. `ship --plan --check errors` stops the same way, so a rehearsal tells the truth.

```sh
justshipped ship --check errors
```

To read the bundle branch without shipping, `check --from-branch <version>` fetches `justshipped/<version>` from `origin` into a temporary folder and checks it there; the local bundle folder is left as it is:

```sh
justshipped check --from-branch 1.2.0 --strict
```

To stop the release pull request from merging instead, turn on [`review.status`](config.md#review): `preview` then posts the check's result as a commit status, which a branch rule can require. See [Block the merge until it is ready](action.md#block-the-merge-until-it-is-ready).

The findings and their ids are listed under [Is it ready?](release-flow.md#is-it-ready).

## Woodpecker

`.woodpecker/release-notes.yaml` in the Pebble repository:

```yaml
when:
  - event: tag

clone:
  git:
    image: woodpeckerci/plugin-git
    settings:
      partial: false
      depth: 0
      tags: true

steps:
  - name: justshipped
    image: ghcr.io/cwaits6/justshipped:1.2.3
    # Woodpecker runs the commands in a shell of its own, in place of the image's entrypoint.
    commands:
      - justshipped generate
    environment:
      ANTHROPIC_API_KEY:
        from_secret: anthropic_api_key
```

The bundle is written to `releases/` in the workspace, where a later step can upload it to your artifact store.

## Jenkins

A `Jenkinsfile` in the Pebble repository, using the Docker Pipeline plugin:

```groovy
pipeline {
  agent any
  options { skipDefaultCheckout() }
  stages {
    stage('Checkout') {
      steps {
        // The full history and tags.
        checkout scmGit(
          branches: scm.branches,
          userRemoteConfigs: scm.userRemoteConfigs,
          extensions: [cloneOption(shallow: false, noTags: false)]
        )
      }
    }
    stage('Release notes') {
      agent {
        docker {
          image 'ghcr.io/cwaits6/justshipped:1.2.3'
          // Jenkins runs the steps in a shell of its own.
          args '--entrypoint='
          reuseNode true
        }
      }
      environment {
        ANTHROPIC_API_KEY = credentials('anthropic-api-key')
      }
      steps {
        sh 'justshipped generate'
      }
    }
  }
  post {
    success {
      archiveArtifacts artifacts: 'releases/**', excludes: 'releases/**/internal/**'
    }
  }
}
```

Jenkins starts the container as the agent's own user, so the bundle is written with the workspace's ownership.

Without Docker on the agent, run the [curl install](#install-the-executable-with-curl) in an `sh` step instead.
