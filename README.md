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
- **Bring your own AI key**, or use GitHub Models inside GitHub Actions with no secrets at all. Rules-only mode works with no AI.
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
