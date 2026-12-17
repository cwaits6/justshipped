---
app: Just Shipped
version: 0.4.0
date: 2026-12-17
---

## New

- Run a monorepo from one config

  One config can now cover many apps through an optional apps list. The generate and check commands run every app in turn, or only the ones you name with a repeatable --app option. Each app gets its own bundle folder, and one failing app does not stop the rest. Commands like preview, ship, publish, studio, kit, site, roundup and mcp refuse when apps is set, and ask you to use --config per app.
- Voice-over for clips with a Kokoro server

  With voice-over turned on under outputs.video and a voice plugin set, each shown item's summary is read aloud and mixed into its part of the clip. The new first-party kokoro plugin talks to a Kokoro-FastAPI server you run yourself. Audio is cached in the bundle, so a second run of the same release makes no call. If voice-over is on with no plugin, you get one warning and clips without voice-over.
- Read-only launch kit page

  The new kit command builds a release bundle into a static, read-only folder. It shows every piece, its images, the readiness findings and the launch checklist, with copy buttons. The GitHub Action gets a launch-kit input (off by default) that uploads the page as an artifact and links to it from the preview comment.
- Alt text, threads, draft links and Loops engagement

  Images now get alt text written by rules. It is on by default, with an on/off switch under outputs.images, and you can edit it in the studio. The threads setting under outputs.social lets a channel post a thread, and each scheduler records a link to its draft in published.json. Engagement can now be read from Loops campaign metrics.
- Start releases and add targets in the studio

  The studio has a New release button that validates the version and range, shows the estimated cost first, and reports progress. Settings can add a source or target from first-party plugins, and edit languages, team notes, review gate and plain video values. From the CLI, change list and change move, plus image list, image design and image words, do what the studio does.
- Preview works out the next version

  With no version given or detected, preview now works out the next version from conventional commits since the last semver tag. Turn this off with the infer version switch under release, or pass --no-infer-version. In the preview comment's table, commits and tickets covered by a pull request are nested under it. Set the change table option under review to flat to keep the old table.
- Changelog file and fastlane targets

  Two new targets write files into your working tree and make no network call. The changelog-file target keeps a rolling changelog in a docs site, replacing an entry in place when you re-run the same version. The fastlane target writes store text into the release notes file for each locale and into Android changelog files, and fails before writing if any text is over a store limit.
- Readiness can block a ship, and approve from the PR

  ship --check and publish --check stop on readiness findings and exit 7 before anything is sent. A config setting accepts off, errors or warnings. You can also approve pieces from a pull request review or with a /justshipped approve comment naming the pieces, both off by default. The README now says which command to use when.
- Use the author's release note from the PR

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the starting text for that change. A note that is only a skip word like none or internal keeps the change out of the public notes. Settings live in the author note block under rules, and init can offer a pull request template snippet.
- Filter What's new by role

  The What's new widget now takes a role when you mount it, and orders items by role on the device. With the only option it leaves out the rest. Areas can list roles under app.areas.<id>.roles, and whats-new.json now carries them (schema version 3). Without a role, nothing changes.
- Edit diff limits in Settings and point the writer at visible text

  Settings → Model now has a "Diff limits" group for per file, per change and per run. When sending diffs is on, the writer also gets a short list of user-visible text from each diff, such as button labels and routes. Turn the list on or off and cap its length with the visible text settings under model.
- Search and filter the changelog site

  The changelog site's index pages now have a search box and area, version and month filters that run in the browser. Turn them off with outputs.site.search.enabled or --no-search, and pick filters with outputs.site.search.filters. Index pages now allow their own script, so their content security policy is slightly looser.
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands print one line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts, and a log environment variable can also name the log file. generate --show-prompts prints what would be sent to the model without calling it. All output is redacted.
- Request changes from the CLI and approve a whole kit

  review request-changes records a change request for one or more pieces, like the studio does. The studio kit can approve all pieces with no open findings. MCP gains review tools, and review.mcp is set to full or read-only. The feed approval option under review decides whether the Site feed follows the changelog, has its own approval, or is never held back.
- Rehearse preview and ship locally

  preview --local writes the comment to a file and posts nothing. ship --plan shows what every target would do without sending anything. The pull command fetches a bundle branch for a version, and studio --from-branch fetches it and opens the studio. A missing git remote now gets one plain message.
- Rename an item once, everywhere

  item list and item edit let you set a title or summary that every piece then uses. Edit takes --title, --summary and --clear. The studio has a Rename button too. The item renames option under review (rewrite or mark) controls whether affected files are rewritten or only marked.
- Public addresses for release images

  The outputs.images.public setting (none, release or site) says where images get a public address. With release, the Release targets upload images as assets. With site, the site command copies them. The doctor and check commands warn when a target needs an image address and none exists.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes left out of the public notes, with reasons, and close calls marked unsure. The check command gets an unsure-entries warning that never blocks. Settings control whether each list shows and how many rows appear.
- A launch checklist after drafts are created

  publish and ship now say "Shared as drafts" or "Drafts created", with one line per target and its link. They print and store a launch checklist of drafts, copy-only pieces, store steps and held-back pieces. --strict exits 7 when anything is left out. A re-run after a partial failure creates only what is missing, and GitHub and Gitea Release targets get an opt-in setting to create a draft Release.
- Warn when an edited file misses new changes

  check now warns with edited-file-missing-items when a file you edited doesn't mention newer items, and the studio Refine screen lists them. Setting the edited files option under review to append adds new items in the file's own format without rewording your text. The default stays keep.

## Improved

- Keep unchanged pieces and rewrite one piece

  A re-run now keeps a piece whose inputs haven't changed. Set the unchanged pieces option under review, or pass --unchanged-pieces to generate; --fresh still rewrites everything. generate --retry-fallbacks calls the model only for files written by rules, and the new rewrite command redoes single pieces, with an optional --instruction. Text slightly over a hard limit is now trimmed by rule, and the trim over limit option under outputs sets the margin.
- Cost estimate and a cheaper dry run

  With a model, generate --dry-run now stops after classify and group and prints a cost estimate for the write stages. Use --dry-run=full, or set the dry run option under model to full, for the old full run. You can also set a limit that refuses a run whose estimate is over it. Cost and model reported by the Claude and Codex CLIs are now recorded and shown, and "unknown" replaces "$0.00" when none was reported.
- Cleaner merged Release body and safer asset upload

  Release targets take a merge layout option (append, collapse or public first) and a title for the developer notes block. A maintainers-only option under outputs.credits can drop the credits line when every author is a maintainer. The GitHub Release target uploads a replacement asset before deleting the old one, so a failed upload keeps the earlier asset.
- init asks what to set up

  init now asks about platforms, scheduler, model and bundle choice, and writes them. Each question has a flag, and --yes takes the defaults. It adds a forge source for GitHub, GitLab or Gitea/Forgejo origins, and detects claude and codex on your PATH. Without a terminal and without --yes, it stops and tells you.
- Cleaner rules-only notes

  Rules-only drafts drop trailing pull request numbers in parentheses and fold junk commits such as wip. A commit and its revert cancel out, and a revert of something outside the range reads as Removed with a description. generate prints a "Rules-only draft" note when no model was used.

## Fixed

- Studio reads config changes and previews rewrites

  The studio now reads the config from disk on every plan and publish request, and shows a notice when the file changed. The kit offers "Write it now" for a platform with no piece. Each card shows one state, and a rewrite is a proposal you Keep or Discard. Set studio.rewrite to choose propose or write.
- Real plugin versions and small setup fixes

  The plugins command now shows real versions. roundup places releases by tag date, and --place-by bundle keeps the old rule. voice learn now waits until you have enough edits (default 5; change it with --min-edits or the voice setting), and the workflow init writes now uses the key variable your config names. Typing "voice learn" as one word gets a suggestion to use the spaced form.
- Fewer false alarms in the claim check

  The claim check now knows your app name, version, description and site, and no longer flags questions, greetings or calls to action. A sentence keeps its verdict while unchanged, and an accepted-claims file remembers sentences you approve. review approve records the approval for a piece. Claim strictness can be standard, off or strict.
- Postiz thread re-runs replace later posts

  A re-run to a recorded Postiz thread draft now sends the whole thread and replaces the later posts instead of leaving them beside the new ones. If no usable group is found, it updates only the opening post and warns.
- Tidier init output and clearer target errors

  init no longer writes the feature card template file unless you pass --template. publish --plan reports an invalid target inline beside the valid plans, and --skip-invalid sends the valid ones. A settings key nested inside a target now gets a message saying to move it. The new app.description key holds your README paragraph, separate from app.audience.
- Bug fixes and performance improvements.
