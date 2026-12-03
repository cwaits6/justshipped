# Decisions

Settled design decisions. Change one only on purpose, and record the change here.

## Product

| Topic | Decision |
| --- | --- |
| Purpose | Turn a release's commits, PRs, and tickets into plain-language public material in the app's own voice. |
| Users, in priority order | Indie and solo developers; open source maintainers; small teams with a marketing or community person. |
| Review | A person reviews everything before it goes public. Scheduler targets only create drafts or needs-approval posts. Nothing is ever posted live. |
| Hosting | None. No accounts, no billing, no telemetry. Users bring their own AI key. |
| Source of truth | The release bundle folder. Hosts and schedulers are targets, not storage. |
| Not a developer changelog | Tools like release-please keep writing `CHANGELOG.md`; Just Shipped reads it as extra input. |

## Outputs

- Public changelog entry; longer post for important releases; one social post per channel
- Forge Release body (GitHub, GitLab, Gitea/Forgejo)
- App Store and Play "What's New" text (4000 and 500 characters)
- `whats-new.json` plus RSS/Atom feed
- Email or newsletter snippet
- Contributor credits, toggled per output (on for the Release body, off for changelog and social by default)
- Branded images from templates; optional screenshots
- Languages: English at launch; the schema carries `languages` and bundle files are keyed by language from the start.

## Release flow

1. **Preview** when a release PR opens or updates: release-please, Changesets, semantic-release (via `--dry-run` on PRs to the default branch), or a `release:preview` label. The bundle's text goes on its own branch, `justshipped/<version>`, never on the release tool's branch. A sticky comment on the release PR shows the preview.
2. **Refine** on GitHub, or locally in the studio, whose **Push to release** button commits and pushes with plain git and local credentials. Manual commit and push also work.
3. **Ship** when the release is published: re-render images from sidecars, write the Release body, attach the full bundle zip as a release asset, create scheduler drafts, delete the bundle branch.

Nothing is committed to the default branch unless the user configures `copy:`. Single-shot mode (no preview) is supported for repos without a release PR.

Human edits survive regeneration: the bundle stores a hash of each generated file, and a changed file becomes a text override. The preview comment lists files kept for this reason, with a checklist to force regeneration.

Re-runs are idempotent per app and version everywhere: PR, Release body, and scheduler drafts are updated, never duplicated.

## Versions and ranges

- `v`-prefixed and bare semver tags
- Monorepos: tag patterns (`web@*`, `api/v*`) plus path filters
- Untagged continuous deployment: by date range, or "since last run" using a marker ref (default `justshipped/<app>/last`); versions default to dates such as `2026.11.30`
- Mobile build numbers that differ from tags
- Squash-merge and merge-commit histories
- Stable releases diff against the previous stable tag; pre-releases against the previous tag of any kind. Pre-release bundles are flagged and skip social and store outputs by default.

## Classification

Order, first decision wins: human overrides, labels, rules, AI. Security changes (label or type, CVE/GHSA references, security paths) are always folded into a fixed security line and their details are never sent to the writing model. An embargo label excludes a change until it is removed. Collected text is treated as untrusted data in every prompt.

## AI

- Vercel AI SDK with structured output and Zod schemas
- Providers: Anthropic (default), OpenAI, Google, OpenRouter, Ollama. `openai` with `base_url` covers any endpoint that serves the OpenAI Responses API (Azure AI Foundry, self-hosted gateways). Ollama defaults to `http://localhost:11434` and needs no key.
- In CI, AI needs a provider key secret. With no key, the run falls back to rules-only output with one warning.
- A local agent CLI provider, `claude-code`, ships in milestone 2: it runs the user's installed CLI on their own subscription with no API key (API credential variables are not passed to it), sends prompts on stdin, and turns the CLI's tools off. Other agent CLIs come later.
- `--no-ai` produces usable rules-only output
- Per-run token cap; estimated cost reported in the preview comment
- Diffs are not sent by default
- Voice comes from config plus `voice.examples`: past notes used as few-shot examples

## Engineering

| Topic | Decision |
| --- | --- |
| License | Apache 2.0, with `NOTICE` and SPDX headers |
| Language | TypeScript, strict |
| Runtime | Bun for development and packaging; the core, SDK, plugins, and CLI source also run on Node 22+ (Node 20 reached end of life in April 2026) with web-standard APIs only. Enforced by `check:boundaries`. |
| Distribution | Single-file executables (linux x64/arm64, darwin x64/arm64, windows x64), npm `justshipped` (with `npx`), Docker image with Chromium |
| Executables and Action | `binaries.yml` builds the executables when a release is published and uploads them with `SHA256SUMS` to that existing release; it never creates or publishes one. The composite action at the repo root installs them through `action/install.sh`, which refuses to install on a checksum mismatch. |
| Config | Optional `justshipped.config.yaml`; with no config, values are inferred from the repo |
| Validation | Zod, with exported JSON Schema for config, `release.json`, and the exec plugin protocol |
| Studio | Small HTTP server in the CLI plus a React SPA embedded in the executable; no database |
| Images | Satori plus `@resvg/resvg-wasm` |
| Screenshots | Playwright, as an optional renderer |
| Tests | Vitest; no network, no real keys |
| CI | GitHub Actions on a public repo |
| Commits | Conventional commits from the first commit, enforced in CI on the PR title and every commit. Squash merges only; the PR title becomes the commit on main. release-please writes this repo's `CHANGELOG.md` and versions the CLI, SDK, and core together under one `vX.Y.Z` tag. |
| Dogfooding | Just Shipped writes its own public release notes starting at milestone 3 |
| Quality checks | A pinned set of public repos as an eval set, and a manual LLM-judge script. Neither runs in CI. |
| npm | `justshipped` plus the `@justshipped` scope. `just-shipped` needs no reservation: npm blocks names that differ only by punctuation. |

## Images

| Topic | Decision |
| --- | --- |
| Rendering | `plugins/renderer-satori`: Satori turns a template's element tree into SVG with text drawn as paths, and `@resvg/resvg-wasm` turns the SVG into PNG. WASM only, no native add-ons. |
| Embedded assets | The resvg WASM, the vendored fonts (Inter and JetBrains Mono, static TTF, SIL OFL) and the default template sources are string constants in `src/assets.generated.ts`, written by `bun run gen:assets` in the package and checked in. The renderer loads everything from those bytes and never from a file beside the program, so it works the same on Node, on Bun and inside a single-file executable. A test fails when the generated file is stale. |
| Templates | `.tsx`/`.jsx` files exporting `meta` (`{ id, width, height, fields }`) and a default function `({ fields, brand }) => JSX`. They are transpiled with sucrase (classic pragma `h`) and evaluated with `h`, `Fragment` and a module shell in scope: `require` and `import()` throw, and `process`, `globalThis`, `fetch` and the other I/O globals are shadowed as `undefined`, so a template cannot import modules or reach the network. Templates are trusted code from the app's own repo: the narrow scope keeps them self-contained and is not a sandbox. |
| Paths | A custom template, brand font or logo path is relative to the repo and confined to it: absolute paths, `..` and symlinks that lead outside are refused before the file is read. |
| Network | A render never fetches. Image fields, `<img>` sources, inline-SVG `<image>` hrefs and `url()` in styles or `tw` classes must be data URLs, checked before Satori runs (Satori would otherwise do its own DNS lookup and fetch). Characters no bundled font covers, such as emoji, draw as the missing glyph. |
| Brand | Defaults come from the core's brand module (Ink background, Paper text, Mint accent); an app's `brand` config (colors, fonts, logo) replaces them. The sidecar's `brandHash` covers colors, font names and the bytes of font and logo files. |

## Milestones

1. **Foundation.** Skeleton, schemas, git source, every tag and release shape, rules including security and embargo, zero-config inference, `--no-ai`, bundle IO.
2. **AI writing.** Model plugin, classify, group, write, checker, overrides with hashes, token cap, all text outputs.
3. **GitHub release flow.** Binaries, GitHub Action, release-PR detection, preview comment, bundle branch, Release body, bundle zip. Dogfooding and first public 0.x.
4. **Studio and images.** All screens, Push to release, templates, `render`.
5. **Reach.** GitLab, Gitea/Forgejo, Linear, Docker, GitLab component, generic targets, tier 1 schedulers.
6. **Polish to v1.0.** Screenshots, `init`, `doctor`, `plugins`, settings, docs, plugin guide, eval set.

## Repo structure (milestone 1)

| Topic | Decision |
| --- | --- |
| Layout | Bun workspaces: `packages/sdk` (`@justshipped/sdk`), `packages/core` (private, bundled), `packages/cli` (`justshipped`), `plugins/<kind>-<name>`, `scripts/` (Bun-only tooling). |
| Schemas | Zod 4 sources in the SDK; JSON Schema generated with `z.toJSONSchema` into `packages/sdk/schemas/` and checked for freshness in CI. |
| Lint and format | Biome (one tool, fast). Markdown is not formatted. |
| Tests | Vitest, run on Node 22/24/26 and on Bun in CI. |
| Packaging | `bun build --target=node` for the npm CLI; `bun build --compile` for executables. |
| Dependency updates | Renovate, extending the owner's shared config. |
| Reading Markdown | Parse READMEs with `mdast-util-from-markdown` (CommonMark plus GFM and front matter), never hand-written line scanning: a renderer's view of headings and paragraphs has too many edge cases to re-derive. |
| Reviews | CodeRabbit with path instructions for runtime, untrusted-input, drafts-only, and app-agnostic rules. |
| Pipeline wiring | Each `generate` stage is a typed function in `packages/core/src/generate` (plus the existing config, range, classify, and bundle modules); the CLI only parses arguments and prints. The CLI passes the first-party plugins it bundles into the pipeline, which matches them to `sources` and `targets` by id (see "Plugin registry"). The core never imports a plugin package. |
| Rules-only output | With no AI, each public change that is not folded, security, or excluded becomes its own item, titled with its conventional description. `release.paths`, each a folder or a glob, is each source's default `paths` setting. |
| Bundle branch commits | The bundle branch is a history of its own (its first commit has no parent). Each commit is built with git plumbing against a temporary index and pushed without force, so the working tree, the index, `HEAD`, and every other branch are never touched, and a concurrent human edit is never overwritten. Only the bundle's text files are committed. |
| Linking | When a pull request and the commits it covers are both collected, the pull request is the change that is classified and listed. Each covered commit stays in the bundle, excluded from every output, with rule `covered-by-pr`. A commit is covered when the pull request links it or its squash subject names the pull request. |
| Docker image | `Dockerfile` at the repo root, two stages: a Bun stage cross-compiles the Linux executable from source (so the image builds without a release), and Playwright's official image, which carries Chromium for screenshots, receives it. Both bases are pinned by digest. The image runs as the base image's non-root `pwuser` with `WORKDIR /work` and `ENTRYPOINT ["justshipped"]`, and marks every directory safe for git because the mounted repository belongs to the host's user. `docker.yml` builds and tests it on pull requests without pushing, and pushes `ghcr.io/cwaits6/justshipped:<version>` (and `:latest`, except for a pre-release) for amd64 and arm64 only when a release is published. |
| GitLab component | `templates/gitlab/justshipped.yml`, a CI/CD component that runs the image and saves `releases/` as an artifact. A structure test in `scripts/` checks it in every test run. Publishing to the GitLab catalog is the owner's step. |
| Release target | The GitHub Release target only updates a release that already exists (body and one zip asset); it never creates or publishes one. Its part of the body sits between `<!-- justshipped:start -->` and `<!-- justshipped:end -->` markers, replaced in place on a re-run. A first-party target plugin may import the core (bundle reading, zip, Release body); the core still never imports a plugin package. |
| AI SDK model plugin | One plugin, `ai-sdk`, serves every API provider. Ollama is reached through its OpenAI-compatible `/v1` endpoint; OpenAI through the Responses API. `ctx.fetch` owns retries, so the AI SDK's own retries are off. Provider errors are rebuilt from redacted text and never carry the original error, which holds request headers. |
| Webhook target | One `POST` per release with `WebhookPayload` (in the SDK, with generated JSON Schema): `release.json` whole, the text outputs, and images as URLs or base64 by setting. The body is serialized once and those bytes are signed: `X-Justshipped-Signature: sha256=<hex>`, HMAC-SHA256 with Web Crypto, keyed with the secret named by `secret_env` (unsigned when none is set). `Idempotency-Key` is `justshipped-<app>-<version>`. The URL must be `https` (plain `http` only to localhost) with no credentials, and a redirect fails the delivery. Logs and errors name the URL's origin only. Documented in `docs/webhook.md`. |
| Exec host | `execPlugin` in `packages/core/src/plugins` turns a command into a plugin of any kind. Each call spawns the argv array with no shell, writes one `ExecRequest` on stdin, and reads one `ExecResponse` from stdout, validated along with the method's result. Stderr lines go to the logger; stdout is never quoted in an error. The child gets a minimal environment (`PATH`, `HOME`, locale, temp folder and their Windows equivalents, plus the variables its top-level `*_env` settings and the `env` option name), never the whole one, and nothing from it goes in the request. Stdout is capped at 64 MiB by default. Default timeout 120 s; on POSIX the child leads its own process group, killed on timeout, on abort, and when the call settles. |
| Model selection | The CLI passes the model plugins it bundles (`ai-sdk`, `claude-code`) and the default model table into the pipeline, the same way it passes sources; the core's `selectModel` matches them to `model.provider` by id. With no provider set, the first of `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENROUTER_API_KEY` that is set picks the provider (a set `model.api_key_env` with no provider means Anthropic); with none, the run is rules-only with one warning and exits 0. Only a provider named in the config whose key is missing is an error (exit 5). `claude-code` with no model id uses the CLI's own default, recorded as `default` in `release.json`. |
| AI stages | Rules, then AI classification of what the rules leave open, then grouping (both on the classify model), then writing (the write model). One token budget, capped at `model.max_tokens`, is shared by every stage. The cap is checked before each model call, not enforced inside one, so the call that crosses it finishes and the recorded total can end above the cap; after that the remaining stages run by rules with a warning, and `release.json` still records the model and the tokens spent. A rules-only run goes through the same write stage with no model, so every enabled output except the post is still written. |
| Generated text files | `changelog.md`, `post.md`, `social/<channel>.md`, `store/app-store.txt`, `store/play.txt`, `email.md`, `whats-new.json` and `feed.xml` (Atom). All of them are hashed, so an edit to any of them becomes a text override. The feed lists this release and the app's other bundles under `bundle_dir`, newest 20. |
| Stale bundle files | A regeneration deletes each file the previous bundle generated (a key of its `fileHashes`) that the new run does not produce, after the new `release.json` is written. Without `--fresh`, a file a person edited stays, still hashed; `--fresh` deletes it too. A file the bundle did not generate, a symlink or a path through one, and anything outside the bundle folder are never deleted. `--dry-run` deletes nothing and lists what a real run would remove. |
| Data retention | The `ai-sdk` plugin sends OpenAI `store: false`, so OpenAI does not store the response for later retrieval. That is all it does: it does not turn off a provider's own abuse-monitoring logs, which can keep prompts and replies for a time (up to 30 days at OpenAI by default). |
| Release flow commands | `justshipped preview` and `justshipped ship` read the GitHub event (`GITHUB_EVENT_PATH`, `GITHUB_EVENT_NAME`) and do nothing, with exit 0, on an event that is not theirs, so a workflow can call them on every event. `justshipped publish [bundle] --to <id,...> [--plan]` runs configured targets on a bundle on disk. Their steps are typed functions in `packages/core/src/generate` (`preview`, `ship`, `publishTargets`); the CLI passes in the source and target plugins it bundles. `ship` runs the GitHub Release target first (the config's first `github-release` entry, whatever its id) and then every other target the config lists; a target that fails stops the run, and the bundle, with its `published.json` when an earlier target wrote one, is committed to the bundle branch (created when there was none), so a re-run from a fresh checkout finds what the earlier targets made and updates it, and a Release whose body was written before its target failed is not taken for a finished ship. For an untagged release that commit's message carries a `Justshipped-Marker` trailer naming the commit the bundle ends at, and the run that finishes the ship moves the marker there. After a successful ship the branch and the file are gone: a manual re-ship of the same version creates scheduler drafts again unless the config's `existing` names them. `ship` refuses a `pull-request` target on the released GitHub repository whose branch is the bundle branch. |
| Bundle branch at preview | Before generating, `preview` writes the bundle branch's text files into the bundle folder, so a file a person edited there no longer matches its hash and becomes a text override. The push then names the tip it restored from and is refused if the branch moved meanwhile. A ticked "Regenerate" box in the comment drops that file's text override for the run. |
| Bundle branch at ship | When `justshipped/<version>` exists, `ship` restores it and publishes the bundle exactly as it is there, with no regeneration, so an edit made after the last preview is what ships. With no branch it generates the bundle in the same run, ending at the release's tag, unless the published release's body already holds the `<!-- justshipped:start -->` section: then it was shipped before and the run does nothing, so a re-run never replaces reviewed notes. A manual run (`workflow_dispatch`) or `publish` writes them again. The branch is deleted only after every target succeeded. |
| Preview comment author | The comment is read and updated only when its author is the login given by `--bot` (default `github-actions[bot]`), whose noreply address also signs the bundle branch commits. A comment by anyone else that copies the marker is ignored. |
| GitHub source | A `github` source with no `repo` gets it from `GITHUB_REPOSITORY`, else the `origin` remote. With no `sources` configured, the GitHub source is added after `git` only when `origin` is on github.com and `GITHUB_TOKEN` is set, so a local run with no token stays off the network. Collected changes then go through the linking step. |
| Release-tool notes | The release tool's changelog section for the version goes to the writing model in its own data block, as untrusted background. It is left out when the release has a security, embargoed or skipped change, because the tool's notes repeat every commit subject. |
| `published.json` | After a publish, `published.json` in the bundle holds `{ schemaVersion: 1, targets: { <id>: { publishedAt, links, ids } } }`. A re-run replaces its own target's entry and keeps the others. It is not a generated file: it has no hash and regeneration leaves it alone. Before a target runs, the `ids` it recorded there are merged under its `existing` setting (what the config sets wins, key by key), which is how a scheduler updates its drafts instead of making new ones; a target whose settings refuse that `existing` runs as configured. Two `targets` entries may not share an id. The CLI and the studio read and write this one format (through the core's `parsePublished` and `publishedText`), and a link or id shaped like a credential is dropped before it is stored or shown. |
| Dogfooding workflow | `.github/workflows/justshipped.yml` previews on release-please's PR and ships when the release is published, running the CLI from source until a release carries executables. It needs no secret: runs are rules-only until an `ANTHROPIC_API_KEY` secret is added. |
| Plugin registry | `packages/cli/src/registry.ts` lists every first-party source, model and target; a test reads `plugins/` and fails when one is missing. The core's `resolvePluginEntry` turns a `sources` or `targets` entry into a plugin: `plugin: exec` goes through the exec host with the entry's `command` (an argv array from the config file only; `timeout_ms`, `env`, `max_output_bytes`, `capabilities` configure the host and the rest of the entry is the plugin's settings), a first-party id is matched from the registry, and any other name is handed to a loader the CLI injects. |
| Third-party plugins | A name that is not first-party must be an npm package name (no path or URL). It is resolved from the project's `node_modules`, or the nearest one above it, and loaded with dynamic `import()` under Node and Bun; its default export (or `plugin`) must be a plugin of the kind asked for. The single-file executable has no `node_modules`: it is detected by its module address in Bun's embedded filesystem and stops with an error pointing to the exec protocol. A plugin from npm is trusted code, like the config that names it. |
| Forge inference | A `gitlab` entry with no `project`, and a `gitea` entry with no `repo`, get it and a missing `host` from the forge's own CI variables (`CI_PROJECT_PATH`, `CI_SERVER_URL`; `GITHUB_REPOSITORY`, `GITHUB_SERVER_URL` under `GITEA_ACTIONS` or `FORGEJO_ACTIONS`), else from the `origin` remote (https on its host, keeping the port only when `origin` is itself an https address). With no `sources` configured, one forge source is added after `git`, and only with its token set: GitHub for a github.com origin, GitLab for gitlab.com or inside GitLab CI on the origin's host (`GITLAB_TOKEN`), Gitea for codeberg.org or inside Gitea or Forgejo Actions (`GITEA_TOKEN`). Any other self-hosted address is not guessed from its name and needs an entry. The token is sent to the host, so a host is never guessed for an entry that names its own `project` or `repo` (GitLab then means gitlab.com, the plugin's default; Gitea needs `host`), and nothing is taken for GitLab or Gitea from an origin on another known forge (github.com, codeberg.org for GitLab, gitlab.com for Gitea). |
| Tickets | A source that has a `resolveTickets` function (Linear) is handed, after every source has collected, the ticket references found in the collected changes for its `team` keys, and returns ticket changes linked to the changes that named them. Linking also ties a ticket to the pull request covering a commit that named it. A ticket takes the whole classification of a security, embargoed or excluded change it links to (rule `ticket-of-change`), before any model call, so its text is hidden with that change. In rules-only output a ticket never makes an item: it joins the item of the first listed change it links to. |
| Drafts-only contract | `packages/cli/src/drafts-only.contract.test.ts` imports every `plugins/target-*` package, treats each target as a scheduler unless it is on a short list of named non-schedulers, and runs plan, create and update against a recording `fetch`. It fails on a request to another origin, a write outside the service's draft endpoints, a body or query key that schedules, publishes or queues, or a missing draft marker. A new scheduler without a recorded service fails the suite. |
| Visuals stage | After the text is written, `generate` plans one image per social post: the first `outputs.social.image_templates` entry (else `feature-card`) for the item of highest importance, the first listed on a tie, as `images/<template>-<n>.png` with its sidecar `images/<template>-<n>.json`. The file name comes from the template's id, or a custom template's file name reduced to letters, digits and dashes; item text only ever goes into the job's fields. The sidecar is a generated text file like the others, so a person's edit of it is kept and is what gets drawn. Images are listed in `outputs.images` and in each social output's `images`. The CLI hands the pipeline the renderer, its sidecar function and each shipped template's size; the core never imports the renderer. With no renderer the run warns once and writes no image; an image that fails to draw is left out with a warning. `--dry-run` draws nothing. |
| `render` and ship | `justshipped render [bundle]` (a folder or a version, else the newest bundle) and `ship`, after it restores the bundle branch, call the core's `renderBundle`: every image `release.json` lists, every PNG with a sidecar beside it, and every other `.json` file that holds a render job is drawn again and written through `writeBundle`. The bundle branch carries sidecars and no PNGs, so this is what puts the images in the zip. |
| Embedded studio UI | `scripts/build.ts` runs the UI build, writes its files as base64 into `packages/cli/src/ui-assets.generated.ts`, builds the Node bundle or the executables, and puts the checked-in empty module back, so lint, typecheck and tests need no build. A built CLI serves the UI from those bytes and looks for no file; run from source it reads `packages/studio-ui/dist`. The renderer's WASM, fonts and templates are embedded by the renderer package itself. |
| Studio command | `justshipped studio` serves `createStudioApp` with `@hono/node-server` (`node:http`, on Node and on Bun), passes it every plugin in the CLI registry plus the third-party loader, so `exec` and npm targets resolve as they do for `publish`, and hands it `STUDIO_PASSWORD` by value. `--open` starts the platform's opener with an argv array, never when `CI=true`. The studio reads `published.json` through the core's `readPublished`: one it cannot read fails the plan or publish and is left as it is. |
| Browser smoke test | `packages/cli/src/e2e/studio-smoke.e2e.ts` drives the built CLI's studio in Chromium with Playwright. Its file name keeps it out of `bun run verify` and `bun run test:bun`; the `studio-smoke` CI job installs the browser and runs it with its own Vitest config. |
| Agent guide | `AGENTS.md` (and `CLAUDE.md` pointing at it). Archon runs can't see `local/`, so tickets and these docs must be self-contained. |

## Studio UI

| Topic | Decision |
| --- | --- |
| Package | `packages/studio-ui` (`@justshipped/studio-ui`, private): React and Vite, built to `packages/studio-ui/dist` by `bun run build:ui`. Vite and React stay inside this package. It has its own `tsconfig.json` (DOM and JSX), which the root `typecheck` runs; the root tsconfig excludes it. |
| Server calls | Only `src/api.ts` calls `fetch`, always with a path relative to the page. Tests mock that module. |
| No external requests | Inter and JetBrains Mono are committed as woff2 files with their licenses, not downloaded by the build. Images in changelog Markdown are shown as their alt text. A test builds the app and fails on any URL outside a short list of names that are never requested (XML namespaces, addresses in library error messages). |
| Collected text | Rendered as text or through the Markdown tree with raw HTML dropped; only `http(s)` URLs become links. |
| Tests | Vitest with Testing Library on jsdom, chosen per file with `// @vitest-environment jsdom`, inside the root Vitest run on Node and Bun. |
| Views | No router or state library: the view is read from the URL hash (`#/releases/<version>/<tab>`, `#/settings`). |
| Settings forms | The Settings screen draws each configured source, target and model plugin's form from its JSON Schema with a small renderer of its own, no form library. It understands strings, numbers, booleans, string enums, lists of strings (one per line), nested objects and `X or null`; any other shape is shown as a setting to edit in the config file. App, voice, brand and rules use the same renderer over schemas written in the UI. A key ending `_env` is an environment variable name, shown with a "set" or "not set" badge from `/api/env-status`; no value reaches the browser. Save sends only what changed (`null` for a cleared setting, a changed list whole), so defaults and inferred values the server filled in are not written to the config file. Problems are shown at the field, from a check in the browser and from the server's `issues`. Brand colors are checked against WCAG AA (4.5:1) on the ink background, with the `brand/BRAND.md` palette standing in for unset colors; a failure is a warning and does not block saving. |

## Studio server

| Topic | Decision |
| --- | --- |
| Package | `packages/studio-server` (`@justshipped/studio-server`, private): `createStudioApp(options)` returns a Hono app with the API under `/api` and the UI's files everywhere else. It has no server adapter of its own; the CLI picks one. Routes and payloads follow `packages/studio-ui/src/api.ts`. |
| Same code as generate | Every route reads and writes the bundle folder through the core (`readBundle`, `writeBundle`, `detectEdits`, `safeJoin`, `zipBundle`, `generate`, `writeRelease`, `pushBundle`). A saved file is written and then found by edit detection, so it is stored as the same text override an edit in any editor becomes. Removing a text override records the file's text as it is now as the generated text, so edit detection does not make the override again and the next `generate` replaces the file. Requests that write, and the zip download, run one at a time. A file holding text shaped like a credential is left out of the bundle's text files and refused by the file route, which reads binary files and UTF-16 text for it too; a `release.json` holding such text is not shown. |
| Address checks | The default host is `127.0.0.1`. A request whose `Host` header, or `Origin` header when present, does not name a loopback address, the bound host or an `allowedHosts` entry (and the port, when one is given) is answered 403. With no port given, an `Origin` must still name the port the `Host` header does, so a page served by another program on the same computer is refused. An API request whose `Sec-Fetch-Site` is present and is not `same-origin` or `none` is answered 403 too, since a cross-site `<img>` or `<script>` sends no `Origin`. This is the guard against DNS rebinding and cross-site requests. API request bodies over twice the 2 MiB text limit (plus 64 KiB) are answered 413. A bundle folder reached through a symlink below the repository directory is refused. |
| Password | Creating the app for a non-loopback host with no password throws. The CLI passes `STUDIO_PASSWORD` by value; the server never reads the environment for it. With a password, every request, static files included, needs it as HTTP Basic (any user name) or a bearer token; it is compared in constant time. |
| Sorting | An override patch also updates the touched change's classification in `release.json` to what the core's human decision gives on the next run, so the board shows the move before the text is rewritten. Security and embargoed changes cannot be overridden. |
| Regenerate | `all` is the core's `generate` for the bundle's own version and range. One output goes through the write stage with the config narrowed to that output; one changelog block goes through one model call. The instruction, preset or free text, only ever appears inside a data block. The result is saved as an edit, so a later run keeps it. With no model, or when the model fails, one output or one block is left unchanged; `all` does what `generate` does and writes by rules only. A change a person moved to another audience or folded after its item was made is handed to the write stage as excluded, so one output rewritten before the next full run leaves it out. |
| `published.json` | The same file `justshipped publish` and `ship` write (`{ schemaVersion: 1, targets: { <target id>: { publishedAt, links, ids } } }`, see the core `published.json` row) in the bundle folder, written when a target publishes from the studio, so a draft made in one place is updated, not duplicated, by the other. It is not a generated file (no hash), so a regeneration never removes it. Its `ids` are handed back to the target as `existing` on the next plan or publish, when the target's settings accept that key. A link or id shaped like a credential is dropped before it is stored or returned, as is such text in a plan; only `links` and `ids` are returned from a publish. |
| Sidecars | The sidecar of `<name>.png` is `<name>.json` beside it (`template`, `fields`, `width`, `height`). Render calls the first renderer plugin for each pair and writes the image through `writeBundle`. |
| Config edits | `PATCH /api/config` merges a JSON object into the config file (`null` removes a key), validates the result with `Config` before writing, and edits YAML through its document so comments stay. A patch holding text shaped like a credential is refused, and a config holding such text is not returned by `GET /api/config`. A refused change answers 400 with `issues`, a list of `{ path, message }` with the setting's dot path, beside the `error` text. |
| Env status | `GET /api/env-status` answers `{ <NAME>: boolean }` for every string under a key ending `_env` in the config, plus the default name of each `*_env` setting of the plugins its sources and targets name, and, when `model.api_key_env` is not set, the key variable the model falls back to (the provider's, or every default with no provider). A name that is not shaped like a variable name, or that is shaped like a credential, is neither looked up nor returned. A value is read only to see that it is not empty and never leaves the server. |
