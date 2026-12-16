# Just Shipped 0.4.0

This release changes a few defaults and exit codes, so read the first three items before you upgrade. It also adds two file targets, a smarter preview, and more control over re-runs.

## Things that behave differently

**A silent model failure now fails the run.** If a configured model produces nothing usable, the run exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was. To get the old fallback to rules, pass --allow-rules-fallback or turn on the matching option under the model settings.

**Readiness can stop a ship.** Run ship --check or publish --check, or set the readiness config option to errors or warnings. A ship with findings then stops before anything is sent and exits 7. The default is off.

**A dry run no longer spends a full run.** With a model, generate with --dry-run now stops after the classify and group steps. It then prints a token and cost estimate for the write steps. To keep the old full run, use --dry-run=full or set the model's dry run option to full. Cost and model reported by the Claude and Codex CLIs are now saved with the release and printed. A failed run shows "unknown" instead of "$0.00".

## Preview and ship

**Preview works out the next version.** Run preview with no version, when none is detected, and it works out the next one from the conventional commits since the last semver tag. It says so in its output and comment. Turn this off with --no-infer-version or the matching release setting. The comment's table now nests the commits, tickets and issues a pull request covers. Set the review setting for the change table to flat to keep the old table.

**Rehearse locally.** preview --local writes the comment to a file. It pushes nothing and needs no token. ship --plan shows what every target would do without sending anything.

**A checklist of what still needs a person.** publish and ship now say "Shared as drafts" or "Drafts created" instead of "Published". They list one line per target and save a launch checklist in the bundle. The --strict flag exits 7 when anything is left out. Re-runs after a partial failure create only what is missing. The GitHub and Gitea release targets get an opt-in setting to create a draft Release when none exists.

## New targets and outputs

**Changelog file and fastlane targets.** Both write files into your working tree and make no network calls.
- The changelog-file target keeps a rolling changelog in a docs site. On a re-run it replaces the entry for that version.
- The fastlane target writes store text into fastlane folders. It fails if any text is over the store limits.

**Keep shipped bundles on a branch.** The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request. It never writes to the default branch. The new justshipped pull command, given a version, fetches a bundle branch. Running justshipped studio with --from-branch and a version fetches it and opens the studio.

**Build the site from releases.** The site command accepts --from-releases to build from bundle zips on Releases. It now fails with a plain message when it finds no bundles, unless you pass --allow-empty. The init command can also write a Pages workflow example.

**Search and filter on the changelog site.** Index pages now have a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with --no-search or in the site's search settings. Index pages now allow a small script, so their content security policy is a little looser. Release pages and the 404 page keep the old policy.

**Public addresses for release images.** The new outputs.images.public setting takes none, release or site. With release, the Release targets upload the images as assets and pass the addresses on to later targets. With site, the justshipped site command copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.

## Control over the text

**Keep unchanged pieces.** A re-run now keeps the text of pieces whose inputs did not change. Switch this off with the review setting for unchanged pieces, or for one run with the --unchanged-pieces option on generate. Two more tools help:
- The --retry-fallbacks option on generate calls the model only for files written by rules.
- The new justshipped rewrite command rewrites one piece.

Text slightly over a hard limit is now trimmed at a sentence or word boundary. A setting under outputs sets the margin.

**Rename an item once.** A new title or summary for an item now carries into every piece. Use justshipped item list and justshipped item edit, or Rename in the studio. A review setting for item renames chooses whether pieces still using the old name are rewritten or only marked.

**Use the release note from the pull request.** A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only "none", "internal", "n/a" or "skip" keeps the change out of the public notes. Tune this in the new author note block in the rules settings. The init command can also offer a pull request template snippet.

**Approve from the pull request.** An approving review, or a /justshipped approve comment, can now approve pieces. Two new review settings turn this on. Both are off by default, and the author needs write access.

**Review from the CLI and studio.**
- justshipped review request-changes requests changes on pieces from the CLI.
- The studio kit can approve every piece with no open findings in one click.
- MCP gets review tools. The review.mcp setting can make MCP read-only.
- A review setting for feed approval lets the Site feed be approved on its own.

**See what was left out.** The preview comment, the studio review screen and the bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.

**Edited files and new changes.** The check command warns with edited-file-missing-items when a file you edited doesn't mention items added later. The review setting for edited files can be keep (the default) or append. Append adds the new items without rewording your text.

## Setup

**init asks what to set up.** It asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults. It also adds your forge source and sets up Claude Code or Codex if it finds one on your PATH. It either writes the ignore-file lines or tells you to commit the bundle folder. It no longer writes the feature card template file unless you pass --template.

**List scheduler channels.** justshipped channels, given a target, uses the key your scheduler target is set up with. It lists the channels or accounts that key can see and prints the YAML to paste. Add --write to put the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Releases and studio

- The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body. Choose append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. The release is no longer described twice.
- With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer.
- The GitHub target keeps the old asset until its replacement uploads.
- The studio reads your config fresh on each plan and publish. It shows a notice when the file changed after the page loaded.
- Each studio card shows one state. Settings changes offer a "Write it now" prompt for missing pieces.
- A rewrite in the studio is now a proposal with old and new text side by side. Nothing is written until you choose Keep.

## Doctor and CI

- The doctor command warns when a release tool opens its pull request with the default token GitHub Actions provides. Your preview or ship workflow never starts in that case.
- The doctor and check commands flag the case where the require approval setting is on, the share on branch setting is off and CI ships.
- The doctor command also checks that your agent CLI model is installed and signed in.
- The example workflows cancel only superseded pull request runs, never a release run.
- Workflows that init writes include a manual run trigger, so you can re-run by hand. They also bind the key variable your config names.
- The doctor and publish --plan commands now check targets the same way, with plain messages.

## Notes quality

- Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert cancel out. The generate command prints a "Rules-only draft" note when no model was used.
- The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.

## Smaller fixes

- The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to with your last tag, and justshipped generate --version with the next version. With no tags, it says so and gives a command that works without them. The docs now state that a release tag is not required.
- publish --plan shows an invalid target inline beside the valid plans. The --skip-invalid flag lets a real publish send the rest.
- A settings: key nested in a target now gets a message on where to move it. A new app.description key holds the app description, separate from app.audience.
- The plugins command shows real plugin versions.
- The roundup command places releases by tag date. Use --place-by bundle to keep the old rule.
- The voice learn command waits for enough edits. The default is five, set with --min-edits or a voice setting. Typing "voice learn" as one word now suggests the spaced form.

Full project and source: https://github.com/cwaits6/justshipped