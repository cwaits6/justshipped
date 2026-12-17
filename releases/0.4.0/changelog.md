---
app: Just Shipped
version: 0.4.0
date: 2026-12-17
---

## New

- One config for every app in a monorepo

  An optional apps: list lets one config cover many apps. The generate and check commands run each app in turn, or only the ones you name with a repeatable --app <id>. One failing app does not stop the rest. The preview and ship commands, and other bundle commands, refuse and tell you to use --config per app.
- Voice-over for clips with a Kokoro server

  Clips can now read each item's summary aloud and mix it in. Turn on voice-over in the video outputs settings and use the new kokoro voice plugin, which talks to a Kokoro-FastAPI server you run yourself. New settings cover the maximum text length, the format (mp3 or wav) and how audio fits the clip. With no plugin configured, you get one warning and clips without voice-over.
- Read-only launch kit page for a release

  The new justshipped kit [bundle] command builds a static, read-only page of every piece, its images, readiness findings and the launch checklist. The GitHub Action gets a launch-kit input that uploads the page as an artifact. The command refuses to write into your changelog site folder.
- Alt text, threads, draft links and Loops engagement

  Images now get alt text written by rules. You can turn it off with the alt text setting under outputs.images. The outputs.social.threads setting lets a channel send a thread as one draft. Schedulers record a draft link in published.json, and Loops can report engagement.
- Start releases in the studio, manage changes from the CLI

  The studio gets a New release button, and Settings can add a source or target from first-party plugins. The CLI gets justshipped change list|move and justshipped image list|design|words, which record the same edits the studio does.
- Preview works out the next version

  With no version given or detected, preview infers the next one from conventional commits since the last semver tag. Turn it off with --no-infer-version or the infer-version setting under release. The preview comment's table now nests covered commits and issues under their pull request. Set the change table setting under review to flat to keep the old table.
- Readiness gate and approve from the pull request

  ship --check and publish --check can block a send on readiness findings, exiting 7. The pull request settings under review let people with write access approve pieces from a review, or with /justshipped approve <piece>. An opt-in review.status posts a commit status with readiness counts.
- Keep unchanged pieces and retry rules fallbacks

  Pieces whose inputs have not changed now keep their text. Control this with the unchanged pieces setting under review, or generate --unchanged-pieces for one run. generate --retry-fallbacks calls the model only for files written by rules. The new justshipped rewrite <piece>... [--instruction] rewrites single pieces.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body now seeds that change's text in every piece. A note that is only none, internal, n/a or skip keeps the change out of public notes. Tune this with the new author note settings under rules.
- List scheduler channels from the CLI

  justshipped channels <target> uses the target's configured key to list its channels or accounts and prints YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.
- Diff limits in Settings and visible text hints

  Settings → Model now has a Diff limits group for the per-file, per-change and per-run limits. When sending diffs is on, the writer also gets a short list of user-visible text from the diff, such as changed button labels and routes. The visible text settings under model turn it on or off and cap the list per change.
- New changelog-file and fastlane targets

  The changelog-file target keeps a rolling changelog in a docs site, in md or mdx format. The fastlane target writes store text into fastlane folders and checks it against store limits first. Both only write files and make no network calls.
- Search and filter on the changelog site

  Changelog site index pages now have a search box and area, version and month filters. They run in the browser and are on by default. Turn them off with --no-search or the outputs.site.search setting.
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands print one line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model without calling it.
- Request changes from the CLI and approve whole kits

  justshipped review request-changes <piece>... records changes requested the way the studio does. The studio kit can approve every piece with no open findings, and MCP gains review tools. The feed approval setting under review chooses how the Site feed gets approved.
- Rehearse preview and ship locally

  preview --local writes the comment to a file without pushing or posting. ship --plan shows what every target would do. justshipped pull <version> and studio --from-branch <version> bring a preview's bundle into the studio. A missing git remote now gets one plain message.
- Renames carry into every piece

  Rename an item once and every piece uses the new name. Use justshipped item list and justshipped item edit <item> [--title] [--summary] [--clear], or Rename in the studio. The item renames setting under review chooses whether pieces are rewritten or marked.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) gives images a public address through your Release assets or your changelog site. Targets that need image addresses use it. The doctor and check commands warn when a target needs one and none is set.
- Preview lists what was left out and what is unsure

  The preview comment, studio review screen and bundle now show a "Left out" list with a reason for each change and an "Unsure" list of close calls. The check command adds an unsure-entries warning that never blocks. Settings control which lists show and how many rows.
- Warn when an edited file misses new changes

  Runs now report items an edited file does not mention. The check command gets an edited-file-missing-items warning, and the studio Refine screen lists them. Set the edited files setting under review to append to have new items added without rewording your text.
- Keep shipped bundles on a branch

  outputs.keep can be none, branch or pr, so shipped bundles stay available to site, roundup, voice learn and engagement. site --from-releases builds from bundle zips on Releases. The site command with no bundles now fails unless you pass --allow-empty.

## Improved

- Cost estimate and cheaper dry runs

  With a model, generate --dry-run now stops after classify and group and prints a token and cost estimate for the write stages. Use --dry-run=full, or set the model's dry-run setting to full, for the old full run. Cost and model reported by the Claude and Codex CLIs are now recorded and shown, and a failed run prints "unknown" instead of $0.00.
- Cleaner merged Release body and safer asset uploads

  Release targets get a merge layout setting with append, collapse or public first. The credits setting under outputs can drop the credits line when only maintainers are credited. The GitHub Release target now keeps the old asset until its replacement uploads.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and where bundles live, and writes your answers. Each question has a flag, and --yes takes the defaults. It adds your forge source and detects claude and codex on PATH. --forge none skips the source.
- Launch checklist after drafts are created

  The publish and ship commands now print "Shared as drafts" or "Drafts created" with a link per target. They also write a launch checklist of what still needs a person. --strict exits 7 when anything is left out. Multi-post targets now rerun safely and only create what is missing.
- Cleaner rules-only notes

  Rules-only notes drop trailing pull request numbers like (#N) and fold junk commits like wip. A commit and its revert now cancel out. The generate command labels the output "Rules-only draft" when no model ran.
- Better error when the version is unknown

  "Cannot tell the version" now names the last tag and prints ready-to-copy commands: justshipped generate --to <last tag> and justshipped generate --version <next>. With no tags it says so. The docs now state that a release tag is not required.

## Fixed

- Failed model runs now fail loudly

  If a configured model produces nothing usable, the run now exits 5 and prints the redacted cause. Nothing is written, so a failed re-run leaves the bundle as it was. Pass --allow-rules-fallback, or turn on the rules fallback option in the model settings, to let rules write pieces that have no text yet. After the first timeout, the run makes no more model calls.
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request or release with the default workflow token, so your Just Shipped workflow never starts. Target settings are checked the same way in doctor and publish --plan. Previews no longer run twice per update, thanks to a cancel-in-progress fix in the workflows.
- Studio reads config live and previews rewrites

  The studio reads the config from disk on each request and shows a notice when it changes. Each card shows one state. A rewrite is now a proposal with old and new text side by side, and nothing is written until you Keep it. The studio.rewrite setting and the studio config notice setting control this.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and gives stable counts across runs. Accepted sentences can be remembered in an accepted-claims file, and justshipped review approve <piece> records approval from the CLI. A new strictness setting offers off, standard and strict.
- Real plugin versions and small fixes

  The plugins command now shows real versions. The roundup command places releases by tag date, and --place-by bundle restores the old rule. The voice learn command waits for enough edits, set by the minimum edits setting under voice. The workflow init writes now binds the model key variable named in your config.
- Tidier init and clearer target errors

  The init command no longer writes the feature card template file unless you pass --template. publish --plan plans each target on its own and reports invalid ones inline. A new --skip-invalid flag sends the valid targets. A settings: key nested in a target now gets a message saying to move it. A new app.description key holds the app's description, separate from app.audience.
- Catch approvals that can't reach CI

  The doctor and check commands (check reports approvals-not-shared) flag a ship workflow when the require-approval setting under review is on and the share-on-branch setting is off. Generated ship workflows get a manual-run trigger so you can re-run them by hand. The doctor command also checks that your agent CLI model is installed and signed in.
