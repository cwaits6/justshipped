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

> **Status: in development.** Nothing is published yet. Follow along or watch the repo.

Just Shipped turns the commits, pull requests, and tickets in a release into material regular people can read: a plain-language changelog, a longer post for big releases, social posts per channel, App Store and Play "What's New" text, a feed, and branded images. Everything lands in a folder of plain files you review before anything goes public.

- **Open source.** Apache 2.0.
- **Bring your own AI key.** Rules-only mode works with no AI.
- **Any git host.** GitHub, GitLab, Gitea, and Forgejo.
- **Works with your release tool.** release-please, Changesets, and semantic-release.
- **You stay in control.** It drafts; a person approves. It never posts to a social network live.

## Try it

> **Not published yet.** The command below works once the first version is on npm.

In a git repository with release tags, preview the notes for the latest release without writing anything:

```sh
npx justshipped generate --dry-run --no-ai
```

It lists every change with who it is for and what decided that, and the files a real run would write to `releases/<version>/`. Drop `--dry-run` to write them.

To have a model sort the changes and write the text, set a provider key and drop `--no-ai`:

```sh
ANTHROPIC_API_KEY=... npx justshipped generate
```

`OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` and `OPENROUTER_API_KEY` work the same way. To pick the provider yourself, or to use a local one that needs no key, set it in `justshipped.config.yaml`:

```yaml
model:
  provider: claude-code # or anthropic, openai, google, openrouter, ollama
  max_tokens: 200000 # optional cap; past it the run finishes by rules
outputs:
  social: { channels: [x, bluesky] }
  store: { app_store: true, play: true }
  feed: { json: true, rss: true }
  email: true
```

`claude-code` runs the agent CLI installed on your machine, on your own subscription. With no key and no provider, the run uses rules only and says so once. After a run with a model, the CLI prints the tokens each stage used and an estimated cost. Edits you make to any generated file are kept when you run it again; `--fresh` discards them.

## Use it in GitHub Actions

> **Not published yet.** The Action works once the first release with executables is out.

Two commands run the release flow from a workflow, and each one does nothing on an event that is not its own:

- `justshipped preview`, on a release pull request: generates the bundle, pushes its text files to the `justshipped/<version>` branch, and creates or updates one comment on the pull request with the preview. Edit the files on that branch and your edits are kept on the next run; tick a file's box in the comment to have it written again.
- `justshipped ship`, when the release is published: takes the bundle from that branch as it is, writes the Release body, attaches the bundle zip, runs every other target in the config, and deletes the branch. With no branch it generates the bundle in the same run; a re-run after the notes shipped does nothing.

```yaml
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: cwaits6/justshipped@v1
        with:
          args: preview # or: ship
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }} # optional: without a provider key the run is rules-only
```

[`docs/action.md`](docs/action.md) covers the Action's inputs, permissions and both commands. [`examples/workflows/`](examples/workflows/) has a complete workflow for each way of releasing:

| Workflow | For |
| --- | --- |
| [`release-please.yml`](examples/workflows/release-please.yml) | Preview on the release-please PR, ship when the release is published |
| [`changesets.yml`](examples/workflows/changesets.yml) | Preview on the "Version Packages" PR, ship when the release is published |
| [`semantic-release.yml`](examples/workflows/semantic-release.yml) | Preview on pull requests to the default branch, with the version from a dry run |
| [`tag-push.yml`](examples/workflows/tag-push.yml) | One run, no preview, when a version tag is pushed |
| [`workflow-dispatch.yml`](examples/workflows/workflow-dispatch.yml) | A manual run for a version you name |
| [`merge-to-main.yml`](examples/workflows/merge-to-main.yml) | Untagged continuous deployment: notes for everything since the last run |

This repository writes its own release notes the same way: see [`.github/workflows/justshipped.yml`](.github/workflows/justshipped.yml) and [`justshipped.config.yaml`](justshipped.config.yaml).

## Refine in the studio

```sh
justshipped studio          # http://127.0.0.1:4800, add --open to open the browser
```

The studio is a local web app over the bundle folder. Sort changes between public, folded, internal and excluded, edit any text, re-render images, and send drafts to your targets. Everything you change is saved in the bundle itself, as overrides in `release.json` and as the edited files, so the next `justshipped generate` keeps it. `--fresh` is the way to start over.

It listens on this computer only. To reach it from another one, pass `--host` and set a password in `STUDIO_PASSWORD`; without the password it does not start.

Each social post gets an image, drawn from a template, with a `.json` sidecar beside it that records the template and its text. `justshipped render [bundle]` draws every image again from its sidecar, with no AI call: use it after changing your brand colors or editing a sidecar. `ship` does the same before it attaches the bundle zip.

## Sources and targets

With no config, changes come from git, plus the pull or merge requests of the forge the `origin` remote is on when that forge's token is set: GitHub (`GITHUB_TOKEN`), GitLab on gitlab.com or in GitLab CI (`GITLAB_TOKEN`), Gitea or Forgejo on codeberg.org or in their Actions (`GITEA_TOKEN`). Any other self-hosted address needs a `sources` entry:

```yaml
sources:
  - plugin: git
  - plugin: gitea
    host: https://git.pebble.example.com # repo comes from the origin remote
  - plugin: linear
    team: PEB # tickets such as PEB-88 named in commits and pull requests
```

A ticket joins the item of the change that names it, and the ticket of a security or embargoed change stays out of the notes with it.

`justshipped publish` sends a bundle to the targets in the config, and `justshipped ship` runs them all after the Release body:

| Kind | Targets |
| --- | --- |
| Forge release | `github-release`, `gitlab-release`, `gitea-release` |
| Repository | `pull-request` (always a draft) |
| Files | `folder`, `zip` |
| Automation | `webhook`, `exec` (a program of yours, in any language) |
| Social schedulers, drafts only | `buffer`, `mixpost`, `postiz`, `publer`, `typefully` |

[`docs/targets.md`](docs/targets.md) has every target's settings, plugins from npm, and the drafts-only rule; [`docs/schedulers.md`](docs/schedulers.md) says where each scheduler's key and ids come from.

## How it will work

1. Your release PR opens. Just Shipped writes a preview of the public notes and comments on the PR.
2. You refine it on GitHub, or locally in `justshipped studio`.
3. You ship. Just Shipped writes the GitHub Release body, attaches the bundle, and creates drafts in your social scheduler.

See [`CONTEXT.md`](CONTEXT.md) for the vocabulary and [`docs/decisions.md`](docs/decisions.md) for the design decisions.

## Contributing

```sh
bun install
bun run verify
```

See [`AGENTS.md`](AGENTS.md) for the layout and rules. Commits follow [Conventional Commits](https://www.conventionalcommits.org/).

## License

[Apache 2.0](LICENSE)
