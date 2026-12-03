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
