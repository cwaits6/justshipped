<p align="center"><img src="brand/logo-animated.gif" alt="justshipped" width="460"></p>

<p align="center">
  <a href="https://www.npmjs.com/package/justshipped"><img alt="npm version" src="https://img.shields.io/npm/v/justshipped"></a>
  <a href="https://github.com/cwaits6/justshipped/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/cwaits6/justshipped/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/cwaits6/justshipped"><img alt="OpenSSF Scorecard" src="https://api.securityscorecards.dev/projects/github.com/cwaits6/justshipped/badge"></a>
  <img alt="Node version" src="https://img.shields.io/node/v/justshipped">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/cwaits6/justshipped"></a>
</p>

<p align="center"><strong>Release notes nobody has to write.</strong><br>
Dev notes in. Changelog and social posts out.</p>

---

Just Shipped reads the commits, pull requests and tickets in a release and writes what your users read: a plain-language changelog, social posts with images, store "What's New" text, a newsletter, launch copy and a feed. Everything lands in a **release bundle**, a folder of plain files you review before anything goes public. It runs as a CLI, in any CI, and as a local web studio. It is open source (Apache 2.0) and works with your own AI key or with none. It never posts to a social network live: schedulers only get drafts or posts that wait for approval, and a Release target fills in the notes of a release you already made.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/studio-dark.webp">
    <img src="docs/images/studio.webp" alt="The Just Shipped studio showing the launch kit for Pebble 2.0.0: a LinkedIn post, a Mastodon post and a newsletter, each with a Streak levels image" width="900">
  </picture>
</p>
<p align="center"><sub>The studio on the example app, Pebble, a made-up habit tracker. Start it with <code>justshipped studio</code>.</sub></p>

## Quick start

You need Node 22 or newer and a git repository. A release tag is not required: with tags (`v1.2.0` or `1.2.0`) the version comes from the tag, and with none it is the date of the last commit, such as `2026.12.11`. No Node? Single-file executables for macOS, Linux and Windows are on the [releases page](https://github.com/cwaits6/justshipped/releases), and a Docker image is on `ghcr.io/cwaits6/justshipped`.

**1. See your latest release, with no AI and no key.** The first command writes nothing; the second writes the bundle.

<!-- test -->
```sh
npx justshipped generate --dry-run --no-ai
npx justshipped generate --no-ai
```

The run lists every change, who it is for, and what decided that, then writes `releases/<version>/`. If you have commits after your last release tag, the command stops with "Cannot tell the version", names that tag, and prints the two commands to choose from:

```sh
npx justshipped generate --dry-run --no-ai --to v1.2.0        # the last release
npx justshipped generate --dry-run --no-ai --version 1.3.0    # the unreleased work, under the version you give it
```

With a model set up, `--dry-run` calls it only to sort and group the changes, then prints an estimate of what the rest of the run would send and cost, so the first look does not cost a full run ([FAQ](docs/faq.md)). `--dry-run=full`, or `model.dry_run: full` in the config, makes every call a real run would instead.

**2. Add a model to have the text written for you.** Set a provider key and drop `--no-ai`:

```sh
ANTHROPIC_API_KEY=... npx justshipped generate
```

`OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` and `OPENROUTER_API_KEY` work the same way. No key? Set `model.provider: claude-code` in `justshipped.config.yaml` to use the Claude Code CLI with your own Claude subscription, `codex` for the Codex CLI with your ChatGPT plan, or `ollama` for a local model. With no key and no provider set, the run uses rules only and says so once.

To choose what is written and where it goes, run `npx justshipped init`. It asks which platforms you write for, which scheduler holds your drafts, what writes the text (a provider key it finds set, an installed Claude Code or Codex CLI, or rules only) and whether bundles are kept in the repository, then writes `justshipped.config.yaml`. `npx justshipped init --yes` takes the defaults, and each question has a flag. See [Getting started](docs/getting-started.md#what-init-asks).

**3. Open the studio** to see each piece the way its platform shows it, edit the text and the images, and approve:

```sh
npx justshipped studio --open
```

**4. Run it in GitHub Actions.** AI in CI needs a provider key stored as a repository secret. Without one, and with no `model.provider` in your config, the run is rules-only; a config that names a provider whose key is missing fails with exit 5 (add `--no-ai` to `args` for a rules-only run).

```yaml
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: cwaits6/justshipped@32dcc51d77bb4aef61348bfb952e212056fdb66c # 0.3.0
        with:
          args: preview # on a release pull request; use "ship" when the release is published
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

The pin is updated a few minutes after each release. A copy of this file from that gap pins the release before; for the newest pin, read [this README on `main`](https://github.com/cwaits6/justshipped/blob/main/README.md#quick-start).

`preview` comments the notes on your release pull request and keeps them on a branch you can edit; `ship` writes the Release body, attaches the bundle, and creates drafts in your scheduler. [`examples/workflows/`](examples/workflows/) has complete workflows for release-please, Changesets, semantic-release, tag pushes, manual runs and untagged deploys. For GitLab and other CI, see [Docs](#docs).

## What it makes

One folder per version, `releases/<version>/` by default. A run with no config writes `release.json` and `changelog.md`; turn the rest on under `outputs` in the config. Edit any file and your edit is kept on the next run (`--fresh` discards edits).

<p align="center">
  <img src="examples/pebble/releases/2.0.0/images/feature-card-linkedin.png" alt="Example LinkedIn image for Pebble 2.0.0: the headline Streak levels beside a phone showing the app's Streaks screen" width="520">
  <img src="examples/pebble/releases/2.0.0/images/feature-card-instagram.png" alt="Example Instagram image for Pebble 2.0.0: the headline Streak levels above a phone showing the Streaks screen" width="216">
</p>
<p align="center"><sub>Two of the images made for Pebble 2.0.0, in Pebble's colors, fonts and logo, with the feature's screenshot in a phone frame.</sub></p>

| File | What |
| --- | --- |
| `release.json` | Every change with its classification and reason, the items, your overrides, and a hash of each generated file |
| `changelog.md` | The public changelog entry |
| `post.md` | A longer post, for releases with an important item (needs a model) |
| `social/<channel>.md` | One post per channel, within the channel's length limit |
| `images/*.png` and `.json` | One image per post at its platform's size, with the sidecar it is drawn from. A feature's screenshot is shown in a phone or browser frame |
| `store/app-store.txt`, `store/play.txt` | "What's New" text for the stores |
| `email.md` | A newsletter snippet |
| `chat/slack.md`, `chat/discord.md` | An announcement to paste into Slack or Discord (copy only) |
| `launch/product-hunt/`, `launch/hacker-news/`, `launch/reddit/` | Launch copy for each site, each part within its limit (copy only) |
| `whats-new.json`, `feed.xml` | A JSON list for an in-app "What's New" screen, with the parts of the app each item touches, and an Atom feed |
| `video/*.mp4` | Short clips from the release's images and screenshots, made with ffmpeg on your machine, optionally with a recorded demo of a feature |
| `internal/support.md`, `developer.md` | Notes for support and sales, and for developers who build on the app |
| `internal/requesters/` | Short notes for the people who asked for a change, for a person to send |
| `docs-updates/` | Edited copies of the pages of your docs the release affects, opened as one draft pull request |

Beyond the bundle:

- **Changelog site.** `justshipped site` builds a static site from every bundle, plus a Markdown changelog and an `llms.txt` for support bots and coding agents, and a "What's new" widget that can put the news about the parts of the app each person uses first.
- **Is it ready?** `justshipped check` lists what is missing from the launch, by rules only.
- **Learning.** `justshipped voice learn` proposes a voice profile from the edits you made. With `outputs.learn_from_engagement` on, `justshipped engagement` also records how earlier posts did and how much a release's features were used, and the next release's ranking is nudged by it.
- **Diffs, if you want them.** `model.send_diffs` sends a compact diff of each change to the model, so a pull request with a thin title is still described correctly. Off by default.
- **Coding agents.** `justshipped mcp` lets Claude Code, Codex or Cursor generate, read and refine bundles. It cannot publish.

Sources: git, GitHub, GitLab, Gitea, Jira, Linear, Shortcut, PostHog and Sentry. Targets: GitHub, GitLab and Gitea Releases (they update the notes of a release that already exists, which is public at once if that release is; on request GitHub and Gitea make a draft release when there is none), the App Store and Google Play (an unsubmitted version or a draft release), and, as drafts only, Buffer, Typefully, Publer, Postiz, Mixpost, Ghost, WordPress, dev.to, Hashnode, Resend, Loops, Mailchimp and a pull request; plus a webhook, a folder, a zip, a rolling changelog file for a docs site, and fastlane's metadata folders. [`examples/pebble/`](examples/pebble/) has a full config and the bundle it produces.

## Commands

| Command | What |
| --- | --- |
| `justshipped init` | Write a starter config from what the repo already says |
| `justshipped brand` | Find the app's logo, colors and fonts in the repo |
| `justshipped generate [range]` | Collect, classify, and write a release bundle |
| `justshipped render [bundle]` | Re-render images from their sidecars |
| `justshipped rewrite <piece>...` | Write one or more pieces again, leaving the rest as they are |
| `justshipped roundup` | Combine a month or quarter of releases into one kit |
| `justshipped site` | Build a static changelog site and the What's new widget |
| `justshipped studio` | Open the local web app to refine a bundle; `--from-branch <version>` first fetches a preview's bundle from its branch |
| `justshipped mcp` | Let a coding agent drive Just Shipped over MCP (stdio) |
| `justshipped preview` | Show a release PR its notes: bundle branch and comment. Needs a pull request event (it runs in CI); `--local` rehearses it with a saved event, writing the comment to a file and pushing nothing. Sends nothing to a target. Optional: a readiness commit status (`review.status`), and approvals from a pull request review or a `/justshipped approve` comment (`review.pull_request`) |
| `justshipped ship` | Finish a release on GitHub: take the bundle from its branch (or generate it), write the Release body and attach its zip, run every other target in the config, keep the bundle (`outputs.keep`) and delete the bundle branch. Needs a published release, a tag push or a manual run (`workflow_dispatch`) event, so it runs in CI; `--plan` rehearses it with a saved event, saying what each target would do and sending nothing. `--check errors` stops it before anything is sent when the readiness check finds an error |
| `justshipped pull <version>` | Fetch a preview's bundle from its `justshipped/<version>` branch into the bundle folder, to refine it |
| `justshipped check [bundle]` | Tell what is missing before a release ships; `--from-branch <version>` checks the bundle on its `justshipped/<version>` branch |
| `justshipped review [bundle]` | Show which pieces are approved; `review approve <piece>` approves one, `review request-changes <piece>` sends one back |
| `justshipped item list`, `item edit <item>` | List a bundle's items; give one your own title or summary (`--title`, `--summary`, `--clear`), carried into every piece on the next run |
| `justshipped change list`, `change move <change> <group>` | List a bundle's changes by group; move one to `highlights`, `more`, `small` or `unlisted`, as the studio's **Move** does. The pieces follow on the next run |
| `justshipped image list`, `image design <image> <n>`, `image words <image> --set <field>=<text>` | List a bundle's images; pick an image's design or change its words, as the studio's image editor does, and draw it again |
| `justshipped claims <command>` | List or add sentences accepted as true of the app, so they are not flagged |
| `justshipped publish [bundle]` | Send a local bundle to every target in the config, from any computer or CI on any host; social posts go as drafts. It does not touch a bundle branch or a release's tag |
| `justshipped keep [bundle]` | Keep a bundle on a branch or in a pull request, for later |
| `justshipped engagement [bundle]` | Read how the posts did, from the schedulers |
| `justshipped channels <target>` | List the channels a scheduler's key can see |
| `justshipped voice learn` | Propose a voice profile from your edits |
| `justshipped plugins` | List plugins and check their settings |
| `justshipped doctor` | Check git, config, keys, and browser |

Every command takes `--help`.

### Which command when

| You want to | On GitHub | On any other host, or on your computer |
| --- | --- | --- |
| See the notes on the release pull request | `preview`, in CI on the pull request | `generate`, then open the bundle in `studio` |
| Rehearse before the first release | `preview --local` and `ship --plan` with a saved event file | `publish --plan` |
| Finish the job: the Release body, the zip and every other target | `ship`, in CI when the release is published (or by hand with `workflow_dispatch`) | `publish` |
| Stop a ship that is not ready | `ship --check errors` (or `publish.check`) | `publish --check errors`, or `check --strict` first |

`ship` and `publish` send the configured targets. `ship` also sends the GitHub Release when no Release target is configured, puts the Release first, takes the bundle from the bundle branch and deletes the branch afterwards, which is why it needs the release's GitHub event; `publish` sends the bundle folder you give it. There is no third way to send. See [Release flow](docs/release-flow.md#which-command-when).

Options every command takes, before or after the command's name:

| Option | What |
| --- | --- |
| `--verbose` | Say on standard error what each model call and request did: stage, model, prompt size, time, tokens, and the cause of a failure. Secrets are removed |
| `--quiet` | No stage lines and no verbose lines. Warnings and errors stay |
| `--no-progress` | No stage lines ("Sorting 12 changes...") while `generate`, `preview`, `ship` or `roundup` work |
| `--log <file>` | Append a redacted log of the run to a file. `JUSTSHIPPED_LOG=<file>` does the same |
| `--log-prompts` | Record the full prompts in the log file, not only their size |

They act on `generate`, `preview`, `ship` and `roundup`, the commands that call a model; the others accept and ignore them. `generate --show-prompts` prints what would be sent to the model and calls nothing. Standard output is never changed by any of them. See [How do I see what the tool is doing?](docs/faq.md) and [`cli` in the config](docs/config.md#cli).

## Docs

| Page | For |
| --- | --- |
| [Getting started](docs/getting-started.md) | First run, adding a model, the studio, CI |
| [Config reference](docs/config.md) | Every key of `justshipped.config.yaml` |
| [Release flow](docs/release-flow.md) | Preview, refine, ship, and the one-run mode |
| [Studio](docs/studio.md) | The local web app |
| [Outputs](docs/outputs.md) | Every file in a bundle |
| [Changelog site](docs/site.md) | The static site, `llms.txt` and the "What's new" widget |
| [Launch kit page](docs/kit.md) | One release's drafts as a read-only page to look over, in CI or on your machine |
| [MCP server](docs/mcp.md) | Using Just Shipped from a coding agent |
| [Targets](docs/targets.md), [schedulers](docs/schedulers.md), [webhook](docs/webhook.md) | Where a bundle can be sent |
| [GitHub Action](docs/action.md), [GitLab CI/CD](docs/gitlab.md), [any CI](docs/ci.md) | Running in CI |
| [Plugin guide](docs/plugins.md) | Writing a source, model, renderer or target |
| [Security](docs/security.md) | Untrusted input, drafts only, secrets by name |
| [FAQ](docs/faq.md) | Short answers |
| [Eval set](docs/eval.md) | Checking output quality on public repositories |

Examples: [`examples/pebble/`](examples/pebble/) (a complete config, a demo app and a sample bundle), [`examples/workflows/`](examples/workflows/) (GitHub Actions), [`examples/exec-python-target/`](examples/exec-python-target/) (a plugin in Python). [`CONTEXT.md`](CONTEXT.md) has the vocabulary and [`docs/decisions.md`](docs/decisions.md) the design decisions. This repository writes its own release notes with Just Shipped: see [`.github/workflows/justshipped.yml`](.github/workflows/justshipped.yml).

## Contributing

```sh
bun install
bun run verify
bun run dev -- --help   # the CLI from source
bun run build           # the Node bundle: packages/cli/dist/justshipped.js
```

See [`AGENTS.md`](AGENTS.md) for the layout and rules. Commits follow [Conventional Commits](https://www.conventionalcommits.org/).

## License

[Apache 2.0](LICENSE)
