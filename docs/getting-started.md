# Getting started

This page takes you from nothing to a release bundle, then to AI-written text, the studio, and CI. The examples use the invented habit tracker **Pebble** (`example/pebble`, `https://pebble.example.com`).

## What you need

- Node 22 or newer (or Bun), for `npx justshipped`. In CI you can use the single-file executable or the Docker image instead: see [any CI](ci.md).
- A git repository. A release tag is not required. With release tags, such as `v2.0.0` or `2.0.0`, the version comes from the tag. With no tags at all, the version is the date of the last commit, such as `2026.12.11`: see [Release flow](release-flow.md#untagged-releases).

No account, no key and no config file are needed for a first run.

## First run

In your repository:

<!-- test -->
```sh
npx justshipped generate --dry-run --no-ai
```

This prints one row per change in your latest release: its audience (`public` or `internal`), its importance, what decided that (`rule`, `label`, `ai`, or `human`), and where it lands in the notes. Nothing is written. `--no-ai` means rules only: no model is called.

If the command stops with "Cannot tell the version", your `HEAD` has commits after the last release tag. The error names that tag and prints the two commands to choose from:

```sh
npx justshipped generate --dry-run --no-ai --to v2.0.0        # the last release
npx justshipped generate --dry-run --no-ai --version 2.1.0    # the unreleased work, under the version you give it
```

A range such as `v1.0.0..v2.0.0` works too. The tool never picks one of these for you.

Now write the bundle:

<!-- test -->
```sh
npx justshipped generate --no-ai
```

You get `releases/<version>/changelog.md` and `releases/<version>/release.json`. Open the changelog and edit it if you like: an edited file is kept the next time you run `generate`. `--fresh` throws edits away.

## Write a config

Everything so far was inferred from the repository. To see and change it:

<!-- test -->
```sh
npx justshipped init --yes
npx justshipped doctor
npx justshipped plugins
```

- `init` writes `justshipped.config.yaml` with the inferred values spelled out, and a CI example for your host. Images are on by default and need no file; `init --template` also writes `templates/feature-card.tsx`, a copy of the built-in image design to edit (at a terminal, `init` asks), which is used once you list it under `outputs.social.image_templates`. It also fills `brand` with the logo, colors and fonts it finds in the repository, each under a comment naming the file it came from (see [Finding the brand](config.md#finding-the-brand-in-the-repository)). It never replaces an existing file unless you pass `--force`, and a `.gitignore` is only ever added to.
- At a terminal, `init` asks what to set up (see [What `init` asks](#what-init-asks)), then asks before it writes. `--yes` takes the default of every question and asks nothing. Without a terminal on standard input, or in CI, `init` does not write on its own: it stops with exit 1 and says to pass `--yes` or the flags.
- `init` writes what the app is, from the README's first paragraph, to `app.description`, and leaves `app.audience` empty: open the config and say who reads the notes, in a sentence or two. Until you do, a general audience is used and `doctor` reminds you.
- `init --pr-template` writes only a pull request template with a "Release note" section, where the author of a change says what changed for users. The notes start from it. See [Release note section](config.md#release-note-section).
- `doctor` checks git, the config, the model's key, each source and target, the image renderer, and the optional browser for screenshots. It exits 0 when ready, 2 when the config is not valid, and 3 when a credential is missing.
- `plugins` lists every source, model, renderer and target, and whether the config uses it.

### What `init` asks

Each question has a flag, so the same answers can be given without a terminal. Pressing Enter takes the default, and so does `--yes`.

| Question | Flag | Answers | Default |
| --- | --- | --- | --- |
| Which platforms do you write for? | `--platforms <list>` | a comma-separated list of `x`, `bluesky`, `threads`, `mastodon`, `linkedin`, `facebook`, `instagram`, `producthunt` (social posts), `app-store`, `play` (store text), `email`, `rss`, `json-feed`; or `none` | `none` |
| Which scheduler holds your social drafts? | `--scheduler <name>` | `buffer`, `mixpost`, `postiz`, `publer`, `typefully`, or `none` | `none` |
| What writes the text? | `--model <name>` | `anthropic`, `openai`, `google`, `openrouter`, `ollama`, `claude-code`, `codex`, or `rules` | `rules` |
| Keep bundles in this repo? | `--bundles <choice>` | `commit` or `ignore` | `commit` |
| Which forge is the origin remote on? (only for a host `init` does not recognise) | `--forge <name>` | `github`, `gitlab`, `gitea` (also Forgejo), or `none` | `none` |

```sh
npx justshipped init --platforms x,linkedin,email --scheduler typefully --model claude-code --bundles ignore
```

With all of `--platforms`, `--scheduler`, `--model` and `--bundles` given, nothing is left to ask, so `init` writes without `--yes` even with no terminal. A value a flag does not know is an error, and nothing is written. The flags that write one thing and ask no set-up question (`--agent-skill`, `--pr-template`, `--site-workflow`, and `--template` where a config is already there) still ask before they write, so with no terminal, or in CI, each needs `--yes`.

- **Platforms** go to `outputs.social.channels`, `outputs.store`, `outputs.email` and `outputs.feed`.
- **Scheduler** adds the target, for example `- plugin: typefully`. `init` names the variable its key is read from (such as `TYPEFULLY_API_KEY`) and the next step, `justshipped channels typefully --write`, which fills in the ids of your accounts. A scheduler only ever gets drafts. See [Scheduler keys and ids](schedulers.md).
- **Model.** At a terminal the question lists what `init` found on your computer: each provider whose key variable is set, Claude Code and Codex when they are installed, and rules only. A provider with a key is written with the variable's name (`api_key_env`), never the key. The GitHub workflow `init` writes passes the key variable the written config's `model` block reads from (its `api_key_env`, else the provider's own) to the Just Shipped step, as `NAME: ${{ secrets.NAME }}`, and `init` names the secret to add; only the name is ever written. Ollama, Claude Code, Codex and rules get no key line, so a CI run with no `model` block is rules-only until you add a provider and its key line. With `rules`, no `model` block is added, so a provider key in the environment still turns AI on by itself; a block the config already has is kept, and `init` says so. When Claude Code or Codex is installed and you did not pick it, `init` says so and leaves its block in the config as a comment to uncomment. `doctor` says the same when no key is set. Neither looks for them in CI.
- **The forge source.** When the `origin` remote is on github.com, gitlab.com or codeberg.org, `init` adds that forge's source (`github`, `gitlab` or `gitea`) so pull request text, the `release:` labels, screenshots named in a pull request and contributor credits are read. It says which variable the token is read from: `GITHUB_TOKEN`, `GITLAB_TOKEN` or `GITEA_TOKEN`. Set it in your shell and in CI. With it unset the source asks without a token, and a run stops when the forge refuses, as a private repository does; `--forge none` leaves the source out. For any other host the forge is never guessed from its name: `init` asks at a terminal, takes `--forge`, or leaves the source out and prints the lines to add. Credentials inside the remote's address are never printed or written.
- `init` ends with a line that points to the studio: `justshipped studio --open`, then Settings, changes the same choices later.

### Keep or ignore the bundle folder

`generate` writes each release under `releases/` (`outputs.bundle_dir`). Whether that folder belongs in git is your choice, and `init` asks.

- **Commit it** (`--bundles commit`, the default). `init` leaves `.gitignore` alone and says to commit the folder. Earlier releases are then in every checkout. Keep `reviews.json` and `engagement.json` out of your commits: they are local files.
- **Ignore it** (`--bundles ignore`). `init` adds `/releases/` to `.gitignore`, creating the file or adding two lines to the one that is there. Bundles then exist only where they were made.

What depends on the choice: [`site`](site.md), [`roundup`](outputs.md#roundups), [`voice learn`](config.md#learning-your-voice) and `engagement` all read earlier bundles from that folder. With the folder ignored, or in CI, where a checkout has no bundles after a ship, they have nothing to read unless shipped bundles are kept: set [`outputs.keep.mode`](config.md#outputs) to `branch` (a branch of their own) or `pr` (a draft pull request that adds the folder). `site` alone has another way: with [`outputs.site.from_releases`](site.md#where-the-bundles-come-from) it builds from the bundle zips on your forge's Releases.

Turn on more outputs in the config:

```yaml
app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky, mastodon] }
  store: { app_store: true, play: true }
  feed: { json: true, rss: true }
  email: true
```

[Config reference](config.md) lists every key. [`examples/pebble/`](../examples/pebble/) is a complete config with the bundle it produces.

## Add a model

With rules only, each public change becomes one item titled with its commit description. A model sorts the changes the rules leave open, groups related ones into items, and writes every output in your voice. There are three ways to add one.

**A provider key.** Set one in the environment and drop `--no-ai`:

```sh
ANTHROPIC_API_KEY=... npx justshipped generate
```

The first of `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY` that is set picks the provider. To choose yourself, or to keep the key under another variable name:

```yaml
model:
  provider: openai
  api_key_env: PEBBLE_OPENAI_KEY # the variable's name, never the key
  max_tokens: 200000 # optional cap for one run
```

**Your Claude subscription, with no key.** The `claude-code` provider runs the Claude Code CLI installed on your computer. It is for local runs, not CI. When the CLI is installed and no provider key is set, `init` and `doctor` point to it (`init --model claude-code` writes the block):

```yaml
model:
  provider: claude-code
```

**Your ChatGPT plan, with no key.** The `codex` provider runs the Codex CLI installed on your computer, signed in with your ChatGPT account (`codex login`). Just Shipped never sees the login; Codex keeps it. It is for local runs, not CI:

```yaml
model:
  provider: codex
```

**A local model.** `provider: ollama` talks to Ollama on `http://localhost:11434` and needs no key. Set `model.write_model` and `model.classify_model` to models you have pulled.

With no key and no provider, a run is rules-only and says so once. A provider named in the config whose key is missing is an error (exit 5); `--no-ai` always runs rules only. After a run with a model, the CLI prints the tokens each stage used and an estimated cost.

Tell the model how you sound under `voice` (tone, rules, banned words, a glossary, and files of past notes you like): see [`voice`](config.md#voice).

## Refine in the studio

```sh
npx justshipped studio --open
```

The studio is a local web app over the bundle folder: sort changes, edit text, look at images, and send drafts to your targets. See [Studio](studio.md).

## Send it somewhere

List targets in the config, then:

```sh
npx justshipped publish --plan   # says what each target would do, sends nothing
npx justshipped publish
```

Targets cover forge Releases, a pull request, a folder, a zip, a webhook, a program of your own, and social schedulers. Schedulers only ever get drafts. See [Targets](targets.md).

## Let a coding agent run it

```sh
npx justshipped init --agent-skill
```

This writes a skill for Claude Code (`.claude/skills/justshipped/SKILL.md`) and Codex (`.agents/skills/justshipped/SKILL.md`), and nothing else. Then ask your agent to "write the launch kit for this release". The skill has it check the setup with `doctor`, look with `generate --dry-run`, write the bundle, read it back, offer edits, and show `publish --plan`. It never publishes: that stays your step. It uses the [MCP server](mcp.md) when the agent has it connected, else the CLI. Existing files are kept unless you pass `--force`. The skill's source is [`skills/justshipped/SKILL.md`](../skills/justshipped/SKILL.md).

## Run it in CI

In CI, AI needs a provider key stored as a secret, passed to the Just Shipped step under the variable name the config's `model` block reads (the workflow `init` writes does this for you). Without one, and with no `model.provider` in the config, runs are rules-only. A config that names a provider whose key is missing fails with exit 5; pass `--no-ai` for a rules-only run.

- GitHub Actions: [GitHub Action](action.md) and the complete workflows in [`examples/workflows/`](../examples/workflows/).
- GitLab: [GitLab CI/CD](gitlab.md).
- Anything else (Woodpecker, Jenkins, a shell): [any CI](ci.md).

[Release flow](release-flow.md) explains what `preview` and `ship` do there.
