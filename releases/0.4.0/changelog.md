---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Start releases in the studio, manage changes and images from the CLI

  The studio has a New release button that checks the version and range, shows an estimated cost first when a model is set, and shows progress. In Settings you can add a source or target, and edit languages, team notes, the review gate and plain video values. The CLI adds a change command (list and move) and an image command (list, design and words), which record the same things the studio does.
- Preview works out the next version

  When you run preview with no version and none detected, it now works out the next version from the conventional commits since the last semver tag, and says so in its output and comment. Turn this off with the --no-infer-version flag or the matching release setting for version inference. The comment's table now nests the commits, tickets and issues a pull request covers under it, and the review setting for the change table, set to flat, keeps the old table.
- Changelog file and fastlane targets

  Two new targets write files into your working tree and make no network calls. The changelog-file target keeps a rolling changelog in a docs site and replaces the entry for a version on re-run. The fastlane target writes store text into fastlane folders and fails if any text is over the store limits.
- Readiness gate, approve from the pull request, clearer command guide

  Run ship --check or publish --check, or set the readiness config option to errors or warnings, and a ship with findings now stops before anything is sent and exits 7. The default is off. An approving review, or a /justshipped approve comment, on the pull request can now approve pieces. Two new review settings turn this on, both are off by default, and the author needs write access. The README now says which command to use when.
- Keep unchanged pieces and retry only rules fallbacks

  A re-run now keeps the text of any piece whose inputs have not changed. The review.unchanged_pieces setting picks keep (the default) or rewrite, and the --unchanged-pieces option on generate overrides that choice for one run. The --retry-fallbacks option on generate calls the model only for files written by rules, and the new rewrite command redoes one piece, with an optional --instruction. Text slightly over a hard limit is now trimmed at a sentence or word boundary, and a setting in the outputs block controls how much overage is allowed. Files you edited are never rewritten.
- Cost estimate before a run, and a cheaper dry run

  With a model set, a dry run of generate now stops after the classify and group steps, then prints a token and cost estimate for the write steps. It makes no model call for them. Pass --dry-run=full, or set the dry run option in the model block to full, to get the old full run. Cost and model id reported by the Claude and Codex CLIs are now recorded and printed, and shown as "unknown" when none was reported.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- A launch checklist of what still needs a person

  The publish and ship commands now print "Shared as drafts" or "Drafts created", with one line per target, and save a launch checklist in the bundle. The --strict option exits 7 when anything is left out, --no-checklist turns the checklist off, and the studio gets an Approve toggle on the video card. If a send partly fails, a re-run creates only what is missing. The GitHub and Gitea release targets can optionally create a draft Release through a new opt-in setting, off by default.
- Keep shipped bundles on a branch or build the site from releases

  The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request, and never writes to the default branch. The site command accepts --from-releases to build from bundle zips on Releases, and it now fails with a plain message when it finds no bundles unless you pass --allow-empty. The init command can also write a Pages workflow example.
- Search and filter on the changelog site

  The changelog site's index pages now have a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with the outputs.site.search settings or the --no-search option.
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error as they run. New global options are --verbose, --quiet, --no-progress, --log with a file name, and --log-prompts. The --show-prompts option on generate prints what would be sent to the model without calling it. Secrets are redacted from all of it.
- Request changes from the CLI and approve a whole kit

  The new justshipped review request-changes command lets you request changes on pieces from the CLI. The studio kit can approve every piece with no open findings in one click, and MCP gets review tools. The review.feed_approval setting lets the Site feed be approved on its own, and review.mcp can make MCP read-only.
- Rehearse preview and ship locally

  preview --local writes the comment to a file without pushing or needing a token, and ship --plan shows what every target would do without sending anything. justshipped pull <version> fetches a bundle branch, justshipped studio --from-branch <version> fetches it and opens the studio, and a failed git remote call now gives one plain message.
- Rename an item once and see it in every piece

  Rename an item with the item edit command (options --title, --summary and --clear), or with Rename in the studio, and every piece uses the new name. The item list command shows the items. A new setting in the review block, with the values rewrite or mark, sets how files already using the old title are handled.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses on to later targets; with site, the justshipped site command copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- List scheduler channels from the CLI

  New justshipped channels <target> uses the key your scheduler target is set up with to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Improved

- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and whether to keep bundles in the repo. Each question has an option, and --yes takes the defaults. It adds a forge source for GitHub, GitLab and Gitea or Forgejo remotes, and looks for the Claude and Codex command line tools on your PATH. Without a terminal and without --yes it stops and tells you which options to pass.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Studio keeps up with config and previews rewrites

  The studio now reads your config fresh on each plan and publish, and shows a notice when the file changed after the page loaded. Each card shows one state, and Settings changes offer a "Write it now" prompt for missing pieces. A rewrite is now a proposal with old and new text side by side, and nothing is written until you choose Keep.
- Real plugin versions and smaller setup and voice fixes

  The plugins command now shows real plugin versions. The roundup command places releases by tag date, and --place-by bundle keeps the old rule. The voice learn command waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form, and the workflow init writes binds the key variable your config names.}
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Flag approvals that can't reach CI and a model CLI that isn't ready

  The doctor and check commands now flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in.}
- Cleaner rules-only notes

  Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert now cancel out. The generate command prints a "Rules-only draft" note when no model was used.}
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run. The doctor and publish --plan commands now check targets the same way, with plain messages.}
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands you can copy: generate with --to set to that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.
- Bug fixes and performance improvements.
