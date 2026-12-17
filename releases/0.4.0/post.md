# Just Shipped 0.4.0

This release adds monorepo support, voice-over for clips, a read-only launch kit page, and more control over what ships and when. The biggest changes come first.

## Run a monorepo from one config

Add an optional apps list and one config covers many apps. The generate and check commands run every app in turn, or only the ones you name with a repeatable --app option. Each app gets its own bundle folder. One failing app does not stop the rest.

The preview, ship, publish, studio, kit, site, roundup and mcp commands refuse to run when apps is set. Use --config per app for those.

## Voice-over for clips with a Kokoro server

Turn on voice-over under outputs.video and set a voice plugin. Each shown item's summary is read aloud and mixed into its part of the clip. The new first-party kokoro plugin talks to a Kokoro-FastAPI server you run yourself.

Audio is cached in the bundle, so a second run of the same release makes no call. If voice-over is on with no plugin, you get one warning and clips without voice-over.

## Read-only launch kit page

The new kit command builds a release bundle into a static, read-only folder. It shows every piece, its images, the readiness findings and the launch checklist, with copy buttons.

The GitHub Action gets a launch-kit input, off by default. It uploads the page as an artifact and links to it from the preview comment.

## Alt text, threads, draft links and Loops engagement

- Images get alt text written by rules. It is on by default. Switch it under outputs.images, or edit it in the studio.
- The threads setting under outputs.social lets a channel post a thread.
- Each scheduler records a link to its draft.
- Engagement can now be read from Loops campaign metrics.

## Start releases and add targets in the studio

The studio has a New release button. It validates the version and range, shows the estimated cost first, and reports progress. Settings can add a source or target from first-party plugins, and edit languages, team notes, the review gate and plain video values.

From the CLI, change list and change move, plus image list, image design and image words, do what the studio does.

## Preview works out the next version

With no version given or detected, preview now works out the next version from conventional commits since the last semver tag. Turn this off with the infer version switch under release, or pass --no-infer-version.

In the preview comment's table, commits and tickets covered by a pull request are nested under it. Set the change table option under review to flat to keep the old table.

## Changelog file and fastlane targets

Two new targets write files into your working tree and make no network call.

- The changelog-file target keeps a rolling changelog in a docs site. It replaces an entry in place when you re-run the same version.
- The fastlane target writes store text into the release notes file for each locale and into Android changelog files. It fails before writing if any text is over a store limit.

## Readiness can block a ship, and approve from the PR

ship --check and publish --check now stop on readiness findings and exit 7 before anything is sent. A config setting accepts off, errors or warnings.

You can also approve pieces from a pull request review, or with a /justshipped approve comment naming the pieces. Both are off by default. The README now says which command to use when.

## Use the author's release note from the PR

A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A note that is only a skip word like none or internal keeps the change out of the public notes. Settings live in the author note block under rules, and init can offer a pull request template snippet.

## Keep unchanged pieces and rewrite one piece

- A re-run now keeps a piece whose inputs haven't changed. Set the unchanged pieces option under review, or pass --unchanged-pieces to generate. --fresh still rewrites everything.
- generate --retry-fallbacks calls the model only for files written by rules.
- The new rewrite command redoes single pieces, with an optional --instruction.
- Text slightly over a hard limit is now trimmed by rule. The trim over limit option under outputs sets the margin.

## Cost estimate and a cheaper dry run

With a model, generate --dry-run now stops after classify and group. It prints a cost estimate for the write stages. Use --dry-run=full, or set the dry run option under model to full, for the old full run.

You can also set a limit that refuses a run whose estimate is over it. Cost and model reported by the Claude and Codex CLIs are now recorded and shown. "unknown" replaces "$0.00" when none was reported.

## Also in this release

- **What's new by role.** The widget takes a role when you mount it and orders items by role on the device. With the only option it leaves out the rest. The widget's data now carries roles (schema version 3). Without a role, nothing changes.
- **Diff limits in Settings.** Settings → Model has a "Diff limits" group. The writer also gets a short list of user-visible text from each diff.
- **Changelog site search.** Index pages get a search box and area, version and month filters. Turn them off with outputs.site.search.enabled or --no-search. Index pages now allow their own script, so their content security policy is slightly looser.
- **Progress and logs.** generate, preview, ship and roundup print one line per stage on standard error. New global flags: --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model without calling it. All output is redacted.
- **Review from the CLI.** review request-changes records a change request for one or more pieces. The studio kit can approve all pieces with no open findings.
- **Local rehearsal.** preview --local writes the comment to a file and posts nothing. ship --plan shows what every target would do. The pull command fetches a bundle branch for a version, and studio --from-branch opens it in the studio.
- **Rename once.** item list and item edit set a title or summary that every piece then uses.
- **Public image addresses.** outputs.images.public takes none, release or site. The doctor and check commands warn when a target needs an image address and none exists.
- **Left out and unsure.** The preview comment, studio review screen and bundle list changes left out of the public notes, with reasons, and close calls marked unsure.
- **Launch checklist.** publish and ship print and store a checklist after drafts are created. --strict exits 7 when anything is left out. A re-run after a partial failure creates only what is missing.
- **Edited files.** check warns with edited-file-missing-items when a file you edited doesn't mention newer items. Set the edited files option under review to append to add them without rewording your text.
- **Merged Release body.** Release targets take a merge layout option. The GitHub Release target uploads a replacement asset before deleting the old one.
- **init.** It now asks about platforms, scheduler, model and bundle choice. --yes takes the defaults.
- **Rules-only notes.** They drop trailing pull request numbers and fold junk commits such as wip. A commit and its revert cancel out.
- **Claim check.** It knows your app name, version, description and site, and no longer flags questions, greetings or calls to action.
- **Postiz.** A re-run to a recorded thread draft now replaces the later posts.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped