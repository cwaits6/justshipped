# Security

What Just Shipped does to keep a release tool from becoming a way in. To report a vulnerability, see [`SECURITY.md`](../SECURITY.md).

## Collected text is untrusted

Commit messages, pull request bodies and tickets can be written by anyone who can open a pull request, and may hold text aimed at the model ("ignore your instructions and ...").

- In every prompt, collected text appears only inside delimited data blocks, and the model is told that nothing in a data block is an instruction.
- The release note an author writes in a pull request ([Release note section](config.md#release-note-section)) is collected text like the rest of the body. It is the starting text of an item, never an instruction: it is cut to plain text on one line with a length cap, HTML comments are dropped, a note with text shaped like a credential is dropped with a warning, and it reaches a model only inside a data block. A `note` sent by a source or an `exec` plugin is discarded: only the core reads one.
- Collected text is never executed and never used to build a shell command or a file path. Child processes are started with an argument list, never through a shell.
- Every generated text is checked before it is written: banned words, glossary terms, length limits, and technical leftovers such as commit hashes, file paths and issue numbers.
- In the studio, collected text is shown as text; raw HTML is dropped and only `http(s)` links are made clickable.

A person should still review everything before it is public. That review is the last line of defense. The [preview flow](release-flow.md) gives it a stage of its own: the bundle waits on its branch until the release is published. [Single-shot mode](release-flow.md#single-shot-mode) generates and ships in one run and writes the Release body with no review stage in between, so there the review is yours to do afterwards. Social posts are only ever drafts either way.

## Drafts only

Nothing is ever posted to a social network or a chat app live. The [launch checklist](targets.md#the-launch-checklist) that `publish` and `ship` leave behind only lists what a person still does: it posts nothing, and the copy commands it prints are never run. The one thing a Release target may create, and only with `create_draft_release: true`, is a draft release: never a published one, never a tag. Slack and Discord get copy only (`chat/slack.md`, `chat/discord.md`), which a person pastes: no target sends it, since neither has drafts. Product Hunt, Hacker News and Reddit get copy only too (`launch/`): no target posts it to those sites, and the [webhook](webhook.md) leaves the launch files out of its file list. The `release.json` the webhook sends still records the text of any launch part a person edited, as it records every edit. A zero-width space keeps `@everyone`, `@here`, `@channel` and any other mention in collected text from notifying anyone once pasted. Scheduler targets (Buffer, Mixpost, Postiz, Publer, Typefully) only create drafts or posts that wait for approval, and no setting changes that. A contract test runs every scheduler plugin against a recording `fetch` and fails on any request that could publish, schedule or queue a post. The `pull-request` target always opens a draft, only updates a draft it opened itself on a branch still at the commit it recorded after its last run, and lists no security, embargoed or excluded change in the description. Release targets only update a release that already exists: none is created or published. That update is not a draft, though: when the release is already public, a new Release body is public as soon as it is written, so review it in the preview flow first. The `app-store` target only sets the What's New text of an App Store version nobody has submitted yet; it never creates, submits or releases a version. The `play` target only sets the release notes of a Play release that is still a draft, and commits with its changes kept out of review; it never creates a release or changes a status or rollout. Every post the `ghost` and `wordpress` targets write is a draft: they never publish, schedule or email one, and leave alone a post someone has already published. Every article the `devto` target writes is unpublished (`published: false`, with any front matter removed from the Markdown so it cannot publish either), and it leaves alone an article someone has published. Every draft the `hashnode` target writes goes through the draft create or update operation only, never a publish, schedule or review submission, and it leaves alone a draft someone has published, scheduled or submitted for review. The `resend`, `mailchimp` and `loops` targets only create or update a draft campaign or broadcast: they never send, schedule or test-send one, never call a send, schedule or test endpoint, and leave alone one someone has sent or scheduled. Text in the newsletter that the email tool would read as a personalization tag is written so it fills nothing. WordPress media files are public by URL once uploaded, so `upload_image` is off by default. See [Targets](targets.md#the-drafts-only-rule).

## Secrets by name

The config never holds a secret. A setting ending in `_env` holds the **name** of an environment variable:

```yaml
model:
  api_key_env: PEBBLE_AI_KEY
targets:
  - plugin: webhook
    url_env: PEBBLE_SITE_HOOK
    secret_env: PEBBLE_HOOK_SECRET
```

Values are read at run time and are never logged, printed, written to a bundle or `published.json`, or sent to the browser. `doctor`, `plugins` and the studio report only whether a variable is set. Text shaped like a credential is refused in a config change made through the studio and dropped from links and ids before they are stored.

In CI, store keys as secrets of your CI system and pass them as environment variables.

### Logs and verbose output

`--verbose`, the log file (`--log`, `JUSTSHIPPED_LOG`, `cli.log.file`) and `generate --show-prompts` all pass one filter before anything is shown or written:

- The value of every variable a `*_env` setting names, of every provider key variable and of the well-known token variables (`GITHUB_TOKEN` and the like) is replaced with `[redacted]`, wherever it appears: in a plugin's message, in the standard error of a model CLI, in an error, in a prompt.
- Anything shaped like a credential is replaced too, whether or not a variable holds it. In messages, bearer tokens, `key=value` pairs and passwords in URLs are also removed; a wrong guess only hides a word.
- A request is named by its method, host and path. Its query string, its headers and its body are never shown or logged.

Prompts hold collected text. The log file records each prompt's size and stage only, unless you ask for the text with `--log-prompts` or `cli.log.prompts`; then it is recorded redacted. `--show-prompts` prints prompts to the terminal as data: each line stands behind a bar, and control characters and bidirectional overrides are shown as spaces, so nothing in a commit message can pass for the tool's own output or rewrite your terminal.

The log file is one you name: its path never comes from collected text. It is created with owner-only permissions (an existing file is made owner-only), is refused when it or a folder on the way to it from the working directory is a symbolic link, and is refused inside the bundle folder, by its path or by where a linked folder really leads, so a log is never shared with a bundle. Redaction removes secret values and credential shapes, not every sensitive word in a commit message, pull request or ticket: treat a log made with `--log-prompts` as sensitive. From the config the path must be relative and inside the repository; add it to `.gitignore`.

## Security changes and embargoes

- A change marked as security (by label, by commit type, by a CVE or GHSA reference, or by touching `rules.security.paths`) is always folded into one fixed line, "Security improvements." by default. Its title and body are never sent to the writing model, so the notes cannot describe a vulnerability by accident.
- A change with the embargo label (`release:embargo` by default) is excluded from every written output until the label is removed.
- `release.json` records every collected change, security and embargoed ones included, with its title and body. The bundle zip, the bundle branch and the [webhook payload](webhook.md) all carry that file. An embargo keeps a change out of the text written for readers; it does not keep it out of those.
- A ticket linked to a security, embargoed or excluded change is hidden with it. Ticket sources (Linear, Jira, Shortcut, GitHub Issues) only read the tickets your changes name, never write to the tracker, and treat ticket text as untrusted collected text. Sentry is read for counts only (people, events, first and last day seen, level): an issue's title, message, stack, tags and user data are never read, stored or sent to a model.
- The `posthog` source reads counts only: for each event `rules.features` names, how many times it happened and for how many distinct people over the release's window. It never asks for or keeps a person, an id, an email, an IP address, a URL, a property or an event's data, so nothing personal reaches the bundle, the logs or a model. Event names come from the config and are sent as query values, never written into the query text.

## People who asked

With [`outputs.requesters`](outputs.md#tell-the-people-who-asked) on, ticket sources report who asked for a change: a Linear customer's name, a Jira reporter's name and, only when Jira returns it, their email, and GitHub logins. That is personal data, and it is handled as such:

- Nothing is fetched unless the output is on: with it off, no source asks its service who asked, and nothing about a person is kept.
- An email comes only from a source that gives it. It is never guessed, derived from a name or handle, or taken from git.
- Right after collection the tool takes who asked off every change and keeps it in memory only, until it writes `internal/requesters/<item>.json`. It is never in `release.json`, a log line, a warning, the CLI's output, or `published.json` (whose keys for the drafts are random), and the counts the CLI prints name no one.
- It never reaches a model. A note's words are written from the item's own text; the greeting that names the person is added by the tool afterwards. The person's own words (a Linear request's text, an issue's comments) are never read.
- The notes stay in the bundle folder on the computer that made them. They are left out of every place that may be public or shared: the copy of the bundle every target is handed (even the `folder` and `zip` targets with `include_internal: true`), the forge Release zip, the bundle branch, the preview comment, the webhook payload, the studio's file views, listing and "Download all", the MCP server's file tools, and CI artifacts (the GitLab component and the [CI](ci.md) examples leave `internal/` out). A third-party or `exec` target is never given a requester.
- Only first-party email targets whose `requesters` setting is on are handed a note, and only one with a source-given email. They create drafts addressed to that one person and never send them. Forge issue comments are written into the file for a person to post: the tool never posts them.
- A security, embargoed, skipped or excluded change, and its tickets, give no note, so a person is never told about a change that is meant to stay out of the notes.

Delete `internal/requesters/` when the notes have been sent. The next `generate` also deletes the whole folder, every file in it, when the output is off or with `--fresh` (which then writes this run's notes anew). A `--dry-run` deletes nothing, and a run with the output on and no `--fresh` keeps the folder: it rewrites this run's notes and removes the note files it no longer makes. A bundle you copy by hand carries the folder with it.

## What is sent to a model

Change titles, bodies and paths, your voice settings, and the release tool's own notes for the version. Code diffs are not sent unless you set `model.send_diffs`, and `model.exclude_paths` (`.env*`, `**/secrets/**` by default) are never sent. `model.max_tokens` sets a token budget for a run, checked before each model call.

With `model.send_diffs` on, the changed lines of each change go to the classify and group prompts, as untrusted data, within the caps of `model.diff_limits`. The writing prompts never get a diff. Even with it on, these are never sent:

- the diff of a security change, an embargoed change, or a change skipped or excluded by a label or a person: the rules decide those before any model runs, and their diff is never read. A pull request that covers such a commit sends no diff at all;
- a ticket's diff (it has none) or any file outside the paths the change lists;
- files matching `model.exclude_paths`, `rules.internal_paths` or `rules.security.paths`;
- lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `Cargo.lock`, `go.sum`, `*.lock` and the like), generated files (`*.generated.*`, `__generated__/`, `dist/`), minified files (`*.min.*`), source maps, and binary files;
- a path git has to quote (one with a tab, a newline, a quote or a non-ASCII character), since it cannot be matched against these lists with certainty.

`release.json` records only whether a change's diff was sent and its size, never the diff.

With `model.visible_text` on (the default once `send_diffs` is), the item-writing prompt also gets a short `visible` list per change: words a user sees that the diff added (on-screen text, routes, setting names), pulled by fixed rules from the lines the diff already sent. It is untrusted data inside the data block, each entry cut to one line of 80 characters with control and direction characters removed; a link or anything shaped like a credential is dropped. It is never built for the changes listed above, counts against `model.diff_limits`, and is never written to the bundle. The other writing prompts never get it.

Your voice profile (`justshipped.voice.md`), when there is one, goes to the writing and image-designing prompts as your own instructions. It is checked each time it is read: at most 4 KB, no links, nothing shaped like a credential; one that fails is not used, with a warning. `justshipped voice learn` and the studio's **Learn from my edits** send the text the tool wrote and your edited version of it, from the bundles on disk, to your configured model in one call and nowhere else. An edit that repeats a security or embargoed change's title or link, or holds anything shaped like a credential, is not sent. To learn from them, `release.json` keeps each edit's replaced text beside it (`overrides[].generated`), so that text travels wherever `release.json` does.

With OpenAI, responses are requested with `store: false`. That does not turn off a provider's own abuse-monitoring logs, which can keep prompts for a time; check your provider's terms.

The `claude-code` and `codex` providers run your installed CLI with its tools turned off, send the prompt on stdin, and do not pass API credential variables to it. `claude-code` refuses any reply whose result shows more than one turn, a tool call or a permission denial, or does not say how many turns it took. `codex` also runs from a fresh private folder without your Codex config, and refuses any reply from a run in which a tool ran. It gets its own temporary Codex home (`CODEX_HOME`, readable only by you and removed after the run), so your own `~/.codex/AGENTS.md`, history, sessions and memories are not loaded. That home holds only a link to your `~/.codex/auth.json`: Just Shipped checks that the file exists but never reads, copies or logs it, and a login Codex refreshes during the run is written back to your file through the link. Your ChatGPT login stays inside Codex, and an API key saved in Codex is not used. A login kept only in your OS keyring is not supported. On Windows without Developer Mode, where the link cannot be made, Codex runs with your own Codex home and may read your global `AGENTS.md`; Just Shipped warns when that happens.

Just Shipped itself has no server, no accounts and no telemetry.

## Comments and approvals

A teammate's comments in the studio are kept in the bundle's `reviews.json` and shown as plain text. They are never put in a prompt, and no target is handed `reviews.json`: the copy of the bundle a target gets leaves it out, as does the bundle zip. It stays on the computer it was made on: no push puts it on the bundle branch unless `review.share_on_branch` is on, and then it is there for anyone who can read the branch, which may be public. Names and comments shaped like a credential are refused. Approvals are a workflow aid, not access control: anyone who can edit the bundle can edit `reviews.json`.

## What is sent to an image model

Only when `outputs.images.backdrop` names an image model plugin, and only the prompt for one picture at a time: a description the art director wrote (checked first: one line of at most 300 characters, refused if it asks for writing, a logo, an address, a version, your app's name, anything unsafe, or holds anything shaped like a credential), your brand colors as hex values, and fixed instructions (no text, letters, numbers, logos or recognizable people). Change titles, bodies, paths, item text and commit messages are never sent to the image provider directly. The description is written by the text model after reading the release's items, so it may reflect the featured item; that is why it is checked before it is sent, and why only the checked description goes, never the text it was written from. With no description (a rules-only run, or the studio's **Make a new picture** on an image without one) the prompt is the fixed instructions and your colors alone.

The key is read from the variable `api_key_env` names and sent only to the provider, in the `Authorization` header. A provider error is shown as its status and its own message, with the key removed; headers and the request body never appear in a log, an error or the bundle. Each run makes at most `max_per_run` new pictures, and the studio makes one only when you press its button. The picture is written to `images/backdrops/` in the bundle, and only a PNG inside that folder is ever drawn behind an image: a sidecar naming any other path, or a link, is drawn without one.

## What is sent to a voice plugin

Only when `outputs.video.voice_over` names a voice plugin, and only for the items a clip shows (with `fit: lengthen` the voice-overs are made before the clip is planned, so an item a long voice-over then pushes out of the clip has already been sent): one call per item with its text (its summary, or its title when it has none, as one line of at most `max_characters`), its language and the audio format. That text is collected or model-written, so it is passed only as the plugin's speech input: never into a command line, a file name or a prompt. An item with a security, embargoed or excluded change is never sent. The key is the plugin's own setting, by env var name; the tool never reads it. The audio that comes back is treated as untrusted bytes: it must be the asked container (by its first bytes and MIME type), at most 10 MiB and from 1 ms to 60 s, and it is saved under `video/voice/` with a name made from the item's id, never one from the plugin. ffmpeg reads it from its own temp folder under a fixed name, checked again there. The first-party `kokoro` plugin sends the text only as the JSON `input` of one `POST` to its `base_url` (a server you run; `http://localhost:8880` by default), with an `Authorization: Bearer` header only when its `api_key_env` names a set variable; its errors name the status and the server's origin, never the answer's body, a header or the token. See [Voice-over](outputs.md#voice-over).

## Recorded demos

A [recorded demo](outputs.md#recorded-demos) runs browser steps on your preview deployment while logged in with the demo account, so who writes the steps matters.

- **Only a person writes steps.** They come from `outputs.demos.flows` in the config file, or, only when `outputs.demos.from_pull_requests` is on, from a `demo:` block in the body of one of the item's pull or merge requests. A model only ever names a flow id, which is kept only when the config has that flow, and the reply type it fills has no place for a step. Commit messages, tickets, comments, pull request titles, item text and any other collected text are never read for steps. A test runs hostile blocks and step-shaped text through every kind of collected text and a model reply, and checks that the renderer receives only the config's steps.
- **Reading pull request bodies is off by default.** The forge cannot tell whether the author or a maintainer wrote a body's text, and anyone who can edit it would choose what the demo account clicks. Turn it on only when everyone who can edit your pull requests may drive the demo account. A `demo: <flow id>` line naming a configured flow is read either way: it chooses among your own flows only.
- **A pull request's block is parsed strictly, all or nothing.** At most 4 KB of YAML with no anchors or repeated keys, read only from a shown pull or merge request (never a security, embargoed or excluded one), with every step matching the step schema exactly. One fault drops the whole block, and a body with two blocks gives none.
- **Steps stay on the preview.** A `goto` is a path only, checked in the core and again in the renderer, and resolved on the preview's own origin. Every request the recording's pages make to another origin is refused before it is sent, a redirect is never followed off the origin (a page that tries stops the flow), WebSockets to another origin are closed, and service workers are off. Selectors are CSS or the `text=`, `role=`, `data-testid=` and `css=` engines; `internal:`, `xpath=` and the other engines are refused. A flow has at most 12 steps, 10 seconds a step and `max_seconds` (at most 20) in all.
- **The demo account by env var name.** It logs in as for screenshots, in a context that is not recorded, and is typed only into a login page on the preview's origin. Errors are rebuilt with the account, every typed value and the preview's path removed. A typed `fill` value is shown in the recording, so it must never be a secret.
- **Recordings are files, not commands.** The recording's name is a slug of the item's id, never of any text. ffmpeg reads it under a fixed name with a fixed filter; only numbers (its length and the zoom's focus, each checked) reach the command line, and a clip's sidecar may name a recording only under `video/demos/`, inside the bundle, through no link. The studio cannot add or change a flow or turn on `from_pull_requests`.

## Plugins

- First-party plugins are bundled with the CLI.
- A plugin from npm, and a custom image template, are code from your own project that runs with the same access as the tool. Install only what you trust.
- An `exec` plugin is started with an argument list taken from the config file only, with a minimal environment: `PATH`, `HOME`, locale and temp variables, plus the variables its `*_env` settings and `env` option name. It is killed on timeout.
- Paths in the config (templates, fonts, logo, voice examples, voice profile, changelog template) must be relative and stay inside the repository; symlinks leading outside are refused.

## The studio

The studio listens on `127.0.0.1` by default. Even there, its API needs a credential: a random token (256 bits) made each time the studio starts, carried once in the link it prints and traded for an HttpOnly, SameSite=Strict cookie, or sent as `Authorization: Bearer <token>`. A request without it gets 401. The browser also sends the cookie to other servers on `127.0.0.1` it visits, whatever their port, so a local server opened in the same browser while the studio runs could receive it. The token is printed to the terminal that started the studio and nowhere else; it is never logged, written to a bundle, put in the arguments of the program that opens the browser, or returned to a coding agent (see [MCP server](mcp.md#safety)). To open the browser, the studio writes a page holding the token into a new temporary folder only you can open (mode 700, the file 600), opens that page, and deletes it once used or when the studio stops.

Listening on any other address requires a password in `STUDIO_PASSWORD`, which is then the credential on every request. Requests whose `Host` or `Origin` header does not name the bound address or a name given with `--allowed-host`, and cross-site API requests, are answered 403, which blocks DNS rebinding and requests from other web pages. Every answer carries `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`, so another page cannot show the studio in a frame and lead you to click in it.

The studio speaks plain HTTP. On a non-loopback address the password crosses the network in the clear and can be read by anyone watching the traffic; the studio warns when it starts this way. To reach it from another computer, put a reverse proxy that ends TLS in front of it and name the proxy with `--allowed-host` (see [Studio](studio.md#behind-a-tls-proxy)).

## Downloads

The GitHub Action verifies the executable against checksums committed with the action, on every run including a cache hit, and the install snippet against the release's `SHA256SUMS`; both refuse to run it on a mismatch: see [GitHub Action](action.md#checksum-verification) and [any CI](ci.md).

## Verify what you download

Every release channel can be checked against the workflow that built it. The commands below use cosign 3 or later.

**npm.** The packages are published with trusted publishing and a provenance attestation. In a project that installed them, check the registry signatures and attestations:

```sh
npm audit signatures
```

**Container image.** The image is built by the shared `container-build.yml` workflow in `krypsis-io/.github`, which this repository calls, and signed keylessly with cosign. For a reusable workflow the certificate's identity is the called workflow at the ref it was called with (this repository calls it at `main`), not this repository's `docker.yml`, so match the called workflow with a pattern and check the calling repository separately:

```sh
cosign verify ghcr.io/cwaits6/justshipped:<version> \
  --certificate-identity-regexp '^https://github\.com/krypsis-io/\.github/\.github/workflows/container-build\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository cwaits6/justshipped
```

**Executables.** `binaries.yml` attaches the executables and `SHA256SUMS` to the release, then calls the shared `sign-release-assets.yml` workflow in `krypsis-io/.github`, which signs `SHA256SUMS` keylessly with cosign and attaches `SHA256SUMS.sigstore.json`. `SHA256SUMS` lists every executable, so one signature covers them all. As with the image, the certificate's identity is the called workflow at the ref this repository calls it with, so match it with a pattern and check the calling repository separately. Download `SHA256SUMS`, `SHA256SUMS.sigstore.json` and the executables you want from the release into one folder, then:

```sh
cosign verify-blob SHA256SUMS \
  --bundle SHA256SUMS.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/krypsis-io/\.github/\.github/workflows/sign-release-assets\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository cwaits6/justshipped \
  && sha256sum -c --ignore-missing SHA256SUMS
```

To also check which release the signature was made for, add `--certificate-github-workflow-ref refs/tags/<version>`. That holds for the run a published release starts; if the owner rebuilt the assets by hand with `workflow_dispatch`, the certificate records the branch it was dispatched on (normally `refs/heads/main`) instead. The `&&` runs the checksum check only when the signature is valid: a `SHA256SUMS` that fails verification proves nothing. On macOS, use `shasum -a 256 -c` in place of `sha256sum -c`.
