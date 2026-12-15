---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Launch checklist after drafts are created

  The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published". They print one line per target with its link, then a launch checklist of what still needs a person: draft review links, copy-only pieces, the store step, held-back pieces and open warnings. The checklist is saved in the bundle, ship posts it as a comment on the released commit's merged pull request, and --no-checklist (an option for publish) turns it off for one run. The --strict option, or the publish.strict setting, makes the run exit 7 when anything is left out.
- Preview shows what was left out and what is unsure

  The preview comment, the studio review screen and the bundle now list the changes left out of the public notes, each with a reason, and the entries that are close calls. The check command adds an unsure-entries warning (a warning about close-call entries) with the count. It never blocks, and --strict still exits 0.
- Warning when an edited file misses new changes

  If you edit a file by hand, later runs now tell you which release items it does not mention. The check command reports an edited-file-missing-items warning, which is an error under --strict. The preview comment and the studio Refine screen show it too. A new review setting for edited files can be keep (the default) or append, which adds new items without rewording your text.
- Keep shipped bundles or build the site from releases

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request, so roundup, voice learn, engagement and site can find it later. The --from-releases option for site builds from the bundle zips on your Releases. Running site with no bundles now fails with a plain message unless you pass --allow-empty.
- List scheduler channels from the command line

  The new justshipped channels <target> command uses your configured key to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Improved

- Fewer false alarms from the claim check

  The check for claims not backed by any change no longer flags questions, greetings and calls to action, and it gives the same count on repeat runs. You can remember accepted sentences in an accepted-claims file, from the studio or with the review approve command for a piece. A new claim strictness setting offers standard (the default), off and strict.
- Doctor flags approvals that cannot reach CI

  The doctor command now fails, and check reports approvals-not-shared, when approvals are required, a CI workflow runs ship, and sharing approvals on the branch is off. Workflows written by init now include a manual run trigger, so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in, or says "could not check".
- Unknown version error names the last tag and next commands

  When the version can't be determined, the error now names the last tag and prints two commands to copy: justshipped generate --to with that tag for the last release, and justshipped generate --version with the next version for unreleased work. With no tags, it says so. The docs now state that a release tag is not required.

## Fixed

- Runs fail when a configured model produces nothing

  If a configured model gives nothing usable, the run now exits 5 and prints the redacted cause. It writes nothing, so your bundle stays as it was. To fall back to rules instead, use the --allow-rules-fallback option or turn on the matching rules fallback setting under model. After the first timeout, no more model calls are made, and check reports a new written-without-model finding.
- Cleaner rules-only notes

  Rules-only drafts now drop the trailing pull request number from item text. They also fold away junk commit subjects, such as "wip", and cancel out a commit and its revert. The generate command prints a "Rules-only draft" note when no model was used.
- Doctor catches silent CI and target set-up problems

  The doctor command now warns when a release tool opens its pull request or release with the default GitHub token, so your Just Shipped workflow never starts. Generated workflows no longer run previews twice per update, and a release run is never cancelled. The doctor command and publish --plan now check targets the same way, so doctor exits 2 on a bad target config.
