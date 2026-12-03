# Eval set and judge

Two scripts tell you whether output quality is getting better or worse as the tool changes:

- `scripts/eval.ts` generates a bundle for each repository in a pinned set of public repositories.
- `scripts/judge.ts` asks a judge model to score those bundles and writes a report.

Both are run by hand, on your own machine. **Neither ever runs in CI**: no workflow, action, or package script calls them, and a test fails if one starts to.

## What you need

- Bun and git.
- The `claude` CLI, installed and signed in. Both scripts default to the `claude-code` provider, which runs that CLI on your own subscription. No API key is read, and `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are not passed to it.
- Network access to the repositories' hosts on every run. The first run downloads each pinned range; later runs reuse the cache but still check it against the remote. Only `--dry-run` works offline.

## The eval set

[`eval/repos.yaml`](../eval/repos.yaml) lists the repositories. Each one is a well-known public project with a permissive license, chosen for its release shape: squash merges, merge commits, bare and `v`-prefixed tags, monorepo tags, a pre-release, and an untagged commit range. Each entry is pinned at both ends, so every run sees exactly the same commits:

```yaml
- name: pebble                 # folder name under the cache and output directories
  url: https://git.example.com/example/pebble
  license: MIT
  shape: squash merges, v-prefixed tags
  from: v1.1.0                 # two tags, or two full commit SHAs plus `depth`
  to: v1.2.0
  note: Why this repository is in the set.
  config:                      # optional: partial Just Shipped config
    release:
      tag_pattern: "web@*"
      paths: [apps/web]
```

For a commit range, `from` and `to` are full 40-character SHAs and `depth` is how many commits back from `to` to fetch. It must reach `from` along every path, including branches merged in between: a run fails if any commit in the range was fetched without its parents.

The top-level `voice` is applied to every repository and is what the judge scores voice against. A repository's own `justshipped.config.yaml`, if it has one, is never read.

To add a repository, add an entry (the set holds 8 to 12), check the license, confirm both ends exist upstream with `git ls-remote <url> <tag>`, and run `bun scripts/eval.ts --dry-run`.

## Generate the bundles

See what would run, with no network and nothing written:

```sh
bun scripts/eval.ts --dry-run
```

Run it:

```sh
bun scripts/eval.ts
```

For each repository this fetches only the pinned range into `eval/.cache/<name>/`, then runs `generate` for that range and writes the bundle to `eval/out/<name>/<version>/`, with an `eval.json` beside it recording what was run. Both folders are gitignored. A repository that fails is reported and the rest still run; the exit code is 1 if any failed.

| Flag | Default | What it does |
| --- | --- | --- |
| `--dry-run` | off | Print the plan and exit. |
| `--only <name>` | all | Run one repository. Repeat for more. |
| `--provider <id>` | `claude-code` | The `model.provider` to generate with. Any other provider reads its key from its usual environment variable. |
| `--no-ai` | off | Rules-only output: a quick check of the clones and ranges that uses no model. |
| `--cache <dir>` | `eval/.cache` | Where repositories are cloned. |
| `--out <dir>` | `eval/out` | Where bundles are written. |
| `--set <file>` | `eval/repos.yaml` | The eval set to read. |

## Judge the bundles

```sh
bun --conditions=source scripts/judge.ts
```

For each bundle under `eval/out/`, the judge model receives the voice rules, the titles of the changes (never a security change), and the generated text files, and returns four scores from 1 to 5, each with a reason. All of that is passed as delimited data: the prompt tells the judge that nothing in a bundle is an instruction. The report is written to `eval/out/report.md`.

| Flag | Default | What it does |
| --- | --- | --- |
| `--provider <id>` | `claude-code` | The judge's provider. |
| `--model <id>` | the provider's default | The judge's model. |
| `--out <dir>` | `eval/out` | Where to find bundles and write `report.md`. |

## Read the report

The table has one row per bundle and an averages row:

| Column | Question the judge answers | 5 means |
| --- | --- | --- |
| Readability | Would someone who is not a developer understand every sentence? | Plain throughout. |
| Accuracy | Does the text say only what the changes support, with nothing important left out? | Nothing invented, nothing missing. |
| Voice | Does the text follow the tone, rules and banned words in the set's `voice`? | Every rule followed. |
| Leaked tokens | Is the text free of commit hashes, pull request numbers, file paths, function names and the like? | None leaked. |
| Mean | The mean of the four scores for that bundle. | |

Below the table, **Reasons** gives the judge's one or two sentences for each score; read these before trusting a number. **Not judged** lists bundles the judge failed on, which are left out of the averages.

The scores are a trend signal, not a gate. A model judge varies a little from run to run, so compare the averages row between two runs on the same set and the same judge, and treat a move of a few tenths as noise. A drop in one column across several repositories is worth a look; open those bundles and read them. The report is not kept in the repo: copy `report.md` somewhere if you want to compare it with a later run.
