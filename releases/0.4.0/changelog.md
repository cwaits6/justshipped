---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Preview works out the next version

  When you run preview with no version and none detected, it now works out the next version from the conventional commits since the last semver tag, and says so in its output and comment. Turn this off with the --no-infer-version flag or the matching release setting for version inference. The comment's table now nests the commits, tickets and issues a pull request covers under it, and the review setting for the change table, set to flat, keeps the old table.
- Changelog file and fastlane targets

  Two new targets write files into your working tree and make no network calls. The changelog-file target keeps a rolling changelog in a docs site and replaces the entry for a version on re-run. The fastlane target writes store text into fastlane folders and fails if any text is over the store limits.
- Search and filter on the changelog site

  The changelog site's index pages now have a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with the --no-search option or in the site's search settings. The index pages now allow a small script, so their content security policy is a little looser. Release pages and the 404 page keep the old policy.
- Readiness gate, approve from the pull request, clearer command guide

  Run ship --check or publish --check, or set the readiness config option to errors or warnings, and a ship with findings now stops before anything is sent and exits 7. The default is off. An approving review, or a /justshipped approve comment, on the pull request can now approve pieces. Two new review settings turn this on, both are off by default, and the author needs write access. The README now says which command to use when.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- Rename an item once, everywhere

  A new title or summary you set for an item now carries into every piece, so you no longer edit each file by hand. Use the justshipped item list and justshipped item edit commands, or Rename in the studio. The review.item_renames setting chooses whether pieces still using the old name are rewritten or only marked.
- Keep shipped bundles on a branch or build the site from releases

  The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request, and never writes to the default branch. The site command accepts --from-releases to build from bundle zips on Releases, and it now fails with a plain message when it finds no bundles unless you pass --allow-empty. The init command can also write a Pages workflow example.
- Request changes from the CLI and approve a whole kit

  The new justshipped review request-changes command lets you request changes on pieces from the CLI. The studio kit can approve every piece with no open findings in one click, and MCP gets review tools. The review.feed_approval setting lets the Site feed be approved on its own, and review.mcp can make MCP read-only.
- Rehearse preview and ship locally

  preview --local writes the comment to a file without pushing or needing a token, and ship --plan shows what every target would do without sending anything. justshipped pull <version> fetches a bundle branch, justshipped studio --from-branch <version> fetches it and opens the studio, and a failed git remote call now gives one plain message.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses on to later targets; with site, the justshipped site command copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- List scheduler channels from the CLI

  New justshipped channels <target> uses the key your scheduler target is set up with to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Improved

- Keep unchanged pieces, retry fallbacks, rewrite one piece

  A re-run now keeps the text of pieces whose inputs did not change. You can switch this off with the review.unchanged_pieces setting, or for one run with the --unchanged-pieces option on generate. The --retry-fallbacks option on generate calls the model only for files written by rules, and the new justshipped rewrite command rewrites one piece. Text slightly over a hard limit is now trimmed at a sentence or word boundary, and the outputs.trim_over_limit setting sets the margin.
- init asks what to set up

  init now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes (take the defaults) skips the questions; init also adds your forge source, sets up Claude Code or Codex if it finds one on your PATH, and either writes the .gitignore lines or tells you to commit the bundle folder.
- Dry run estimates cost instead of spending it

  With a model, generate with --dry-run now stops after classify and group, then prints a token and cost estimate for the write stages. Use --dry-run=full, or set the model's dry run option to full, to keep the old full run. Cost and model reported by the Claude and Codex CLIs are now saved in the release.json file and printed, and a failed run shows "unknown" instead of "$0.00".
- Checklist of what still needs a person

  publish and ship now say "Shared as drafts" or "Drafts created" instead of "Published", list one line per target, and save a launch checklist in the bundle. The --strict flag exits 7 when anything is left out, re-runs after a partial failure create only what is missing, and the GitHub and Gitea release targets get an opt-in setting to create a draft Release when none exists.
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Studio keeps up with config and previews rewrites

  The studio now reads your config fresh on each plan and publish, and shows a notice when the file changed after the page loaded. Each card shows one state, and Settings changes offer a "Write it now" prompt for missing pieces. A rewrite is now a proposal with old and new text side by side, and nothing is written until you choose Keep.
- Real plugin versions and smaller setup and voice fixes

  The plugins command now shows real plugin versions. The roundup command places releases by tag date, and --place-by bundle keeps the old rule. The voice learn command waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form, and the workflow init writes binds the key variable your config names.}
- Tidier init and clearer target errors

  init no longer writes the feature card template file unless you pass --template. publish --plan shows an invalid target inline beside the valid plans, and --skip-invalid lets a real publish send the rest. A settings: key nested in a target now gets a message on where to move it, and a new app.description key holds the app description, separate from app.audience.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Flag approvals that can't reach CI and a model CLI that isn't ready

  The doctor and check commands now flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in.}
- Cleaner rules-only notes

  Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert now cancel out. The generate command prints a "Rules-only draft" note when no model was used.}
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run. The doctor and publish --plan commands now check targets the same way, with plain messages.}
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>. With no tags, it says so and gives a command that works without them. The docs now state that a release tag is not required.
