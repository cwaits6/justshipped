---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error while the model works, with a spinner only in a terminal. New global options --verbose, --quiet, --no-progress, --log and --log-prompts control how much you see and where it goes, and generate --show-prompts prints what would be sent to the model without calling it.
- init asks what to set up

  The init command now asks four questions (platforms, scheduler, model, bundle choice), each with a flag, and --yes takes the defaults. It also adds the forge source for GitHub, GitLab and Gitea/Forgejo origins, looks for the claude and codex CLIs on your PATH, and either writes the .gitignore lines or tells you to commit the bundle folder.
- Request changes and approve a whole kit

  The command justshipped review request-changes records a change request from the CLI, and the studio kit can approve every piece with no open findings. The Site feed can now be approved on its own or follow the changelog, and the MCP server gains review tools you can limit to read-only.
- Rehearse preview and ship locally

  The preview command with --local writes the comment to a file and posts nothing, and the ship command with --plan shows what each target would do without sending anything. New justshipped pull and justshipped studio --from-branch fetch a version's bundle branch, and a missing git remote now gets one plain message.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change, for GitHub, GitLab and Gitea/Forgejo. A note that is only a skip word, such as none, keeps the change out of the public notes, and a new block of settings under rules controls the headings, skip words and length.
- Renamed items carry into every piece

  You can rename an item once and every piece uses the new name. Use justshipped item list and justshipped item edit with --title, --summary or --clear, or Rename in the studio. A new setting under review decides whether kept files that still use the old title are rewritten or only marked.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) gives release images a public address. With release, the Release targets upload the images as assets of the Release. With site, the justshipped site command copies them. The doctor and check commands warn when a target needs an address and none is set up.
- Warn when an edited file misses new items

  The check command now warns with edited-file-missing-items when a file you edited by hand does not mention items added to the release later, and the studio Refine screen lists them. A new setting under review keeps the file as it is by default, or you can set it to append, which adds the new items in the file's own format.
- Keep shipped bundles on a branch

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request, so roundup, voice learn, engagement and site can find it later. The site command with --from-releases builds from the bundle zips on Releases, and site now fails when there are no bundles unless you pass --allow-empty.
- Left out and unsure lists in the preview

  The preview comment, the studio review screen and the bundle now show what was left out of the public notes, with a reason, and which entries are close calls. The check command gains an unsure-entries warning that never blocks.
- List scheduler channels

  The new justshipped channels command, given a target, lists the channels or accounts your configured scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Improved

- Cost estimate and cheaper dry runs

  With a model, generate --dry-run now stops after sorting and grouping and prints a token and cost estimate for the write stages. Use --dry-run=full, or set the dry-run option under model to full, for the old full run. Cost and model reported by the Claude Code and Codex CLIs are now recorded and shown.
- A checklist of what still needs a person

  The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published", and print and store a launch checklist of what is left to do by hand. The --strict option exits 7 when anything is left out, and --no-checklist turns the checklist off. Scheduler targets now record partial failures, so a re-run creates only what is missing.

## Fixed

- Fail when a configured model produces nothing

  A run with a configured model that produces nothing usable now exits 5 and prints the redacted cause, and it leaves the bundle untouched. Pass --allow-rules-fallback, or turn on the matching setting under model, to opt in to text written by rules. After a first timeout, the run stops calling the model.
- Real plugin versions and small setup fixes

  The plugins command now shows real versions, and roundup places releases by tag date, with --place-by bundle for the old rule. The voice learn command waits for enough edits, set by a new minimum-edits setting under voice or --min-edits. The GitHub workflow that init writes now binds the key variable your config names.
- Tidier init and clearer target errors

  The init command no longer writes the feature card template file unless you pass --template. The publish command with --plan reports an invalid target inline beside the valid ones, and --skip-invalid lets a real publish skip it. A nested settings: key now gets a message saying to move it, and the new app.description key holds the app description.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and a sentence keeps its verdict across runs. An accepted-claims file remembers sentences you approve, justshipped review approve records an approval from the CLI, and a claim strictness setting offers off, standard and strict.
- Warnings for unshared approvals and unready model CLIs

  The doctor and check commands now warn when approvals are required and CI ships, but approvals are not shared on the branch. Workflows from init gain a manual run trigger so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in.
- Cleaner rules-only notes

  Rules-only notes no longer carry trailing pull request numbers or tiny junk commit subjects like wip. A commit and its revert now cancel out. The generate command also prints a "Rules-only draft" note when no model was used.
- doctor catches silent CI and target problems

  The doctor command now warns when a release pull request opened with the default GitHub Actions token will not start your preview or ship workflow. Preview runs no longer double up, since the workflows cancel in-progress runs only for pull requests. The doctor command and publish --plan now check targets the same way.
- Clearer error when the version is unknown

  When the version can't be worked out, the error now names the last tag and prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with your next version. The docs now say a release tag is not required.
