# FAQ

**Do I need an AI key?**
No. `--no-ai`, or having no key and no `model.provider` in your config, gives rules-only output: a usable changelog built from your conventional commits. A model adds grouping, plain-language writing in your voice, and the longer post.

**Which models can I use?**
Anthropic (the default), OpenAI, Google, OpenRouter, Ollama, any endpoint that serves the OpenAI Responses API (`provider: openai` with `base_url`), `claude-code`, which uses the Claude Code CLI on your computer with your own Claude subscription, and `codex`, which uses the Codex CLI with your ChatGPT plan. See [Getting started](getting-started.md#add-a-model).

**How do I get AI output in GitHub Actions?**
Store a provider key as a repository secret and pass it as an environment variable, for example `ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}`. Without a key the run is rules-only and exits 0, unless your config names a `model.provider`: then a missing key is an error (exit 5). `claude-code` and `codex` are for local runs.

**Do I need a release tag?**
No. With release tags (`v1.2.0` or `1.2.0`) the version comes from the tag. With no tags at all, the version is the date of the last commit, such as `2026.12.11`. See [Release flow](release-flow.md#untagged-releases).

**It says "Cannot tell the version".**
`HEAD` has commits after the last release tag, which is the usual state between releases. The error names that tag and prints both commands: `justshipped generate --to <tag>` for the last release, and `justshipped generate --version <next>` for the unreleased work, under the version you give it. To read the version from elsewhere every time, set [`release.version_source`](config.md#release). If the error says the repository has no release tags, `release.version_source` is set to `tag` or `build_number`: pass `--version` (keeping your other options), fetch the tags if the checkout left them out, or get a date version: remove the setting if it is `tag`, or set it to `date` if it is `build_number`, since without it your tags may be read as semver versions.

**Will it post to my social accounts?**
No. Scheduler targets only create drafts or posts waiting for approval. Nothing is ever posted or scheduled. See [Security](security.md#drafts-only).

**I edited a file. Will the next run overwrite it?**
No. Edited files are detected by hash and kept, and the run tells you which. `--fresh` discards edits and overrides.

**Does it replace my `CHANGELOG.md` or my release tool?**
No. release-please, Changesets and semantic-release keep doing what they do. Just Shipped reads their notes as background and writes the public-facing material beside them.

**Does it commit to my default branch?**
No. During a preview the bundle's text lives on its own branch, `justshipped/<version>`, which is deleted after the ship. By default nothing is kept in the repository afterwards: the zip on the Release is the copy. To keep bundles, set [`outputs.keep.mode`](release-flow.md#keeping-bundles): `branch` keeps each shipped bundle on a branch of its own (`justshipped/bundles`), and `pr` opens a draft pull request that adds the bundle folder, which reaches your default branch only when a person merges it. A `pull-request` or `folder` target does the same by hand.

**How do I publish the changelog site from CI?**
The site is built from bundles, and a CI checkout has none after a ship. Pick one: keep shipped bundles on a branch (`outputs.keep.mode: branch`), or have the site download the bundle zips from your Releases (`outputs.site.from_releases: true`). Then run `justshipped init --site-workflow` for a GitHub Pages workflow that builds from whichever you set, each time your ship workflow has finished. `justshipped site` fails when it finds no release, so an empty site is never deployed over the real one. See [Changelog site](site.md#where-the-bundles-come-from).

**Does it work in a monorepo?**
Yes. Give each app a config with `release.tag_pattern` (such as `web@*`) and `release.paths`, and pass it with `--config`.

**We deploy continuously and have no tags.**
Supported: each release covers everything since the last shipped release, and versions are dates. See [Release flow](release-flow.md#untagged-releases).

**What about pre-releases?**
A pre-release is compared with the previous tag of any kind, is flagged in the bundle, and skips social and store outputs unless you turn them on.

**How are security fixes handled?**
They are folded into one fixed line and their details are never sent to the writing model. See [Security](security.md#security-changes-and-embargoes).

**How do I hold a change back?**
Label its pull request `release:embargo`. It stays out of every written output until the label is removed; `release.json` still records it ([Outputs](outputs.md#changes-items-and-lines)). `release:skip` excludes a change for good, and `release:public` forces one in.

**What does a run cost?**
After a run with a model the CLI prints the tokens each stage used and an estimated cost, and the preview comment shows it too. `model.max_tokens` sets a token budget for a run: it is checked before each model call, and once it is reached the remaining stages run by rules.

**Is my code sent to the model?**
Not by default. Titles, bodies and paths are sent; diffs only with `model.send_diffs`. See [Security](security.md#what-is-sent-to-a-model).

**Which hosts are supported?**
GitHub, GitLab, Gitea and Forgejo as sources and Release targets, Linear, Jira, Shortcut and GitHub Issues for tickets, and Sentry for how many people a fixed error reached. The preview comment and bundle branch flow is for GitHub; elsewhere use `generate` and `publish`.

**Can I write my own source or target?**
Yes, in TypeScript or as a program in any language. See the [plugin guide](plugins.md).

**Do I need a browser installed?**
Only for optional screenshots. Images from templates need nothing extra.

**Something is not working.**
Run `justshipped doctor`. It checks git, the config, keys, sources, targets and the renderer, and names what is missing. When a run itself goes wrong, run it again with `--verbose`, or with `--log run.log` and read the file: see the next question.

**How do I see what the tool is doing?**
While `generate`, `preview`, `ship` and `roundup` work, one line goes to standard error as each stage starts ("Collecting changes...", "Sorting 12 changes...", "Writing 9 items..."), with a spinner when standard error is a terminal. So a slow run and a stuck one no longer look the same: the last line names the stage it is in. Standard output is unchanged, `--json` runs print no stage lines, and `--quiet` or `--no-progress` turns them off ([`cli.progress`](config.md#cli) for good).

To debug a run:

- `--verbose` adds a line on standard error for each model call (stage, model, prompt size, then time and tokens, or the cause of a failure), for each request (method, host and path, status; never the query string) and for what a plugin logs quietly, such as the standard error of the Claude Code or Codex CLI.
- `--log run.log`, or `JUSTSHIPPED_LOG=run.log`, appends the same and more to a file as JSON Lines, one object per line with `time`, `level` and `event`. The file is created readable by you only, and its folder must exist. It is refused when it, or a folder on the way to it from the working directory, is a symbolic link, and it is never written into the bundle folder, whichever path leads there. By default it records each prompt's size and stage, not its text; `--log-prompts` (or `cli.log.prompts`) records the full prompts, which hold your commit messages, pull request text and tickets.
- `justshipped generate --show-prompts` prints every prompt the run would send, with its stage and model, and stops: no model is called and nothing is written. Because no model answers, later prompts are built from the rules' decisions, and a stage that stops at its first unanswered call shows only that one. With `--json` it prints one object, `{ "prompts": [...] }`.

Every line shown or logged has secrets removed first: the values of the variables your config names in `*_env` settings, the provider keys, and anything shaped like a credential. See [Security](security.md#logs-and-verbose-output).
