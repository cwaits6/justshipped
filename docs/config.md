# Config reference

The config file is `justshipped.config.yaml` at the root of the repository, or the file named by `--config`. It is optional, and so is every key in it: with no file, values are inferred from the repository (the app name from `package.json` or the folder, the release tool from its own config files, the forge from the `origin` remote). `justshipped init` writes the inferred values out as a file to edit.

A complete example for the invented habit tracker Pebble is in [`examples/pebble/justshipped.config.yaml`](../examples/pebble/justshipped.config.yaml). A short one:

```yaml
app:
  name: Pebble
  site: https://pebble.example.com
voice:
  tone: Warm and plain. Short sentences.
outputs:
  social: { channels: [bluesky] }
  email: true
```

The tables below are written by `bun run gen:schemas` from the config's JSON Schema ([`packages/sdk/schemas/config.schema.json`](../packages/sdk/schemas/config.schema.json)); `bun run check:schemas` fails when they are stale. Do not edit them by hand. The text around them is written by hand. Point your editor at the schema file to get completion and checking while you type.

`justshipped doctor` reports a config that is not valid, with the path of each problem.

## `app`

Who the notes are about and who reads them.

<!-- generated:app:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `app` | object | | |
| `app.name` | string | | not empty |
| `app.site` | string | | a URL |
| `app.audience` | string | | |
| `app.description` | string | | |
| `app.audiences` | list of string | `["public","internal"]` | not empty; at least 1 |
| `app.areas` | map of string to object | `{}` | |
<!-- generated:app:end -->

- `name` appears in headings, feed titles and image fields. Inferred from the repository when unset.
- `site` is the link used in feeds and `whats-new.json`.
- `audience` is one or two sentences describing the readers. It goes to the writing model as part of the voice.
- When `audience` is unset or empty, this sentence is used: "People who use this app. Not developers. Use plain words and short sentences." `justshipped init` leaves it empty for you to fill in, and `doctor` warns while it is.
- `description` is what the app is, in a sentence or two (at most 600 characters). Inferred from the first paragraph of the README, cut at 300 characters, when unset. It is background, kept apart from `audience`: the writing and sorting models get it as data about the app with a note not to quote it or reuse it as a tagline, and the [claim check](outputs.md#sentences-to-check) treats it as a known fact, so a sentence that restates it is not flagged. It is never taken as who the notes are for. A config written before this key existed may hold the description in `audience`; it keeps working as it is, and `doctor` suggests moving it.
- `audiences` are the groups a change can be sorted into. Only `public` changes reach the notes; add your own (for example `admins`) to sort changes further in the studio.
- `areas` names the parts of your app, by a short id of lowercase letters, digits, `-` and `_` (at most 40). Each area has optional `paths` (globs; a folder also matches what is inside it), `labels`, and a `name` people read. An item touches an area when one of its changes changes a matching path or carries one of its labels; with a model, grouping may add an area too, but only one listed here. Each item records its areas in `release.json` (`items[].areas`) and `whats-new.json`, so the [What's new widget](site.md#show-each-person-their-news) can show each person the news about what they use. An area may also list `events`: analytics event names whose use shows the area is used. `justshipped engagement` counts them in the weeks before and after a release (adoption, see `outputs.learn_from_engagement`); an area with no `events` has no adoption numbers. An area may also list `roles`: the kinds of people who use it (`coach`), as ids like area ids. Each item in `whats-new.json` carries the roles of the areas it touches, so the widget can [put a person's news first by role](site.md#by-role); none by default.

```yaml
app:
  areas:
    streaks: { name: Streaks, paths: ["app/streaks/**"] }
    reminders: { name: Reminders, paths: [app/reminders], labels: ["area:reminders"] }
    billing: { name: Billing, labels: ["area:billing"], events: [upgrade_completed] }
```

## `voice`

How the text should sound. Only used when a model writes.

<!-- generated:voice:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `voice` | object | | |
| `voice.tone` | string | | |
| `voice.rules` | list of string | `[]` | |
| `voice.banned_words` | list of string | `[]` | |
| `voice.glossary` | map of string to list of string | `{}` | |
| `voice.examples` | list of string | `[]` | |
| `voice.profile` | string | | not empty |
| `voice.learn_min_edits` | integer | `5` | 1 to 1000 |
| `voice.languages` | map of string to object | | |
<!-- generated:voice:end -->

- `tone` and `rules` are plain sentences handed to the model.
- `banned_words` must not appear in any output. Text that uses one is sent back to the model to rewrite.
- `glossary` maps a preferred term to the alternatives that must not be used: `check-in: [log, entry]` means "say check-in, never log or entry".
- `examples` are paths, relative to the repository and inside it, to past notes you like. They are shown to the model as the style to match, up to a total length cap.
- `profile` is the path, relative to the repository and inside it, of your voice profile: a Markdown file ending in `.md`, outside `.git`, and not the config file. Default: `justshipped.voice.md` beside the config file. See below.
- `languages` adds checks for each language after the first, by language tag: `languages.fr.banned_words` and `languages.fr.glossary` apply to the French text beside `banned_words` and `glossary` above (a `glossary` term set for the language wins). See [Languages](outputs.md#languages).

### Learning your voice

The voice profile is a short Markdown file of notes on how you write: tone, words you use and avoid, length and structure. You can write it yourself, or let Just Shipped learn it from the edits you made to past notes. Each time a model writes (the text, and the designs of the images), the profile goes into the prompt after the settings above. With no file, nothing changes.

```sh
justshipped voice learn                  # print a proposed profile, save nothing
justshipped voice learn --write          # save it to the profile's path
justshipped voice learn --since 1.4.0    # learn only from bundles made since 1.4.0
justshipped voice learn --min-edits 3    # learn from as few as 3 edits, this run only
```

`voice learn` reads every bundle of this app under `bundle_dir`, takes each edit you made to a Markdown or text file together with the text the tool wrote before it, and sends them to the configured write model in one call, counted against `model.max_tokens`. It prints the proposal, and saves it only with `--write`; the studio's Settings → Voice does the same with **Learn from my edits** and saves only when you choose **Save**. With `--no-ai`, or with no model set up, it says so and does nothing. A rewrite the studio's model made for you is not learned from, and neither is an edit that repeats a security or embargoed change's title or link, or holds anything shaped like a credential.

A rule drawn from one or two edits is a guess, so `voice learn` needs `voice.learn_min_edits` edits (default 5; `--min-edits <n>` for one run). Below that it says there are too few edits to learn from yet and how many it has, sends nothing to the model and saves nothing; the studio shows the same as a warning. The count is of the edits it could send, before the size cap; withheld edits do not count. A word or phrase to avoid that is the app's name (`app.name`) or appears, as whole words in any case, in the title of an item of the bundles it read (a person's rename included) is dropped from the proposal, since it is likely the name of one of the app's features; the summary says how many were dropped. The titles are only compared with the reply: they are not sent to the model.

An edit's "before" text is kept in `release.json` beside the edit (`overrides[].generated`). An edit saved in the studio records the text it replaced at once. An edit made in any other editor (or kept from an older version of Just Shipped) records it the next time `generate` runs, as what the tool writes for that file in that run; until then it is skipped.

The profile is checked each time it is read and before it is saved: at most 4 KB, no links, nothing shaped like a credential, and a path inside the repository through no symlink. A profile that fails is not used, with a warning. It is saved only to a `.md` file that is not the config file and not under `.git`.

## `brand`

The look of generated images. Unset values fall back to a dark default.

<!-- generated:brand:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `brand` | object | | |
| `brand.colors` | object | | |
| `brand.colors.primary` | string | | matches `^#(?:[0-9a-fA-F]{3}\|[0-9a-fA-F]{6})$` |
| `brand.colors.accent` | string | | matches `^#(?:[0-9a-fA-F]{3}\|[0-9a-fA-F]{6})$` |
| `brand.colors.ink` | string | | matches `^#(?:[0-9a-fA-F]{3}\|[0-9a-fA-F]{6})$` |
| `brand.colors.paper` | string | | matches `^#(?:[0-9a-fA-F]{3}\|[0-9a-fA-F]{6})$` |
| `brand.fonts` | object | | |
| `brand.fonts.heading` | object | | |
| `brand.fonts.heading.file` | string | | required |
| `brand.fonts.heading.name` | string | | required |
| `brand.fonts.body` | object | | |
| `brand.fonts.body.file` | string | | required |
| `brand.fonts.body.name` | string | | required |
| `brand.fonts.fallback` | list of object | | |
| `brand.fonts.fallback[].file` | string | | required |
| `brand.fonts.fallback[].name` | string | | required |
| `brand.logo` | string | | |
<!-- generated:brand:end -->

- `colors.ink` is the background, `colors.paper` the text, `colors.accent` the highlight. `colors.primary` stands in for `accent` when `accent` is unset.
- `fonts.heading` and `fonts.body` each name a font file (`file`, a TTF or OTF path inside the repository) and the family `name` templates use.
- `fonts.fallback` lists more fonts (TTF, OTF or WOFF, inside the repository), tried in order for characters the others lack, such as another script's for a translated image. A character no font has draws as the missing glyph, and the run warns with its code point.
- `logo` is an image path inside the repository. A square logo is drawn beside the app's name. A wide one (about 1.6 times wider than tall or more) is taken as a wordmark: it is drawn at its own proportions and the name is left out, since the logo already spells it. Pick the version made for the `colors.ink` background, such as `logo.svg` rather than `logo-dark.svg` on a light one.

After changing any of these, `justshipped render` draws the images of an existing bundle again.

### Finding the brand in the repository

`justshipped brand` looks through the repository for the app's own logo, colors and fonts and prints each value with the file it came from. `justshipped init` fills `brand` the same way, and the studio's **Find my brand** in Settings → Brand shows the same values to pick from.

```sh
justshipped brand                  # print what was found, and where
justshipped brand --write          # save it under brand in the config
justshipped brand --write --force  # also replace values already set
justshipped brand --json           # what was found, as JSON
```

`--write` keeps every value the config already sets unless `--force` is given, keeps the comments already in a YAML config, and puts a comment naming the source above each value it writes. With no config file it creates `justshipped.config.yaml`.

Where it looks:

| Value | Places |
| --- | --- |
| `logo` | Files named `logo*`, `wordmark*`, `mark*` or `icon*` (SVG and PNG first) in `brand/`, `assets/`, `public/`, `static/`, `docs/`, `.github/` and similar folders; the first local image at the top of the README; the largest icon of a web manifest; favicons and Apple touch icons; the largest icon of an iOS `AppIcon.appiconset`; the largest Android `ic_launcher`. |
| `colors.primary`, `colors.accent` | CSS, Sass and Less variables such as `--brand`, `--primary`, `--accent` (light theme first); `primary`, `brand`, `accent` and `secondary` in a Tailwind config; a web manifest's `theme_color`; `<meta name="theme-color">`; an iOS `AccentColor.colorset`; Android `colorPrimary` and `colorAccent` or `colorSecondary`. Grays are not taken as a brand color. |
| `colors.ink`, `colors.paper` | `--background` and `--foreground` style variables and a web manifest's `background_color`. They are chosen so text on the background meets WCAG AA contrast. When only a primary color is found, both are derived from it, and the output says so. |
| `fonts.heading`, `fonts.body` | The families used on headings and on the page in CSS, `--font-heading` and `--font-sans` style variables, and Tailwind's `fontFamily`, matched to a local TTF, OTF or WOFF file through `@font-face` or the file name. Images cannot use WOFF2 or a web font: when that is all there is, the family is reported with a note that a TTF or OTF file is needed. |

When light and dark versions of one logo sit side by side (`wordmark.svg` and `wordmark-dark.svg`, `logo.png` and `logo-on-dark.png`), the one that shows on the background found for `colors.ink` is picked: an SVG by its own colors, a picture by words such as `dark`, `white` or `on-dark` in its name.

Only local files are read, and nothing is fetched. A Tailwind config is read as text, never imported or run. Dependency, build, cache and vendored folders (`node_modules`, `dist`, `build`, `vendor`, hidden folders other than `.github`, and the like) are skipped, symbolic links are never followed, and the walk stops after a fixed number of folders, files and bytes per file.

## `model`

Which AI provider sorts the changes and writes the text. See [Getting started](getting-started.md#add-a-model).

<!-- generated:model:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `model` | object | | |
| `model.provider` | string | | `anthropic`, `openai`, `google`, `openrouter`, `ollama`, `claude-code`, `codex` |
| `model.classify_model` | string | | |
| `model.write_model` | string | | |
| `model.api_key_env` | string | | matches `^[A-Za-z_][A-Za-z0-9_]*$` |
| `model.base_url` | string or null | | a URL |
| `model.send_diffs` | boolean | `false` | |
| `model.diff_limits` | object | | |
| `model.diff_limits.per_file` | integer | `4000` | more than 0 |
| `model.diff_limits.per_change` | integer | `12000` | more than 0 |
| `model.diff_limits.per_run` | integer | `100000` | more than 0 |
| `model.visible_text` | object | | |
| `model.visible_text.enabled` | boolean | `true` | |
| `model.visible_text.per_change` | integer | `8` | 1 to 50 |
| `model.exclude_paths` | list of string | `[".env*","**/secrets/**"]` | |
| `model.max_tokens` | integer | | more than 0 |
| `model.timeout_ms` | integer | | more than 0 |
| `model.allow_rules_fallback` | boolean | `false` | |
| `model.dry_run` | string | `"estimate"` | `estimate`, `full` |
| `model.max_estimated_cost` | number | | more than 0 |
<!-- generated:model:end -->

- `provider`: with none set, the first of `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY` that is set picks it. With no key either, the run uses rules only and says so once. A provider named here whose key is missing is an error (exit 5); pass `--no-ai` for a rules-only run. `claude-code` runs the Claude Code CLI installed on your computer, on your own subscription, with no key. `codex` does the same with the Codex CLI and your ChatGPT plan. `ollama` talks to `http://localhost:11434` and needs no key.
- `classify_model` and `write_model` override the provider's default model ids for sorting and for writing.
- `api_key_env` is the **name** of the environment variable holding the key, never the key itself.
- `base_url` points `openai` at any endpoint that serves the OpenAI Responses API, or `ollama` at another host.
- `send_diffs` sends what each change actually did to the model, so a pull request with a thin title and no description is still described correctly. Off by default: only titles, bodies and paths are sent. When it is on, each commit, and each pull or merge request through the commits it covers, gets a compact diff read from the local repository: a count of changed lines per file, then the lines it removed and added under each hunk's line numbers (no surrounding context, and not the enclosing function's name git would add), files in path order. Git reads each commit's whole patch on your machine; only the files the change lists in its paths go into the diff sent to the model. The diff goes to the classify and group prompts only, inside their data blocks as untrusted text like the rest; the writing prompts never get it, they get the classification and grouping the model made from it. A change from a source with no commits behind it (a ticket, an `exec` source's change) has no diff. See [Security](security.md#what-is-sent-to-a-model) for what is never sent.
- `diff_limits` caps what `send_diffs` sends, in bytes of diff text: `per_file` for one file of one change, `per_change` for all of a change's files, and `per_run` for every change together. A cut is made at a hunk boundary and marked in the text (`[cut: 3 more hunk(s) not sent]`); a change that does not fit at all is sent without a diff, with a warning. `release.json` records for each change whether its diff was sent, its size in bytes, and whether it was cut (`"diff": { "sent": true, "bytes": 812, "cut": false }`), never the diff.
- Cost: a token is about 4 bytes of diff text, and each diff is sent twice (classify, then group). A small release of ten changes with short diffs adds a few thousand input tokens; at the default caps the most a run can add is about 50,000 input tokens (2 × 100,000 bytes), on the classify model. The per-stage token counts the run prints include it, and `max_tokens` still caps the run.
- `visible_text` points the writer at what a user sees. With `send_diffs` on, each change's diff also yields a short `visible` list, pulled by fixed rules with no model call: text between tags and in props a user reads (`<button>Create habit</button>`, `placeholder="Habit name"`, `aria-label`, `title`, `alt` and the like), strings a locale file adds (`locales/`, `i18n/`, `.strings`, `.po`), routes (`href="/habits/new"`, `path: "/streaks"`, `app.get("/habits")`, a new page file in a `pages/`, `app/` or `routes/` folder at the top of the repository or directly under `src/`; in `app/` only a `page` file, and never a test, a story, or a file in `components/`, `lib/` or a folder starting with `_`), and keys a file named like `settings` or `preferences` adds. Only added lines of the hunks the diff sent are read, each cut to 400 characters first; a string the same file's removed lines also had is left out as unchanged. Each entry is one line of at most 80 characters with control and direction characters removed; a link and anything shaped like a credential are dropped. The list goes in the item-writing prompt, beside the change's title and body, inside the data block: the writer uses it to name things exactly as the app shows them, and never as instructions. The other writing prompts write from the items and do not get it. It is never built for a security, embargoed, skipped or excluded change, nor for a pull request that covers one, and it is never written to the bundle. Its bytes (the list's JSON) count against `diff_limits`: it must fit in what `per_change` (and what is left of `per_run`) leaves after the change's diff, entries are dropped from the end until it does, and what it keeps comes out of `per_run`. A change sent without a diff gets no list.
  - `enabled` (default `true`): `false` builds no list, and the writing prompts are then exactly what they are with `send_diffs` off. With `send_diffs` off it does nothing: no diff is read, so no list is built and no prompt changes.
  - `per_change` (default `8`, 1 to 50): the most entries kept for one change, in file order.
- `dry_run` is what `generate --dry-run` does with a model. `estimate` (the default) calls the model for the classify and group stages only, prints the table, and prints an estimate for the rest: input tokens per stage and a cost range, counted on your machine from the prompts a real run would send (about 4 bytes per token; nothing is sent). `full` makes every call a real run would and throws the text away, so it costs a real run. `--dry-run=estimate` and `--dry-run=full` choose for one run. Without a model a dry run calls nothing either way. See [What does a run cost?](faq.md).
- `max_estimated_cost` refuses a run whose estimate is over this many US dollars: `max_estimated_cost: 0.5`. Off unless set. The estimate is made after classify and group, and a real run, or a full dry run, stops with exit 5 before any write call when its high end is over the limit; nothing is written. The default dry run exits 0 and says a real run would be refused. A model with no known price (the subscription CLIs, `openrouter`, `ollama`, your own model id) cannot be checked: the run goes ahead and warns once, unless a priced voice-over alone is over the limit, which still stops it. `--max-estimated-cost <usd>` sets it for one run. It applies to `generate`, `preview` and `ship`. Only a run with a model is held to it. A priced voice-over (`outputs.video.voice_over`) counts toward it in such a run, but a run without a model (`--no-ai`, or no key) still makes the voice-over and is not checked; when a voice-over is part of an estimate over the limit, the error says so. With an [`apps:`](#apps) list the limit holds each app's run on its own, and an app may set its own.
- `max_tokens` is the token budget of one run, shared by every stage. It is checked before each model call, not inside one, so the call that crosses it still finishes and the run's total can end a little above it. Once it is reached, the remaining stages run by rules with a warning. Reaching the cap is your own setting, not a failure: the run still exits 0.
- `timeout_ms` is how long one call to an agent CLI provider (`claude-code`, `codex`) may take before it counts as timed out. The default is 180000 (three minutes). The keyed providers and `ollama` do not read it.
- `allow_rules_fallback`: see below.
- `justshipped doctor` checks an agent CLI provider without running a prompt: `claude-code` with `claude auth status` and `codex` with `codex login status`, each call given 10 seconds. A CLI that is not installed, or installed and signed out, fails the `model` check (exit 3). When the CLI does not tell, the check warns that it could not check. Nothing the CLI prints is shown. A wrong `write_model` or `classify_model` is not caught there: the first run says so.

`justshipped init` asks what writes the text and writes this block for the answer (`--model <name>`; `rules`, the default, adds none and keeps a block that is already there). When no key is set and no provider is named, `init` and `doctor` look for the Claude Code and Codex CLIs on `PATH`, outside CI, and say how to use one that is installed: `model: { provider: claude-code }` or `model: { provider: codex }`. `init` leaves that block in the config as a comment.

### When the model fails

A model that is set up (`model.provider`, or a provider picked from a key that is set) and then fails is an error, not a quiet switch to rules:

- The run stops with **exit 5** and prints why, for example `HTTP 401` with the provider's message, `"claude" timed out after 180 s`, or `Could not start "claude": ENOENT`. Keys, tokens and the values of the variables your `*_env` settings name are removed from that message first.
- **Nothing is written.** A bundle that is already there is left exactly as it was: no file is rewritten and none is removed, `post.md` included. `--dry-run` fails the same way.
- After the first timeout, or a CLI that could not be started, the model is not called again in that run, so a hung CLI costs one `timeout_ms`, not one per stage.
- This covers the stages that decide or write public text: sorting, grouping, writing and rewriting (translations, the support memo and developer notes included). A failure in art direction, the claim check or docs updates alone changes no public text, so it stays a warning with its cause.

To have the run go on and write by rules instead, pass `--allow-rules-fallback` to `generate`, `preview` or `ship`, or set it for every run:

```yaml
model:
  provider: claude-code
  timeout_ms: 60000            # one call may take a minute
  allow_rules_fallback: true   # write by rules when the model fails
```

With the fallback on:

- A file an earlier run wrote with the model **keeps that text**. Only a file that has no such text yet is written by rules, and the run names each one (`Written by rules (the model call failed): ...`, `Kept the existing text of ...`). Nothing is removed on such a run. The one exception: when a change the earlier bundle showed has since become a security, embargoed or excluded one, no earlier text is kept, the rules write every file, and files the release no longer has are removed as on any other run.
- `release.json` lists the rules-written files under `model.rulesWritten`. While it is there, `justshipped check` and the preview comment show the `written-without-model` warning, and the preview comment says at its top that rules wrote the text and why. Run `generate` again once the model works to have them written by it.
- `release.json` also records who wrote each text file, `writtenBy`: `ai` or `rules` (a failed call with the fallback on, or the token cap). `justshipped check` and the studio's "Is it ready?" list name the files written by rules while a model is set up (`written-without-model`). `justshipped generate --retry-fallbacks` (the studio's **Try the model again**, the MCP `generate` tool's `retry_fallbacks`) then calls the model only for those files and keeps every other file as it is; with none, it says there is nothing to retry and calls nothing. It cannot be combined with `--fresh` or `--no-ai`. A file a person edited is never retried.
- `release.json`'s classification and items are the failed run's own, so on such a run they can differ from the kept text.

With no model set up (`--no-ai`, or no key and no `model.provider`), rules-only output is the normal result and the run exits 0, as before.

## `release`

How versions and ranges are found.

<!-- generated:release:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `release` | object | | |
| `release.tag_pattern` | string | | |
| `release.paths` | list of string | `[]` | |
| `release.docs_paths` | list of string | `[]` | not empty |
| `release.version_source` | string | | `tag`, `package_json`, `build_number`, `date` |
| `release.tool` | string | | `release-please`, `changesets`, `semantic-release`, `none` |
| `release.prerelease` | object | | |
| `release.prerelease.social` | boolean | `false` | |
| `release.prerelease.store` | boolean | `false` | |
| `release.untagged` | object | | |
| `release.untagged.mode` | string | `"marker"` | `marker`, `bundle`, `explicit` |
| `release.untagged.marker_ref` | string | `"justshipped/{app}/last"` | |
| `release.untagged.version_format` | string | `"YYYY.MM.DD"` | |
| `release.infer_version` | object | | |
| `release.infer_version.enabled` | boolean | `true` | |
| `release.infer_version.first` | string | `"1.0.0"` | |
| `release.infer_version.without_feat_or_fix` | string | `"patch"` | `patch`, `stop` |
<!-- generated:release:end -->

- `tag_pattern` picks this app's tags in a monorepo, such as `web@*` or `api/v*`. By default both `v1.2.3` and `1.2.3` are release tags.
- `paths` limits the release to changes touching these folders or globs.
- `version_source` says where the version comes from when the end of the range has no release tag: `package_json` reads `version` from `package.json`, `date` formats the commit date, and `build_number` treats tags as build numbers.
- `tool` is the release tool that opens your release pull request. Inferred when unset.
- `prerelease.social` and `prerelease.store` turn those outputs on for pre-release versions, which skip them by default.
- `docs_paths` lists folders or globs (`app/settings/**`) whose changes usually need your docs updated. When a listed item touches one and no file under `docs/` changed in the release, [`justshipped check`](release-flow.md#is-it-ready) says the docs may need an update. [Docs updates](outputs.md#docs-updates) also search the docs for their folder and file names when an item's changes touch one.
- `untagged` is for continuous deployment with no tags. `mode: marker` starts each release where the last run ended, kept in the git ref `marker_ref` (`{app}` is replaced by the app name); `bundle` starts after the newest bundle on disk; `explicit` requires `--from`. `version_format` builds the version from the commit date.
- `infer_version` is how `preview` works out the version of a `release:preview` label or semantic-release pull request when no `--version` is passed: from the conventional commits since the last stable release tag (a breaking change raises the major, or the minor below 1.0.0; a `feat` the minor; a `fix` the patch). It only names the preview's bundle branch, folder and comment: nothing is tagged or bumped, and `ship`, `publish` and `generate` never work a version out. Every case, including no tag and a shallow checkout, is in [A preview's version from its commits](release-flow.md#a-previews-version-from-its-commits).
  - `infer_version.enabled: false` makes such a preview stop and ask for `--version`, as before. `preview --no-infer-version` does the same for one run.
  - `infer_version.first` (default `1.0.0`) is the version when no release tag is reachable. A plain version such as `0.1.0`.
  - `infer_version.without_feat_or_fix` is what a range with commits but no `feat`, `fix` or breaking change does: `patch` (the default) takes the next patch, `stop` makes no preview and asks for `--version`.

  ```yaml
  release:
    infer_version: { first: 0.1.0, without_feat_or_fix: stop }
  ```

See [Release flow](release-flow.md).

## `sources`

Where changes are collected from. Each entry names a `plugin` and carries that plugin's own settings.

<!-- generated:sources:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `sources` | list of object | `[{"plugin":"git"}]` | plus the plugin's own settings |
| `sources[].plugin` | string | | required; not empty |
| `sources[].id` | string | | not empty |
<!-- generated:sources:end -->

First-party sources: `git`, `github`, `gitlab`, `gitea` (also Forgejo), `linear`, `jira`, `shortcut`, `sentry`, `posthog` (feature usage, see below), and `exec` for a program of your own. With no `sources`, git is used, plus the forge of the `origin` remote when its token is set. `justshipped plugins` lists every plugin and checks the settings of the configured ones.

`justshipped init` writes the forge source into the config when the `origin` remote is on github.com, gitlab.com or codeberg.org, and says which variable its token is read from (`GITHUB_TOKEN`, `GITLAB_TOKEN`, `GITEA_TOKEN`). For any other host it asks, or takes `--forge`, and never guesses the forge from the host's name. See [What `init` asks](getting-started.md#what-init-asks).

```yaml
sources:
  - plugin: git
  - plugin: github # the repository comes from the origin remote
  - plugin: linear
    team: PEB
```

### Release note section

The person who built a change often knows best how to describe it to the app's users. A named section of the pull or merge request body is their note for that change. It works the same for `github`, `gitlab` and `gitea` (Forgejo included), with no setting on the source:

```markdown
## Release note

Pebble now reminds you in the evening before a streak would break.
```

- **Where it is read.** A Markdown heading of any level (`## Release note`, `#### Release notes:`) or a line that is only bold (`**Release note**`, `**Release note:** the text`), whatever the case. A heading's section runs to the next heading of the same or a higher level; a bold line's runs to the next heading, bold line (with or without text after its colon) or `---`. The first section with text wins. Headings in a code block or an HTML comment are not read, and neither are `Release note` lines underlined with `---` (setext headings) or a release-please `BEGIN_COMMIT_OVERRIDE` block.
- **What is kept.** Plain text on one line: HTML comments (the template's hints), tags, images, link targets and Markdown marks are dropped, and it is cut to `max_length`. A section left empty, or holding only the template's comment, is no note. A note with text shaped like a credential is dropped with a warning that names the change and never the text.
- **What it does.** The note is the starting text of the change's item in every piece. With a model, every writing prompt carries it as data and tells the model it may change the length and tone for the output but must not contradict it. Without a model (`--no-ai`, or no key), the note is the item text in place of the commit subject: its first sentence is the title when it is at most 100 characters, the rest is the summary. A change with a note is listed even when its subject is one a rules-only run would fold ("wip").
- **Several notes in one item.** When an item is grouped from several changes with notes, each note is kept whole, in the order of the item's changes, and the same note twice counts once. The model gets all of them. Rules-only text takes its title from the first note and joins the rest into the summary, cut to `max_length`.
- **Skip words.** A note that is only `none`, `internal`, `n/a` or `skip` (any case, with or without a closing period) keeps the change out of the public notes, and `release.json` records why: `Its author's release note says "none", so it stays out of the public notes.` The embargo and skip labels and a person's own decision come first; the public label and the model come after. A change that is also a security change still counts for the security line.
- **What still wins.** A file you edited is kept as you left it, as it is over any generated text. A person's reclassification of the change beats a skip word: a new audience lifts it, and a new importance alone leaves the change where the skip word put it.
- **Still collected text.** Anyone who can open a pull request can write the note, so it goes only into the data blocks of prompts, never into instructions, a command, a path or a browser step. See [Security](security.md#collected-text-is-untrusted).

`justshipped init --pr-template` writes a pull request template with the section for your host (`.github/pull_request_template.md`, `.gitlab/merge_request_templates/Default.md`, or `.gitea/` and `.forgejo/` when the repository has that folder), using the first of `headings`. A template that is already there is left as it is and the section is printed for you to paste; with `--force` the section is added at the end of that file and nothing else in it changes. A template named `.txt` or with no extension counts as already there; a YAML form (Gitea, Forgejo) is named and left alone, for you to add the field to. The settings are [`rules.author_note`](#rules).

### Tickets

Ticket sources collect nothing on their own. After every source has collected, each one is handed the references the collected changes name, looks up only those tickets (never a listing), and adds each as a change linked to the changes that named it. A ticket linked to a security, embargoed or excluded change is hidden with it. Ticket text is untrusted, like a commit message: it reaches a model only inside a data block.

| Source | References | Settings |
| --- | --- | --- |
| `linear` | `PEB-123` for the `team` keys | `team`, `token_env` (`LINEAR_API_KEY`) |
| `jira` | `PEB-123` for the `project` keys | `host` (the Jira Cloud site, https only), `project` (key or list), `email_env` (`JIRA_EMAIL`), `token_env` (`JIRA_API_TOKEN`), `max_tickets` (50) |
| `shortcut` | `sc-123`, `[sc-123]`, and `app.shortcut.com/<workspace>/story/123` links | `token_env` (`SHORTCUT_API_TOKEN`), `workspace` (only this workspace's links count), `max_tickets` (50) |
| `github` | `#123`, `fixes #123`, `owner/repo#123` that are issues, not pull requests | `issue_repos` (other repositories whose issues may be named; `repo` is always included), `max_tickets` (50) |
| `sentry` | short ids of the `projects` (`PEBBLE-1Z`) and issue links on the host (`https://pebble-example.sentry.io/issues/4501/`, `/organizations/<org>/issues/4501/`) | `org`, `projects` (slug or list), `host` (`https://sentry.io`; a region such as `https://de.sentry.io` or your own, https only), `token_env` (`SENTRY_AUTH_TOKEN`, scope `event:read`), `min_users` (10), `max_tickets` (50) |

```yaml
sources:
  - plugin: git
  - plugin: github
    issue_repos: [example/pebble-docs]
  - plugin: jira
    host: https://pebble-example.atlassian.net # an invented site
    project: [PEB, WEB]
  - plugin: shortcut
    workspace: pebble
  - plugin: sentry
    org: pebble-example # an invented organization
    projects: pebble
```

- Jira, Shortcut, GitHub issue and Sentry lookups are read-only `GET` requests, at most `max_tickets` per source in a run; references past the cap are skipped with a warning.
- With a token (or, for Jira, the email) unset, the source warns once, naming the variable, and the run goes on without its tickets.
- A key two trackers claim, such as a Linear team and a Jira project both called `PEB` (or a Jira project `SC` beside Shortcut), is ambiguous: the run warns and looks its references up in neither.
- Sentry adds counts only: how many people an issue reached and how many times it happened, its first and last day seen, and its level. It never reads the issue's title, message, culprit, stack, tags or user data, which can hold personal data; the ticket's title is a fixed phrase such as `Crash report PEBBLE-1Z`. An issue that reached at least `min_users` people gets an `impact` on its change; the writer may then mention it, rounded ("a crash that hit about 1,200 people"), and claim checks accept those numbers: a count of people only from the people count, a count of crashes or times only from the event count, and "hundreds", "thousands" or "millions" only for a count in that range. Under `min_users` the issue is still linked, with no impact, and it is never mentioned.
- Sentry is optional: when a lookup fails (an HTTP error, a redirect to another region, an unexpected reply), the run warns once with the status and `host` and goes on without those issues' impact.
- A number a change itself names as its pull request (`(#12)` in a squash subject) is not looked up as an issue, and one that turns out to be a pull request is skipped.
- With [`outputs.requesters`](outputs.md#tell-the-people-who-asked) on, `linear`, `jira` and `github` also report who asked for each ticket (Linear's customer requests, the Jira reporter, the GitHub issue's author and the people who reacted to it). With it off, none of that is asked for.

### Feature usage

With `rules.features` and an analytics source, an item touching a much-used feature ranks above one few people use. Each feature names the analytics events that count its use and the paths (globs or folders) or labels of the changes that touch it; nothing is guessed from commit messages or ticket text.

```yaml
sources:
  - plugin: git
  - plugin: posthog
    host: https://eu.posthog.com # default https://us.posthog.com; any https host for self-hosted
    project_id: 4242
rules:
  features:
    - name: streak-levels
      paths: [src/streaks]
      events: [streak_level_up]
    - name: reminders
      labels: [area:reminders]
      events: [reminder_snoozed, reminder_sent]
```

| `posthog` setting | Default | |
| --- | --- | --- |
| `host` | `https://us.posthog.com` | https only, no path. The key is sent here. |
| `project_id` | | required: the project's number |
| `token_env` | `POSTHOG_PERSONAL_API_KEY` | a personal API key with the Query Read scope |
| `max_queries` | 20 | the most events counted in a run, one query each |

- **Counts only.** For each event of a feature some item touches, one read-only query asks how many times it happened and for how many distinct people, over the time from the previous release's commit to this one's (the 30 days before it for a first release). No person, property, session, URL or event data is asked for or kept. The query text is fixed; event names and dates are passed as query values.
- **How it ranks.** An item's usage is the sum over the features it touches. Items of equal importance are ordered by usage (people, then events). An item whose people count is at least half the release's highest is raised one importance step (up to 5). Usage never lowers an item, since a new feature has no use yet, and never changes an item whose importance a person or a label decided. Each item's counts, features, window and the reason it was or was not raised are recorded in `release.json` (`items[].usage`).
- The writing model sees an item's two numbers beside it, rounded, to judge what matters most, and is told not to quote them: they are your own analytics, which you may not want public, so the claim check does not accept them either.
- With the key unset, the source warns once and the run goes on without usage. A failed query warns and the items are ranked without it. Redirects are not followed.

## `rules`

How changes are sorted before, or without, a model. The order is: a person's overrides, labels, these rules, then the model.

<!-- generated:rules:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `rules` | object | | |
| `rules.internal_commit_types` | list of string | `["chore","ci","test","docs","build","refactor","style"]` | |
| `rules.internal_paths` | list of string | `[]` | |
| `rules.internal_authors` | list of string | `["renovate[bot]","dependabot[bot]"]` | |
| `rules.labels` | object | | |
| `rules.labels.public` | string | `"release:public"` | |
| `rules.labels.skip` | string | `"release:skip"` | |
| `rules.labels.embargo` | string | `"release:embargo"` | |
| `rules.labels.security` | string | `"security"` | |
| `rules.security` | object | | |
| `rules.security.paths` | list of string | `[]` | |
| `rules.security.line` | string | `"Security improvements."` | |
| `rules.min_public_importance` | integer | `2` | 1 to 5 |
| `rules.features` | list of object | `[]` | |
| `rules.features[].name` | string | | required; not empty |
| `rules.features[].paths` | list of string | `[]` | not empty |
| `rules.features[].labels` | list of string | `[]` | not empty |
| `rules.features[].events` | list of string | | required; matches `^[A-Za-z0-9_$][A-Za-z0-9 _$.:/-]{0,199}$`; at least 1 |
| `rules.generic_line` | string | `"Bug fixes and performance improvements."` | |
| `rules.lines` | map of string to object | | |
| `rules.author_note` | object | | |
| `rules.author_note.enabled` | boolean | `true` | |
| `rules.author_note.headings` | list of string | `["Release note","Release notes"]` | not empty; at least 1 |
| `rules.author_note.skip_words` | list of string | `["none","internal","n/a","skip"]` | not empty |
| `rules.author_note.skip_as` | string | `"internal"` | `internal`, `excluded` |
| `rules.author_note.max_length` | integer | `600` | 50 to 4000 |
<!-- generated:rules:end -->

- `internal_commit_types`, `internal_paths` and `internal_authors` mark a change as internal, so it stays out of the notes.
- `labels` are the pull request labels that force a decision: `public`, `skip` (excluded), `embargo` (held back from every output until the label is removed) and `security`.
- `security.paths` marks changes touching those paths as security changes. Every security change is folded into `security.line`, and its details never reach the writing model.
- `min_public_importance`: a public change the model rates below this is folded into `generic_line` instead of being listed.
- `lines` gives the generic and security lines of each language after the first, by language tag: `lines.fr.generic` and `lines.fr.security`. A language with no `security` keeps `security.line` word for word: the model never writes a security line. A language with no `generic` has `generic_line` translated by the model.
- `author_note` reads the release note an author wrote in a pull or merge request (see [Release note section](#release-note-section)):
  - `enabled` (default `true`): `false` reads no body for a note, and nothing else changes.
  - `headings` (default `Release note`, `Release notes`): the names of the section. Compared as plain text, whatever the case and the spacing.
  - `skip_words` (default `none`, `internal`, `n/a`, `skip`): a note that is only one of these words keeps the change out of the public notes. `[]` turns that off, so "none" is then read as a note like any other.
  - `skip_as` (default `internal`): what a skip word does. `internal` makes the change internal: out of the public notes and the developer notes, still in the support memo. `excluded` keeps it out of every output, like the skip label.
  - `max_length` (default `600`, 50 to 4000): the most characters of one note that are kept. A longer note is cut at a word and the run warns, naming the change.

## `outputs`

Which files a bundle holds. See [Outputs](outputs.md) for each file.

<!-- generated:outputs:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `outputs` | object | | |
| `outputs.bundle_dir` | string | `"releases"` | |
| `outputs.languages` | list of string | `["en"]` | matches `^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$`; at least 1 |
| `outputs.changelog_template` | string | | |
| `outputs.post` | object | | |
| `outputs.post.enabled` | boolean | `true` | |
| `outputs.post.min_importance` | integer | `4` | 1 to 5 |
| `outputs.social` | object | | |
| `outputs.social.channels` | list of string | `[]` | |
| `outputs.social.image_templates` | list of string | `[]` | |
| `outputs.social.threads` | map of string to string | `{}` | |
| `outputs.social.thread_max_items` | integer | `5` | 2 to 10 |
| `outputs.store` | object | | |
| `outputs.store.app_store` | boolean | `false` | |
| `outputs.store.play` | boolean | `false` | |
| `outputs.store.locales` | map of string to object | | |
| `outputs.feed` | object | | |
| `outputs.feed.json` | boolean | `false` | |
| `outputs.feed.rss` | boolean | `false` | |
| `outputs.email` | boolean | `false` | |
| `outputs.trim_over_limit` | integer | `20` | 0 to 1000 |
| `outputs.chat` | object | | |
| `outputs.chat.slack` | boolean | `false` | |
| `outputs.chat.discord` | boolean | `false` | |
| `outputs.launch` | object | | |
| `outputs.launch.channels` | list of string | `[]` | `product-hunt`, `hacker-news`, `reddit` |
| `outputs.launch.min_importance` | integer | `4` | 1 to 5 |
| `outputs.site` | object | | |
| `outputs.site.url` | string | | a URL |
| `outputs.site.base_path` | string | | matches `^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/)*$` |
| `outputs.site.support` | boolean | `false` | |
| `outputs.site.from_releases` | boolean | `false` | |
| `outputs.site.releases_limit` | integer | `100` | 1 to 500 |
| `outputs.site.search` | object | | |
| `outputs.site.search.enabled` | boolean | `true` | |
| `outputs.site.search.filters` | list of string | `["area","version","month"]` | `area`, `version`, `month` |
| `outputs.kit` | object | | |
| `outputs.kit.out` | string | `"launch-kit"` | not empty |
| `outputs.kit.internal` | boolean | `false` | |
| `outputs.kit.pieces` | list of string | `["changelog","post","email","social","store","chat","launch","feed","developer","video","support"]` | `changelog`, `post`, `email`, `social`, `store`, `chat`, `launch`, `feed`, `developer`, `video`, `support`; at least 1 |
| `outputs.keep` | object | | |
| `outputs.keep.mode` | string | `"none"` | `none`, `branch`, `pr` |
| `outputs.keep.branch` | string | `"justshipped/bundles"` | matches `^(?![-./])(?!.*(?:\.\.\|\/\/\|\/\.\|@\{\|\.lock(?:\/\|$)))[A-Za-z0-9._@+/-]+(?<![./])$` |
| `outputs.keep.pr` | object | | |
| `outputs.keep.pr.branch` | string | `"justshipped-bundles/{version}"` | not empty |
| `outputs.keep.pr.base` | string | | not empty |
| `outputs.keep.pr.host` | string | | `github`, `gitlab`, `gitea` |
| `outputs.keep.pr.repo` | string | | not empty |
| `outputs.keep.pr.api_url` | string | | a URL |
| `outputs.keep.pr.token_env` | string | | matches `^[A-Za-z_][A-Za-z0-9_]*$` |
| `outputs.images` | object | | |
| `outputs.images.enabled` | boolean | `true` | |
| `outputs.images.variations` | integer | `3` | 1 to 6 |
| `outputs.images.backdrop` | object | | |
| `outputs.images.backdrop.plugin` | string | | required; not empty |
| `outputs.images.backdrop.settings` | map of string to any | `{}` | |
| `outputs.images.backdrop.max_per_run` | integer | `4` | 1 to 20 |
| `outputs.images.public` | string | `"none"` | `none`, `release`, `site` |
| `outputs.images.alt_text` | boolean | `true` | |
| `outputs.credits` | object | | |
| `outputs.credits.release_body` | boolean | `true` | |
| `outputs.credits.changelog` | boolean | `false` | |
| `outputs.credits.social` | boolean | `false` | |
| `outputs.credits.maintainers_only` | string | `"skip"` | `skip`, `always` |
| `outputs.screenshots` | object | | plus the plugin's own settings |
| `outputs.screenshots.plugin` | string | | required; not empty |
| `outputs.screenshots.id` | string | | not empty |
| `outputs.video` | object | | |
| `outputs.video.enabled` | boolean | `false` | |
| `outputs.video.shapes` | list of string | `["vertical","square"]` | `vertical`, `square`; at least 1 |
| `outputs.video.max_seconds` | integer | `30` | 15 to 60 |
| `outputs.video.plugin` | string | `"ffmpeg"` | not empty |
| `outputs.video.settings` | map of string to any | `{}` | |
| `outputs.video.voice_over` | object | | |
| `outputs.video.voice_over.plugin` | string | | required; not empty |
| `outputs.video.voice_over.settings` | map of string to any | `{}` | |
| `outputs.video.voice_over.max_characters` | integer | `300` | 20 to 2000 |
| `outputs.video.voice_over.format` | string | `"mp3"` | `mp3`, `wav` |
| `outputs.video.voice_over.fit` | string | `"cut"` | `cut`, `lengthen` |
| `outputs.demos` | object | | |
| `outputs.demos.flows` | list of object | `[]` | |
| `outputs.demos.flows[].id` | string | | required; matches `^[a-z0-9][a-z0-9-]{0,39}$` |
| `outputs.demos.flows[].description` | string | | |
| `outputs.demos.flows[].steps` | list of object or object or object or object or object | | required; at least 1 |
| `outputs.demos.from_pull_requests` | boolean | `false` | |
| `outputs.demos.max_per_run` | integer | `3` | 1 to 5 |
| `outputs.demos.max_seconds` | integer | `8` | 3 to 20 |
| `outputs.versions` | object | | |
| `outputs.versions.support` | object | | |
| `outputs.versions.support.enabled` | boolean | `false` | |
| `outputs.versions.developer` | object | | |
| `outputs.versions.developer.enabled` | boolean | `false` | |
| `outputs.requesters` | object | | |
| `outputs.requesters.enabled` | boolean | `false` | |
| `outputs.requesters.comments` | boolean | `true` | |
| `outputs.learn_from_engagement` | boolean | `false` | |
| `outputs.docs` | object | | |
| `outputs.docs.enabled` | boolean | `false` | |
| `outputs.docs.paths` | list of string | `["docs"]` | not empty; at least 1 |
| `outputs.docs.target` | string | | not empty |
| `outputs.docs.max_pages` | integer | `10` | 1 to 50 |
<!-- generated:outputs:end -->

Whether the bundle folder is committed is your choice, and `justshipped init` asks (`--bundles commit`, the default, or `--bundles ignore`, which adds the folder to `.gitignore`). `site`, `roundup`, `voice learn` and `engagement` read earlier bundles from it, so with the folder ignored, or in CI, set `keep.mode` to have bundles for them. See [Keep or ignore the bundle folder](getting-started.md#keep-or-ignore-the-bundle-folder).

- `bundle_dir` is the folder bundles are written under, one sub-folder per version.
- `languages` lists the languages to write, by language tag (`en`, `fr`, `pt-BR`). The first keeps the plain file paths; each other one is translated from it by the model into a folder of its own (`fr/changelog.md`). See [Languages](outputs.md#languages).
- `changelog_template` is a path inside the repository to your own changelog layout.
- `post.enabled` turns the blog post off; `post.min_importance`: it is written only when an item is at least this important.
- `social.channels` lists the platforms to write a post for (`linkedin`, `instagram`, `x`, `bluesky`, `mastodon`, `threads`, `facebook`, `producthunt`), each kept under the platform's length limit. A platform that is not listed gets nothing: no post and no image. A name of your own (lowercase letters, digits, `-` and `_`) is written too, with no length check. `social.image_templates` lists template ids or template file paths; the first is used for every image. A path is a code template (`.tsx`, `.jsx`) or a declarative one (`.template.json`, made in the studio under Settings → Image templates; see [Studio](studio.md#image-templates)).
- `social.threads` maps a channel to `single` (the default for every channel) or `thread`. With `thread`, `social/<channel>.thread.md` is written beside the single post: an opening post, one post per headline item, and a closing post with the link, separated by lines of `---`, each kept under the platform's limit. `social.thread_max_items` (default 5, 2 to 10) is the most items it carries, by importance. A release with fewer than two headline items gets the single post only, and the run says so. A scheduler target that takes a thread for that network sends it as one draft; one that does not sends the single post and says so. See [Alt text, threads and review links](schedulers.md#alt-text-threads-and-review-links).
- `images.enabled` (on by default) makes one image per social post at its platform's size, plus a 1200×630 share image for the blog post and a 1200×600 header for the newsletter when those are made. See [Images](outputs.md#images) for the sizes.
- `images.variations` is how many designs each image is offered in, to pick from in the studio (1 turns this off).
- `images.alt_text` (on by default) writes alt text for every image into its sidecar (the `.json` beside it, field `alt`) when the image is made: social and share images, screenshots and video frames. It is built by rules from the image's own words (app, version, title, summary; for a screenshot, the page), never by a model that reads the image, and kept to 1000 characters. Off, the sidecar holds `alt: ""` and no alt text is sent. A person can edit it in the studio, and the edit is kept. The scheduler targets pass it on within each service's limit.
- `images.public` says where the release's images get a public address, for the targets that take an image only by address (Buffer, the email targets, dev.to, Hashnode, the webhook with `images: url`). `none` (the default): nowhere, so those drafts carry an image only when the target has its own `image_base_url`. `release`: the forge Release target uploads the social, blog and newsletter images as assets of the Release it writes, and the targets after it link those; a draft Release or a repository that is not public has no public address, and the run says so. `site`: `justshipped site` copies them to `releases/<version>/<path>` in the changelog site and targets link them under `outputs.site.url`; the address answers only once the site is deployed, which the run and the launch checklist say. An explicit `image_base_url` on a target always wins. See [Public image addresses](targets.md#public-image-addresses).
- `images.backdrop` turns on a picture painted behind each image's words by an image model plugin (`plugin: openai`), with the plugin's own `settings` (`api_key_env`, `model`, `quality`, `moderation`) and `max_per_run`, the most new pictures one run makes (default 4). Absent, nothing is painted and nothing is sent. Each picture is a paid call. Collected text is never sent to the image provider directly, but the art director's description of each picture may reflect the featured item; it is checked, then sent. See [A picture behind the words](outputs.md#a-picture-behind-the-words).
- `store.app_store` and `store.play` write the stores' "What's New" text (4000 and 500 characters). `store.locales` maps a language to each store's locale code (`fr: { app_store: fr-FR, play: fr-FR }`), which the `app-store` and `play` targets write that language's text to.
- `feed.json` writes `whats-new.json`; `feed.rss` writes `feed.xml`.
- `email` writes a newsletter snippet.
- `trim_over_limit` (default `20`, `0` to turn it off) is how many characters over its hard limit a model's text may still be, after the model's two rewrites, to be trimmed by rule instead of kept over the limit: whole trailing sentences are dropped, or else the text is cut at a word with "…", and a last line of only a link or hashtags is kept. The run says which file it trimmed (`... was 1 character over its limit of 300 after the model's attempts, so it was trimmed by rule at a word boundary.`). A text further over is kept with the checker's warning, as before.
- `chat.slack` and `chat.discord` write announcement copy to paste into a Slack workspace (`chat/slack.md`) and a Discord server (`chat/discord.md`), each in its own formatting. Copy only: nothing is ever posted to either. See [Slack and Discord](outputs.md#slack-and-discord).

The studio's **Settings → What to make** turns each of these on and off: every platform, the blog post, the newsletter, the store text, Slack and Discord, the site feed and images. It writes these same keys, so the command line and CI make the same pieces.
- `keep` says where a shipped bundle stays after `ship`, so the changelog site, roundups, `voice learn`, `engagement` and a second ship of the same version have it to read. See [Keeping bundles](release-flow.md#keeping-bundles).
  - `keep.mode`: `none` (the default) keeps nothing, and the zip on the Release is the only copy. `branch` commits each shipped bundle to a branch of its own, one folder per version. `pr` opens a draft pull request that adds the bundle folder to your default branch. No value commits to the default branch directly.
  - `keep.branch`: the branch `mode: branch` keeps bundles on, default `justshipped/bundles`. A plain branch name; the tool makes the branch and refuses one it did not make, your default branch, and the release's own bundle branch.
  - `keep.pr.branch` (default `justshipped-bundles/{version}`) and `keep.pr.base` (default: the repository's default branch) name the pull request's branches. `keep.pr.host` (`github`, `gitlab`, `gitea`), `keep.pr.repo`, `keep.pr.api_url` (https) and `keep.pr.token_env` (the **name** of the variable holding the token) default to the forge the run is on and its usual token variable.
- `site.from_releases` builds the changelog site from the bundle zips on your forge's Releases as well as the bundles on disk, for a repository that keeps none (the same as `justshipped site --from-releases`). Off by default: the site then fetches nothing. `site.releases_limit` is how many of the newest Releases are looked at (default 100). See [Changelog site](site.md#where-the-bundles-come-from).
- `site.search` puts a search box and filters on each index of the changelog site, run in the reader's browser by the site's own `assets/search.js` over the releases the page lists: nothing fetched, kept or sent, and without JavaScript the page reads as before. `site.search.enabled` (default `true`; `justshipped site --search` / `--no-search` for one build) turns it on or off; `site.search.filters` (default `[area, version, month]`) names the filters shown, in order, and `[]` leaves the search box alone. A filtered view is linkable (`?area=sync&month=2026-10`). See [Search and filters](site.md#search-and-filters).
- `kit` sets the read-only [launch kit page](kit.md) `justshipped kit` builds from one bundle. `kit.out` (default `launch-kit`; `--out` for one run) is the folder it writes, never the changelog site's folder or one inside the bundle folder. `kit.internal` (default `false`; `--internal` / `--no-internal`) shows the pieces under `internal/`, the support memo, marked as for the team only. `kit.pieces` (default every kind; `--pieces`) names the kinds shown: `changelog`, `post`, `email`, `social`, `store`, `chat`, `launch`, `feed`, `developer`, `video` and `support` (only with `internal` on). A release's drafts are not public before it ships: keep the folder where only the team can see it.
- `credits` says where contributors are thanked.
  - `credits.maintainers_only`: `skip` (the default) leaves the Release body's credits line out when everyone it would thank is a known owner or maintainer of the repository; `always` keeps it. Only the `github` source says who is a maintainer; an author whose role is unknown is thanked either way. See [Forge releases](targets.md#forge-releases).
- `screenshots` names an optional screenshot renderer plugin, which needs a browser. Nothing else depends on it.
- `video.voice_over` (off unless set) reads each item a clip shows aloud with a `voice` plugin (`plugin`: a first-party id, such as `kokoro` for a [Kokoro server you run](../plugins/voice-kokoro/README.md), or an npm package name; `settings`: the plugin's own, such as its key by env var name, voice, model, speed) and mixes it under the item's part of each clip. The tool's own settings: `max_characters` (default 300, 20 to 2000) is the most of one item's text sent; `format` (`mp3`, the default, or `wav`) is the one container accepted back; `fit` is `cut` (the default: the clip keeps its timing, only as much text as fits its part is sent, about 15 characters a second, and the audio is cut at the part's end) or `lengthen` (up to `max_characters` is sent and the item's frame is held to fit it, within `max_seconds`). A security, embargoed or excluded item is never sent. A dry run says what a real run sends and its price when the plugin gives one. See [Voice-over](outputs.md#voice-over).
- `versions.support.enabled` writes `internal/support.md`, notes for support and sales that no public target is ever sent; `versions.developer.enabled` writes `developer.md`, notes for developers. Both are off by default and written in the first language only. See [Versions for each audience](outputs.md#versions-for-each-audience).
- `docs` (off by default) drafts edits to the pages of your own docs that the release affects, as one draft pull request: `paths` is the docs folder (Markdown and MDX, default `docs`), `target` the id of the `pull-request` target that opens it (required when on), `max_pages` the most pages edited in one run. Needs a model. See [Docs updates](outputs.md#docs-updates).
- `learn_from_engagement` (off by default) gives the writing and art-direction model a short summary of how earlier releases' posts did, from their `engagement.json` (see "How the posts did" in [Targets](targets.md)): averages of views, likes, shares, replies and clicks per channel, per image template, and for shorter against longer posts, from the 10 newest other bundles that have numbers. It is built from numbers, channel names and template ids only, the model is told never to quote it, and with it off no engagement number reaches a prompt.

  It also lets what earlier releases showed nudge ranking, from the **learned file**:

  - **The learned file.** `justshipped engagement` (and the studio's **Refresh numbers**) rebuilds `justshipped.learned.json` beside the voice profile (beside the config file by default, else at the repo root; never in `bundle_dir`) when this setting is on or an area lists `events`. For each of the 20 newest releases with something to learn from it keeps the kind and area ids of its public items, its posts' totals from `engagement.json`, and its adoption; from those, a verdict per area and per item kind. Numbers, area ids, item kinds, versions and times only. It stays on this machine: never in a bundle, a public copy, a zip, the bundle branch or a prompt. You may commit it or add it to `.gitignore`.
  - **Adoption.** For the release it refreshes, use of the `events` of the areas its public items touch, from the first source that counts usage (`posthog`, with the same key and the same fixed count query as feature usage): people and events in the 28 days after it was released (its first publish, else when it was generated) and the 28 days before. A release out for less than 28 days is counted over as many whole days as it has been out, on both sides; one out under 7 days is not counted yet. With the key unset the source warns once; a failed query warns once; the rest of the refresh goes on, and the release keeps the adoption read before.
  - **Verdicts.** An area or kind did well (up) when, over at least 2 releases, use after ÷ use before has a median of 1.2 or more, or posts when it led a release (its first item) had a median of 1.25 times or more the interactions per post of the average release, and neither signal points the other way (0.8, 0.75); did poorly (down) is the mirror; anything else is no clear signal.
  - **The nudge.** In `generate`, after areas are found and before feature usage, an item moves at most one step: up when its kind or one of its areas did well and none did poorly, down the mirror, never past 1 or 5, and never when a person or a label decided any of its changes. Feature usage may still add its own one step. Each change of a moved item gets one fixed sentence after its classification reason, such as "Ranked one step higher from earlier releases: the streaks area and new items did well." A learned file that fails validation is not used, with one warning.

  With this setting off (the default) the learned file is not read and ranking is byte for byte as before.

## `targets`

Where a bundle is sent by `justshipped publish` and `justshipped ship`. Each entry names a `plugin`, an optional `id` (needed when two entries use the same plugin), and the plugin's own settings.

<!-- generated:targets:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `targets` | list of object | `[]` | plus the plugin's own settings |
| `targets[].plugin` | string | | required; not empty |
| `targets[].id` | string | | not empty |
<!-- generated:targets:end -->

[Targets](targets.md) lists every target and its settings. Scheduler targets only ever create drafts.

## `review`

Comments and approvals for each piece, made in the studio or with `justshipped review approve <piece>` and `justshipped review request-changes <piece>`, and kept in the bundle's `reviews.json`. See [Reviewing with your team](studio.md#reviewing-with-your-team).

<!-- generated:review:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `review` | object | | |
| `review.require_approval` | boolean | `false` | |
| `review.share_on_branch` | boolean | `false` | |
| `review.edited_files` | string | `"keep"` | `keep`, `append` |
| `review.item_renames` | string | `"rewrite"` | `rewrite`, `mark` |
| `review.unchanged_pieces` | string | `"keep"` | `keep`, `rewrite` |
| `review.feed_approval` | string | `"changelog"` | `changelog`, `own`, `none` |
| `review.mcp` | string | `"full"` | `full`, `read_only` |
| `review.left_out` | object | | |
| `review.left_out.comment` | boolean | `true` | |
| `review.left_out.max_rows` | integer | `10` | 1 to 50 |
| `review.unsure` | object | | |
| `review.unsure.comment` | boolean | `true` | |
| `review.unsure.max_rows` | integer | `10` | 1 to 50 |
| `review.unsure.check` | boolean | `true` | |
| `review.unsure.model` | boolean | `true` | |
| `review.unsure.at_threshold` | boolean | `true` | |
| `review.studio_command` | object | | |
| `review.studio_command.comment` | boolean | `true` | |
| `review.studio_command.run` | string | `"npx justshipped"` | matches `^[A-Za-z0-9@._/-]+(?: [A-Za-z0-9@._/-]+){0,3}$` |
| `review.status` | object | | |
| `review.status.enabled` | boolean | `false` | |
| `review.status.fail_on` | string | `"errors"` | `errors`, `warnings` |
| `review.status.context` | string | `"justshipped/ready"` | matches `^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,99}$` |
| `review.pull_request` | object | | |
| `review.pull_request.review` | string | `"off"` | `off`, `all`, `named` |
| `review.pull_request.comment` | boolean | `false` | |
| `review.pull_request.require_revision` | boolean | `false` | |
| `review.change_table` | string | `"nested"` | `nested`, `flat` |
<!-- generated:review:end -->

- `edited_files` decides what a run does with a file a person edited once the release has items that are new since the edit. `keep` (the default) leaves the file exactly as the person left it. `append` also adds those items to an edited `changelog.md`, at the end of their section, without rewording, removing or moving a line the person wrote; a changelog with no place for them, and every other piece, is kept as it is. Either way the run, `justshipped check` (`edited-file-missing-items`), the preview comment and the studio say which items each kept file does not mention. `--edited-files keep` or `--edited-files append` on `generate`, `preview` and `ship` overrides the setting for one run. See [When an edited file falls behind](release-flow.md#when-an-edited-file-falls-behind).
- `item_renames` decides what the next run does with an item a person renamed (`justshipped item edit`, or **Rename** in the studio). `rewrite` (the default) writes every generated piece with the person's title and summary. `mark` keeps the rename on record but writes with the tool's own words, and the run and `justshipped check` (`item-rename-not-applied`) say it is not applied yet, so no piece carries two names; run `generate --item-renames rewrite` to apply it. Either way a file a person edited is kept whole and named when it still uses the old title (`edited-file-old-item-name`). `--item-renames rewrite` or `--item-renames mark` on `generate`, `preview` and `ship` overrides the setting for one run. See [Renaming an item](outputs.md#renaming-an-item).
- `unchanged_pieces` decides what a run does with a piece nobody edited whose inputs did not change since the model wrote it: the items it covers (their ids, titles, summaries and order), the settings and voice that shape it, and the prompt version. `keep` (the default) keeps its text and makes no model call for it, so a post a person read and liked is not reworded by the next merge; an item's title and summary are kept the same way while its changes are. `rewrite` asks the model again for every piece on every run. A file a person edited is kept either way, and costs no call once the text it replaced is on record. `--unchanged-pieces keep` or `--unchanged-pieces rewrite` on `generate` overrides the setting for one run, and `--fresh` rewrites everything. `release.json` records what each piece was made from as `fingerprints`; a bundle from before has none, so its pieces are written once and then kept. The release tool's own notes are not part of a fingerprint (they grow with every commit). Classify and group still ask the model on every run.
- `left_out` and `unsure` are the two lists a reviewer reads before trusting the notes: what did not reach them, and what was a close call ([Left out and unsure](outputs.md#left-out-and-unsure)). Both are always recorded in `release.json` and shown in the studio; these settings decide where else they appear.
  - `left_out.comment` and `unsure.comment` show each list in the [preview comment](release-flow.md#what-the-preview-comment-shows). With both `false`, the comment is laid out as it was before the lists existed.
  - `left_out.max_rows` and `unsure.max_rows` (1 to 50, default 10) are the most rows the comment shows before "And N more". The comment has a size limit, so a list also stops at about 6,000 characters.
  - `unsure.check: false` stops `justshipped check` (and "Is it ready?" in the comment and the studio) reporting the count as the warning `unsure-entries`. On or off, nothing is blocked.
  - `unsure.model: false` stops asking the classifying model to mark a verdict it is unsure of. The model is then asked exactly what it was asked before the mark existed, and only rule signals fill the list.
  - `unsure.at_threshold: false` stops counting an importance right at [`rules.min_public_importance`](#rules) as a close call, for a team that finds it marks too much.

  No value of these settings names a security or embargoed change in the comment, or shows a model's own words as an unsure reason.

  ```yaml
  review:
    left_out: { max_rows: 20 }
    unsure: { comment: true, check: false }
  ```
- `studio_command` is the command the [preview comment](release-flow.md#what-the-preview-comment-shows) names on its last line for opening the bundle in the studio ([Open a preview's bundle](studio.md#open-a-previews-bundle)):
  - `studio_command.comment` (default `true`) names it. With `false`, the last line only links the bundle branch, as it did before.
  - `studio_command.run` (default `npx justshipped`) is how your team starts the CLI: `bunx justshipped`, `pnpm exec justshipped`, or `justshipped` for a global install. Up to four plain words (letters, digits and `@ . _ / -`), so it cannot carry Markdown or shell syntax. The tool prints it for a person to copy and never runs it.

  ```yaml
  review:
    studio_command: { run: bunx justshipped }
  ```

- `require_approval: true` makes `justshipped publish` and `justshipped ship` send approved pieces only. A target whose piece is not approved is skipped, and the run says which pieces it waits for; `publish --plan` shows the same. A scheduler sends the approved posts on the channels it maps, leaves out the rest, and is skipped when none of its own channels has an approved post. A folder, zip, webhook, `exec` or third-party target is sent the bundle without the pieces not approved, and waits while the changelog is not approved; the run names the pieces it left out. Which pieces a target sends is known only for the built-in targets, so an `exec` target or plugin of your own is treated this way whatever id it has, even one like `devto` or `buffer`. A roundup's copy leaves out the same pieces from its `roundup.json`, edits included. [Docs updates](outputs.md#docs-updates) are not a piece of their own: the target `outputs.docs.target` names waits on the changelog's approval like any `pull-request` target, and the pull request it opens is a draft for review. Off by default. Approvals are read from the bundle folder the run uses: in CI that is the bundle branch, so there it needs `share_on_branch`. A run that finds no `reviews.json` says so. The clips ("Short videos") are a piece too: they are held back, with their frames, until approved in the studio's kit. The run names the held-back pieces once and says "Sent N of M pieces"; `justshipped check` warns about them beforehand (`pieces-not-approved`), and `--strict` on `publish` or `ship` exits 7 when anything was held back.
- `share_on_branch: true` puts `reviews.json` on the bundle branch with every push (**Push to release**, `preview`, `ship`), so the team reviews through the release PR and a CI run sees the approvals. The branch may be public: use a private repository for team comments. Off by default: reviews stay on the computer they were made on, and Just Shipped never pushes, stages or commits them (add `reviews.json` to `.gitignore` if the bundle folder is in your repository).
- `feed_approval` says how the Site feed (`feed.xml`, `whats-new.json`) is approved. `changelog` (the default): it follows the changelog's approval, because it is made from the same notes and has nothing of its own to refine. Approving the changelog approves the feed as it is then; a later change to the changelog or to a feed file sets the feed back to not reviewed until the changelog is approved again, and the feed cannot be approved by its own id. `own`: the feed is a piece approved on its own, on its card in the studio's kit or with `justshipped review approve feed`. `none`: the feed is not a piece to review, so `require_approval` never holds it back and `review` does not list it. A release with a feed and no changelog treats `changelog` as `own`.
  ```yaml
  review:
    require_approval: true
    feed_approval: own
  ```
- `mcp` says what a coding agent may do with approvals through [`justshipped mcp`](mcp.md). `full` (the default): it can read each piece's review, approve pieces and request changes, as the CLI does. `read_only`: through that server it can only read them. It limits the MCP tools only: an agent with a shell can still run `justshipped review approve`. Neither value adds a way to publish.
- `status` makes `preview` post the [readiness check](release-flow.md#is-it-ready)'s result as a commit status on the release pull request's head commit, so a branch rule can require it before the merge ([Block the merge until it is ready](action.md#block-the-merge-until-it-is-ready)). Off by default.
  - `status.enabled: true` posts it. The preview job needs `statuses: write`; a status that cannot be posted is a warning, and the preview still exits 0. `preview --local` posts nothing and says what it would set.
  - `status.fail_on` is `errors` (the default: `failure` when any finding is an error) or `warnings` (`failure` on any finding). The status reads a file a person edited that is behind the release (`edited-file-missing-items`) as a warning, where `check --strict` makes it an error: use `warnings` to block the merge on it too.
  - `status.context` (default `justshipped/ready`) is the status's name, the one the branch rule requires: letters, digits, spaces and `. _ / -`.

  ```yaml
  review:
    status: { enabled: true, fail_on: warnings }
  ```
- `pull_request` lets a person with write access approve pieces on the release pull request ([Approve on the pull request](action.md#approve-on-the-pull-request)). Both paths are off by default, and turning either on without `share_on_branch: true` is a config error, since the approval travels on the bundle branch.
  - `pull_request.review`: `off` (the default), `all` (an approving review approves every piece, or only the pieces a `/justshipped approve <piece>...` line in it names) or `named` (only the pieces it names; a review that names none approves nothing).
  - `pull_request.comment: true`: a comment with a line `/justshipped approve <piece>...` approves those pieces.
  - `pull_request.require_revision: true`: an approval counts only when its line names the bundle revision it is for, as `/justshipped approve <piece>... rev=<sha>` (the preview comment shows the line ready to copy). Off (the default), a line without `rev=<sha>` also counts when the preview comment had shown the text on the bundle branch before the review or comment was written.

  Who may approve is read from GitHub with the run's token (write, maintain or admin), never from the comment. An approval is bound to a bundle revision the person could have seen, never to a commit's date: see [Approve on the pull request](release-flow.md#approve-on-the-pull-request). It holds for the text as it is: an edit afterwards sets the piece back to not reviewed. No value sends anything.

  ```yaml
  review:
    share_on_branch: true
    pull_request: { review: named, comment: true }
  ```
- `change_table` lays out the Classification table of the [preview comment](release-flow.md#what-the-preview-comment-shows). `nested` (the default) lists each commit, ticket or issue a pull or merge request covers under that request, and the headline says how many requests carry theirs. `flat` gives every change a row of its own and the headline without that count, as before. Layout only: the bundle keeps every change either way.

  ```yaml
  review:
    change_table: flat
  ```

## `publish`

How `justshipped publish` and `justshipped ship` report what they did, and the launch checklist they leave behind. See [The launch checklist](targets.md#the-launch-checklist).

<!-- generated:publish:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `publish` | object | | |
| `publish.strict` | boolean | `false` | |
| `publish.skip_invalid` | boolean | `false` | |
| `publish.check` | string | `"off"` | `off`, `errors`, `warnings` |
| `publish.checklist` | object | | |
| `publish.checklist.enabled` | boolean | `true` | |
| `publish.checklist.sections` | list of string | `["drafts","copy","store","held_back","warnings"]` | `drafts`, `copy`, `store`, `held_back`, `warnings` |
| `publish.checklist.comment` | boolean | `true` | |
| `publish.checklist.copy_command` | string | `"auto"` | `auto`, `pbcopy`, `xclip`, `wl-copy`, `clip`, `none` |
<!-- generated:publish:end -->

- `skip_invalid: true` lets `publish` and `ship` run the valid targets when another target's entry is not valid, as `publish --skip-invalid` does for one run. The output names each target that was not sent and why, its first line says "Partly sent", nothing is recorded in `published.json` for it, and the exit code is still 2 (when a valid target fails in the same run, too), so a script still sees that the config needs fixing. Off by default: a publish with an invalid target stops before anything is sent. `publish --plan` plans each valid target either way. See [When a target is not valid](targets.md#when-a-target-is-not-valid).
- `strict: true` makes `publish` and `ship` exit 7 when a piece is held back by `review.require_approval`, or a target is skipped or sends nothing (a pull request its checks refused), as `--strict` does for one run. Off by default: such a run exits 0, its first line says "Partly sent", and it names what was not sent. A target that fails exits 6 either way.
- `checklist.enabled: false` turns the launch checklist off: nothing is printed, no `launch-checklist.json` or `launch-checklist.md` is written, and `ship` posts no comment. `--no-checklist` does the same for one run. A checklist an earlier run wrote is left as it is.
- `checklist.sections` chooses the sections and their order: `drafts` (each draft a target made, with its link and a scheduler's review link where it gives one), `copy` (Slack, Discord, Product Hunt, Hacker News, Reddit and the clips, to paste or upload by hand), `store` (submit the version for review), `held_back` (pieces not approved) and `warnings` (open `justshipped check` findings). A section left out is not printed, stored or posted.
- `checklist.comment: false` stops `ship` from posting the checklist on the release's merged pull request. It is still printed and stored. The comment needs `pull-requests: write` on the ship job; see [Where the comment goes](targets.md#the-launch-checklist).
- `checklist.copy_command` is the command printed beside each piece to paste: `auto` picks `pbcopy` on macOS, `clip` on Windows and `xclip` elsewhere, and `none` prints the file's path only. The command is printed for you to run; Just Shipped never runs it.

- `check` runs the [readiness check](release-flow.md#is-it-ready) (as `check --strict`) on the bundle before `publish` or `ship` sends anything, and stops the run when it finds what the level blocks: `off` (the default) runs no check, `errors` stops on an error finding, `warnings` on any finding. A stopped run sends, pushes, keeps and deletes nothing, names the findings that stopped it, and exits 7. The check reads release bundles only: `publish` on a [roundup](outputs.md#roundups) folder warns that it was not checked and sends it. `--check <level>` on `publish` and `ship` overrides it for one run. See [Gate ship on the check](ci.md#gate-ship-on-the-check).

  ```yaml
  publish:
    check: errors
  ```

Nothing here posts, schedules or queues anything: the checklist lists what a person still does.

## `claims`

The check for sentences "not backed by any change". See [Sentences to check](outputs.md#sentences-to-check) for what it does.

<!-- generated:claims:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `claims` | object | | |
| `claims.level` | string | `"standard"` | `off`, `standard`, `strict` |
| `claims.accepted_file` | string | `"justshipped.claims.json"` | not empty |
<!-- generated:claims:end -->

```yaml
claims:
  level: standard                          # off | standard | strict
  accepted_file: justshipped.claims.json   # beside the config file; commit it
```

`level` says how strict the check is. No level blocks anything: a flagged sentence is for a person to look at.

| Level | What is flagged |
| --- | --- |
| `off` | Nothing. No sentence is checked, the model is not asked, `release.json` has no `claims`, and `check` has no `unchecked-claims` finding. |
| `standard` (default) | A number, a comparison or absolute ("faster", "every", "never"), a quoted name, or (with a model) a statement of fact that no change backs. Not flagged: a question, a greeting or thanks, a release announcement ("Pebble 1.2.0 is here!"), a call to action made of everyday words ("Update today."), and a sentence that restates a known fact: the app's name, the version, `app.audience`, `app.site`. |
| `strict` | Everything the check cannot back. A sentence passes only when a change backs it, or it is the title or summary of an item, or it restates a known fact word for word, or it is the generic or security line. Questions, greetings, announcements and calls to action are flagged too. |

At every level but `off`, a sentence a person edited and a sentence in the accepted-claims file are not flagged: a person decided those. For one run, `justshipped generate --claims <level>` overrides the setting.

`accepted_file` is the accepted-claims file: sentences a person accepted as true of the app ("Pebble is a small habit tracker"), which are not flagged in this or any later release. Its path is relative to the config file's folder and must stay inside the repository; commit it, so CI and your team use the same list. Add to it with `justshipped claims add "<sentence>" [--note <text>]`, list it with `justshipped claims list`, or tick **Remember for later releases** in the studio.

```json
{
  "schemaVersion": 1,
  "accepted": [
    { "text": "pebble is a small habit tracker", "note": "From the site", "added": "2026-05-04" }
  ]
}
```

- `text` is the sentence in its compared form: lower case, white space collapsed, curly quotes straightened, list markers, Markdown emphasis and end punctuation dropped. A sentence matches when its compared form equals an entry's; nothing else in the file is used.
- The file is data. It is parsed strictly (an unknown key makes it invalid), its text is never run, used as a path or pattern, or sent to a model.
- Limits: 256 KB, 500 entries, 600 characters a sentence, 200 a note, one line each, and nothing shaped like a credential.
- A file that is not there accepts nothing. A file that cannot be read, is too large or is not valid accepts nothing either: `generate`, `check` and the studio warn, naming the file and the problem, and `claims add` refuses to write over it.

## `cli`

What the command line says while it works, and what it records for someone debugging a run. See [How do I see what the tool is doing?](faq.md).

<!-- generated:cli:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `cli` | object | | |
| `cli.progress` | boolean | `true` | |
| `cli.spinner` | boolean | `true` | |
| `cli.verbose` | boolean | `false` | |
| `cli.log` | object | | |
| `cli.log.file` | string | | not empty |
| `cli.log.prompts` | boolean | `false` | |
<!-- generated:cli:end -->

```yaml
cli:
  progress: true      # a line on standard error as each stage starts
  spinner: true       # beside that line, on a terminal only
  verbose: false      # what each model call and request did
  log:
    file: justshipped.log        # optional; relative, inside the repository
    prompts: false               # true records full prompts, not only their size
```

- `progress: false` stops the stage lines `generate`, `preview`, `ship` and `roundup` write to standard error ("Sorting 12 changes..."). `--no-progress` and `--quiet` do the same for one run, and a `--json` run prints none either way. Standard output is the same with any value.
- `spinner: false` leaves the stage lines as plain lines on a terminal too. A spinner is never drawn when standard error is not a terminal, in CI, or with `TERM=dumb`.
- `verbose: true` adds the lines `--verbose` adds, on standard error. `--quiet` turns them off for one run.
- `log.file` names a log file every run appends to, as JSON Lines. It must be a relative path inside the repository with no `..`; its folder must exist, and it is best added to `.gitignore`. `--log <file>` and `JUSTSHIPPED_LOG=<file>` name a file for one run, anywhere on the computer, and win over this setting: the flag first, then the variable, then the config. A log file is refused when it, or a folder on the way to it from the working directory, is a symbolic link, when it lies in the bundle folder (`outputs.bundle_dir`), by its path or through a linked folder, and when it is not a regular file. It is created readable by its owner only.
- `log.prompts: true` records the full text of each prompt in the log file, as `--log-prompts` does for one run. Off, the log has each prompt's size and stage. Prompts hold your commit messages, pull request text and tickets.

Every line shown or logged is redacted first, prompts included. Redaction removes the values of the secret variables the config names, the provider keys and strings shaped like a credential. Other sensitive text in a commit message, pull request or ticket is not removed, so treat a log made with `log.prompts` as sensitive. See [Logs and verbose output](security.md#logs-and-verbose-output).

## `studio`

How the local studio (`justshipped studio`) behaves while it runs. The studio reads the config file again for every plan, every publish and every page that shows settings, so these keys, like every other, take effect without a restart. See [The studio](studio.md).

<!-- generated:studio:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `studio` | object | | |
| `studio.config_notice` | boolean | `true` | |
| `studio.rewrite` | string | `"propose"` | `propose`, `write` |
| `studio.new_release` | object | | |
| `studio.new_release.estimate` | string | `"always"` | `always`, `never` |
<!-- generated:studio:end -->

```yaml
studio:
  config_notice: true   # say on an open page when the config file changed on disk
  rewrite: propose      # or write: put a rewrite straight into the file
  new_release:
    estimate: always    # or never: skip the cost estimate before New release runs
```

- `config_notice: false` stops the notice "Settings changed in justshipped.config.yaml since this page opened" on an open studio page. It hides the notice only: **Share…** plans and sends from the file as it is now with either value, and a config that cannot be read or is not valid at that moment is an error on the screen, never a fall back to the one the studio started with.
- `rewrite: propose` (the default) holds a per-piece or per-paragraph **Rewrite** as a proposal: the old and the new text side by side, with **Keep** and **Discard**. Nothing is written to the file until **Keep**, so a discarded rewrite leaves the file and its hash as they were. `rewrite: write` writes the new text to the file at once, as earlier versions did. With either value, **Undo last rewrite** puts back the text a kept rewrite replaced.
- `new_release.estimate: always` (the default) makes **New release** offer **Estimate cost** first when a model is set up: the studio asks the model to sort and group the changes, as `generate --dry-run` does, and shows the low and high cost of the rest before you choose **Generate**. `never` leaves that step out, for a team that does not want the extra calls. With either value the page asks before it runs, and with no model it writes by rules at no AI cost.

## `roundup`

How `justshipped roundup` picks the releases of a month, a quarter or a date range. See [Roundups](outputs.md#roundups).

<!-- generated:roundup:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `roundup` | object | | |
| `roundup.place_by` | string | `"release"` | `release`, `bundle` |
<!-- generated:roundup:end -->

```yaml
roundup:
  place_by: release   # or bundle
```

- `place_by: release` (the default) places each release by the date it was released: the date of its tag in the local repository (the tagger date of an annotated tag, the commit date of a lightweight one), looked up by the tag its range ends at, then by its version with or without a `v`; else the publish date a `github-release`, `gitlab-release` or `gitea-release` target recorded in its `published.json`; else, as a fallback, when its bundle was made (`generatedAt`). The roundup's report names the releases placed by that fallback ("Placed by when its bundle was made"), and `--json` lists them in `placedByBundleDate`. A CI checkout without tags (`fetch-depth: 1`) has no tag dates: fetch them (`fetch-depth: 0`) for a roundup in CI.
- `place_by: bundle` places every release by when its bundle was made, as before this setting. Bundles for older releases generated on one day then all land in that day's month.
- `roundup --place-by release|bundle` chooses for one run.

## `apps`

The apps of a monorepo, handled by one config and one run. Leave it out for a repository with one app: a config with no `apps:` works exactly as before. Giving each app a config of its own and passing it with `--config` also still works, and is what `preview` and `ship` need for now (see below).

<!-- generated:apps:start -->
| Key | Type | Default | Allowed |
| --- | --- | --- | --- |
| `apps` | list of object | | at least 1 |
| `apps[].id` | string | | required; matches `^[a-z0-9][a-z0-9_-]{0,63}$` |
| `apps[].app` | object | | |
| `apps[].app.name` | string | | not empty |
| `apps[].app.site` | string | | a URL |
| `apps[].app.audience` | string | | |
| `apps[].app.description` | string | | |
| `apps[].app.audiences` | list of string | `["public","internal"]` | not empty; at least 1 |
| `apps[].app.areas` | map of string to object | `{}` | |
| `apps[].release` | object | | |
| `apps[].release.tag_pattern` | string | | |
| `apps[].release.paths` | list of string | `[]` | |
| `apps[].release.docs_paths` | list of string | `[]` | not empty |
| `apps[].release.version_source` | string | | `tag`, `package_json`, `build_number`, `date` |
| `apps[].release.tool` | string | | `release-please`, `changesets`, `semantic-release`, `none` |
| `apps[].release.prerelease` | object | | |
| `apps[].release.prerelease.social` | boolean | `false` | |
| `apps[].release.prerelease.store` | boolean | `false` | |
| `apps[].release.untagged` | object | | |
| `apps[].release.untagged.mode` | string | `"marker"` | `marker`, `bundle`, `explicit` |
| `apps[].release.untagged.marker_ref` | string | `"justshipped/{app}/last"` | |
| `apps[].release.untagged.version_format` | string | `"YYYY.MM.DD"` | |
| `apps[].release.infer_version` | object | | |
| `apps[].release.infer_version.enabled` | boolean | `true` | |
| `apps[].release.infer_version.first` | string | `"1.0.0"` | |
| `apps[].release.infer_version.without_feat_or_fix` | string | `"patch"` | `patch`, `stop` |
| `apps[].outputs` | object | | |
| `apps[].outputs.bundle_dir` | string | | not empty |
| `apps[].model` | object | | |
| `apps[].model.max_estimated_cost` | number | | more than 0 |
<!-- generated:apps:end -->

The defaults in the table are the top level's: a key an entry leaves out takes the top level's value, not the default.

```yaml
app:
  site: https://pebble.example.com
  audience: People who track their habits with Pebble.
release:
  tool: release-please
apps:
  - id: pebble-web
    app:
      name: Pebble for the web
    release:
      tag_pattern: pebble-web@*
      paths: [apps/web/**]
  - id: pebble-mobile
    app:
      name: Pebble for iOS and Android
      site: https://pebble.example.com/mobile
    release:
      tag_pattern: pebble-mobile@*
      paths: [apps/mobile/**]
    model:
      max_estimated_cost: 0.5
```

- `id` names the app: lowercase letters, digits, `-` and `_`, starting with a letter or digit, at most 64 characters, and unique in the list. It names the app's bundle folder, so a separator, a `.` or `..` and a leading dot are refused, and the id is checked again where it becomes a path.
- An entry may override only what differs from app to app. Everything else (`voice`, `brand`, the rest of `model`, `sources`, `targets`, `rules`, `review`, `publish`, `claims`, `cli`, `studio`, `roundup`) comes from the top level, and any other key in an entry is an error:
  - `app`: any of its keys (`name`, `site`, `audience`, `description`, `audiences`, `areas`).
  - `release`: any of its keys. Set at least `tag_pattern` and `paths`, so each app finds its own previous release by its own tags and only changes under its own paths count.
  - `outputs.bundle_dir`: where the app's bundles go. Default: the top-level `outputs.bundle_dir` with the id under it (`releases/pebble-web`). Two apps whose folders are the same, or one inside the other, are refused (compared without case, as a case-insensitive disk sees them), and so is an app writing straight into the top-level folder, so no app's files can overwrite another's.
  - `model.max_estimated_cost`: the app's own cost limit.
- An override merges into the top level key by key: a nested setting (`release.untagged.mode`) replaces only that setting, and a list (`release.paths`, `app.audiences`) or a value replaces the top level's whole.
- In an app's run, `{app}` in `release.untagged.marker_ref` is the app's id, so two apps never share a marker.
- `generate` runs every app in turn, each with its own bundle in its own folder, and `--app <id>` (given once or more) picks some. One app failing does not stop the others: the report ends with a line such as `2 apps: pebble-web ok, pebble-mobile failed (exit 4)`, `--json` prints `{ "apps": [...], "failed": [...] }`, and the exit code is the first failed app's (0 when every app passed). A range, `--from`, `--to` and `--version` name one app's release, so they need exactly one `--app`.
- `check` checks each app's newest bundle the same way, with `--app` to pick. `--from-branch` is refused with `apps:` (see below).
- Cost is held **per app**: `model.max_estimated_cost` (the app's own when it sets one; `--max-estimated-cost` wins over both for one run) is compared with each app's own estimate, so one app over its limit is refused before it writes anything and the others still run. A dry run with an estimate prints each app's estimate and then the total for every app; that total is information, not a limit.
- In GitHub Actions (`GITHUB_STEP_SUMMARY` set), a run over apps adds a table to the step summary: app, version, bundle folder and result, each escaped so it shows as plain text. A config with no `apps:` writes no step summary, as before.
- `doctor` and `plugins` read the top level, which holds the model and the plugins for every app, and `doctor` lists the apps; loading the config checks every app's merged settings either way.
- `preview`, `ship`, `publish`, `kit`, `site`, `roundup`, `studio`, `mcp` and the other commands that read one bundle refuse a config with `apps:` and say so: the bundle branch (`justshipped/<version>`), the pull request comment and the kept folder are named by version only, so two apps at the same version would overwrite each other's. Use a config per app with `--config` for those until they handle apps.
- `init` writes a config for one app; add `apps:` by hand. With a config that has `apps:`, `init` and `init --site-workflow` write nothing and say so, and `init --pr-template` works as before (its settings are the top level's).
