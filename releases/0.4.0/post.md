# Just Shipped 0.4.0

This release lets you see what a run is doing, rehearse before you send anything, and trust the result more. A run now fails loudly when a model gives you nothing, and the notes come out cleaner.

## See what a run is doing

The generate, preview, ship and roundup commands now print one line per stage on standard error while the model works. A spinner shows only in a terminal.

New global options control the output: --verbose, --quiet, --no-progress, --log and --log-prompts. To see what would be sent to the model without calling it, run generate with --show-prompts.

## A configured model that produces nothing now fails

If a configured model produces nothing usable, the run exits 5 and prints the redacted cause. It leaves the bundle untouched. After a first timeout, the run stops calling the model.

To get text written by rules instead, pass --allow-rules-fallback or turn on the matching setting under model. When no model was used, generate prints a "Rules-only draft" note.

## Rehearse preview and ship locally

- The preview command with --local writes the comment to a file and posts nothing.
- The ship command with --plan shows what each target would do without sending anything.
- The new justshipped pull and justshipped studio --from-branch fetch a version's bundle branch.
- A missing git remote now gets one plain message.

## init asks what to set up

The init command now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults.

It also:

- adds the forge source for GitHub, GitLab and Gitea/Forgejo origins;
- looks for the claude and codex CLIs on your PATH;
- writes the .gitignore lines, or tells you to commit the bundle folder.

It no longer writes the feature card template file unless you pass --template.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. This works for GitHub, GitLab and Gitea/Forgejo.

A note that is only a skip word, such as none, keeps the change out of the public notes. A new block of settings under rules controls the headings, skip words and length.

## Cost estimate and cheaper dry runs

With a model, generate --dry-run now stops after sorting and grouping. It prints a token and cost estimate for the write stages. For the old full run, use --dry-run=full, or set the dry-run option under model to full.

The cost and model reported by the Claude Code and Codex CLIs are now recorded and shown.

## A checklist of what still needs a person

The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published". They print and store a launch checklist of what is left to do by hand.

- --strict exits 7 when anything is left out.
- --no-checklist turns the checklist off.
- Scheduler targets now record partial failures, so a re-run creates only what is missing.

## Review from the CLI and approve a whole kit

- justshipped review request-changes records a change request from the CLI.
- The studio kit can approve every piece with no open findings.
- The Site feed can be approved on its own or follow the changelog.
- The MCP server gains review tools. You can limit them to read-only.

## Rename an item once

Rename an item and every piece uses the new name. Use justshipped item list and justshipped item edit with --title, --summary or --clear, or use Rename in the studio. A new setting under review decides whether kept files that still use the old title are rewritten or only marked.

## Edited files that miss new items

The check command now warns with edited-file-missing-items when a file you edited by hand does not mention items added to the release later. The studio Refine screen lists them.

A new setting under review keeps the file as it is by default. Set it to append and the new items are added in the file's own format.

## Public addresses for release images

The new outputs.images.public setting takes none, release or site.

- With release, the Release targets upload the images as assets of the Release.
- With site, the justshipped site command copies them.

The doctor and check commands warn when a target needs an address and none is set up.

## Keep shipped bundles

The new outputs.keep setting takes none, branch or pr. It saves each shipped bundle to a branch or a pull request, so roundup, voice learn, engagement and site can find it later.

The site command with --from-releases builds from the bundle zips on Releases. The site command now fails when there are no bundles, unless you pass --allow-empty.

## Left out and unsure lists

The preview comment, the studio review screen and the bundle now show what was left out of the public notes, with a reason. They also show which entries are close calls. The check command gains an unsure-entries warning that never blocks.

## List scheduler channels

The justshipped channels command, given a target, lists the channels or accounts your configured scheduler key can see. It prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Fixes and smaller changes

**Claim check**
- It no longer flags questions, greetings or calls to action.
- A sentence keeps its verdict across runs.
- An accepted-claims file remembers sentences you approve.
- justshipped review approve records an approval from the CLI.
- A claim strictness setting offers off, standard and strict.

**Rules-only notes**
- They no longer carry trailing pull request numbers or tiny junk commit subjects like wip.
- A commit and its revert now cancel out.

**CI and setup checks**
- The doctor command warns when a release pull request opened with the default GitHub Actions token will not start your preview or ship workflow.
- Preview runs no longer double up, since the workflows cancel in-progress runs only for pull requests.
- The doctor command and publish --plan now check targets the same way.
- Both doctor and check warn when approvals are required and CI ships, but approvals are not shared on the branch.
- The doctor command checks that your agent CLI model is installed and signed in.
- Workflows from init gain a manual run trigger.
- The GitHub workflow that init writes now binds the key variable your config names.

**Targets and config**
- publish --plan reports an invalid target inline beside the valid ones. --skip-invalid lets a real publish skip it.
- A nested settings: key now gets a message saying to move it.
- The new app.description key holds the app description.

**Plugins, roundup and voice**
- The plugins command now shows real versions.
- The roundup command places releases by tag date. Use --place-by bundle for the old rule.
- The voice learn command waits for enough edits. Set it with the new minimum-edits setting under voice, or with --min-edits.

**Unknown version**
- The error now names the last tag. It prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with your next version.
- The docs now say a release tag is not required.

Full project: https://github.com/cwaits6/justshipped