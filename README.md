<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-on-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="brand/logo-on-light.svg">
    <img alt="justshipped" src="brand/logo-on-light.svg" width="420">
  </picture>
</p>

<p align="center"><strong>Release notes nobody has to write.</strong><br>
Dev notes in. Changelog and social posts out.</p>

---

Just Shipped turns the commits, pull requests, and tickets in a release into material regular people can read: a plain-language changelog, a longer post for big releases, social posts per channel, App Store and Play "What's New" text, a feed, and branded images. Everything lands in a **release bundle**, a folder of plain files you review before anything goes public. It runs as a CLI, in any CI, and as a local web studio. It is open source (Apache 2.0), you bring your own AI key or use none, and it only ever drafts: it never posts to a social network live.

> **Status: in development.** Just Shipped is not published to npm yet: today `npx justshipped` only prints a notice. Until the first release, use it from source as shown under [Before the first release](#before-the-first-release), and type `justshipped` wherever this page says `npx justshipped`.

## Quick start

You need Node 22 or newer and a git repository with at least one release tag (`v1.2.0` or `1.2.0`).

### Before the first release

Build the CLI once from this repository (this needs [Bun](https://bun.sh) 1.3 or newer), then make `justshipped` run it:

```sh
git clone https://github.com/cwaits6/justshipped.git
cd justshipped
bun install
bun run build
alias justshipped="node $PWD/packages/cli/dist/justshipped.js"
```

The alias lasts for this shell; the bundle it runs, `packages/cli/dist/justshipped.js`, is the same file `npx justshipped` will run once the package is published. Then `cd` into your own repository and run the steps below with `justshipped` in place of `npx justshipped`.

### Steps

**1. See your latest release, with no AI and no key.** The first command writes nothing; the second writes the bundle.

<!-- test -->
```sh
npx justshipped generate --dry-run --no-ai
npx justshipped generate --no-ai
```

The run lists every change, who it is for, and what decided that, then writes `releases/<version>/`. If you have commits after your last tag, add `--to <tag>` (for example `--to v1.2.0`) to pick that release.

**2. Add a model to have the text written for you.** Set a provider key and drop `--no-ai`:

```sh
ANTHROPIC_API_KEY=... npx justshipped generate
```

`OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` and `OPENROUTER_API_KEY` work the same way. No key? Set `model.provider: claude-code` in `justshipped.config.yaml` to use the Claude Code CLI on your computer with your own Claude subscription, `codex` for the Codex CLI with your ChatGPT plan, or `ollama` for a local model. With no key and no provider set, the run uses rules only and says so once.

**3. Run it in GitHub Actions.** AI in CI needs a provider key stored as a repository secret. Without one, and with no `model.provider` in your config, the run is rules-only; a config that names a provider whose key is missing fails with exit 5 (add `--no-ai` to `args` for a rules-only run).

```yaml
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: cwaits6/justshipped@main # pinned to a release commit by each release
        with:
          args: preview # on a release pull request; use "ship" when the release is published
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

`preview` comments the notes on your release pull request and keeps them on a branch you can edit; `ship` writes the Release body, attaches the bundle, and creates drafts in your scheduler. [`examples/workflows/`](examples/workflows/) has a complete workflow for release-please, Changesets, semantic-release, tag pushes, manual runs and untagged deploys. The Action works once the first release with executables is out.

## What the bundle contains

One folder per version, `releases/<version>/` by default:

| File | What |
| --- | --- |
| `release.json` | Every change with its classification and reason, the items, your overrides, and a hash of each generated file |
| `changelog.md` | The public changelog entry |
| `post.md` | A longer post, for releases with an important item (needs a model) |
| `social/<channel>.md` | One post per channel, within the channel's length limit |
| `store/app-store.txt`, `store/play.txt` | "What's New" text for the stores |
| `email.md` | A newsletter snippet |
| `whats-new.json`, `feed.xml` | A JSON list and an Atom feed for your site or app |
| `images/*.png` and `.json` | One branded image per social post, with the sidecar it is drawn from |

A run with no config writes `release.json` and `changelog.md`; the rest is turned on under `outputs` in the config. Edit any file and your edit is kept on the next run (`--fresh` discards edits). Screenshots of your app are optional and need a browser. [`examples/pebble/`](examples/pebble/) has a full config and the bundle it produces.

## Commands

| Command | What |
| --- | --- |
| `justshipped init` | Write a starter config, an image template and a CI example |
| `justshipped brand` | Find the app's logo, colors and fonts in the repository; `--write` saves them to the config |
| `justshipped generate [range]` | Collect, classify, and write a bundle |
| `justshipped studio` | Refine a bundle in a local web app |
| `justshipped render [bundle]` | Draw a bundle's images again from their sidecars |
| `justshipped preview` | In CI, on a release pull request: bundle branch and preview comment |
| `justshipped ship` | In CI, when the release is published: Release body, zip, drafts |
| `justshipped publish [bundle]` | Send a bundle to its targets, drafts only |
| `justshipped plugins` | List plugins and check their settings |
| `justshipped doctor` | Check git, the config, keys, and the optional browser |

Every command takes `--help`.

## Docs

| Page | For |
| --- | --- |
| [Getting started](docs/getting-started.md) | First run, adding a model, the studio, CI |
| [Config reference](docs/config.md) | Every key of `justshipped.config.yaml` |
| [Release flow](docs/release-flow.md) | Preview, refine, ship, and the one-run mode |
| [Studio](docs/studio.md) | The local web app |
| [Outputs](docs/outputs.md) | Every file in a bundle |
| [Targets](docs/targets.md), [schedulers](docs/schedulers.md), [webhook](docs/webhook.md) | Where a bundle can be sent |
| [GitHub Action](docs/action.md), [GitLab CI/CD](docs/gitlab.md), [any CI](docs/ci.md) | Running in CI |
| [Plugin guide](docs/plugins.md) | Writing a source, model, renderer or target |
| [Security](docs/security.md) | Untrusted input, drafts only, secrets by name |
| [FAQ](docs/faq.md) | Short answers |
| [Eval set](docs/eval.md) | Checking output quality on public repositories |

Examples: [`examples/pebble/`](examples/pebble/) (a complete config and sample bundle), [`examples/workflows/`](examples/workflows/) (GitHub Actions), [`examples/exec-python-target/`](examples/exec-python-target/) (a plugin in Python). [`CONTEXT.md`](CONTEXT.md) has the vocabulary and [`docs/decisions.md`](docs/decisions.md) the design decisions. This repository writes its own release notes with Just Shipped: see [`.github/workflows/justshipped.yml`](.github/workflows/justshipped.yml).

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
