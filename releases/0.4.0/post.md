# Just Shipped 0.4.0

This release tells you what still needs a person after a run, and it fails loudly where it used to stay quiet. It also adds ways to keep and reuse your shipped bundles.

## Launch checklist after drafts are created

The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published". That matches what actually happened.

- Each target gets one line with its link.
- A launch checklist follows. It lists what still needs a person: draft review links, copy-only pieces, the store step, held-back pieces and open warnings.
- The checklist is saved in the bundle. The ship command also posts it as a comment on the merged pull request for the released commit.
- Pass --no-checklist to publish to turn the checklist off for one run.
- Pass --strict, or turn on the publish.strict setting, and the run exits 7 when anything is left out.

## Preview shows what was left out and what is unsure

The preview comment, the studio review screen and the bundle now list the changes left out of the public notes, each with a reason. They also list entries that are close calls. The check command adds an unsure-entries warning with the count. It never blocks, and --strict still exits 0.

## Warning when an edited file misses new changes

If you edit a file by hand, later runs now tell you which release items it does not mention.

- The check command reports an edited-file-missing-items warning. Under --strict it is an error.
- The preview comment and the studio Refine screen show it too.
- A new review setting for edited files takes keep (the default) or append. Append adds new items without rewording your text.

## Keep shipped bundles, or build the site from releases

The new outputs.keep setting takes none, branch or pr. It saves each shipped bundle to a branch or a pull request. The roundup, voice learn, engagement and site commands can then find it later.

The --from-releases option for the site command builds from the bundle zips on your Releases. Running site with no bundles now fails with a plain message unless you pass --allow-empty.

## List scheduler channels from the command line

The new justshipped channels command takes the name of a target. It uses your configured key to list the channels or accounts it can see. It then prints the YAML to paste into your config. Add --write to put the ids into your config for you.

It works for Buffer, Mixpost, Postiz, Publer and Typefully. It only reads.

## Runs fail when a configured model produces nothing

If a configured model gives nothing usable, the run now exits 5 and prints the redacted cause. It writes nothing, so your bundle stays as it was.

- To fall back to rules instead, pass --allow-rules-fallback or turn on the matching rules fallback setting under model.
- After the first timeout, no more model calls are made.
- The check command reports a new written-without-model finding.

## Fewer false alarms from the claim check

The check for claims not backed by any change no longer flags questions, greetings and calls to action. It also gives the same count on repeat runs.

You can remember accepted sentences in an accepted-claims file. Add them from the studio, or use the review approve command for a piece. A new claim strictness setting offers standard (the default), off and strict.

## Doctor and CI checks

- **Approvals that cannot reach CI.** The doctor command now fails, and check reports approvals-not-shared, when approvals are required, a CI workflow runs ship, and sharing approvals on the branch is off.
- **Manual re-runs.** Workflows written by init now include a manual run trigger.
- **Agent CLI model.** Doctor checks that your agent CLI model is installed and signed in, or says "could not check".
- **Default GitHub token.** Doctor warns when a release tool opens its pull request or release with the default GitHub token. In that case your Just Shipped workflow never starts.
- **Workflow runs.** Generated workflows no longer run previews twice per update, and a release run is never cancelled.
- **Target checks.** Doctor and publish --plan now check targets the same way, so doctor exits 2 on a bad target config.

## Unknown version error names the last tag and next commands

When the version can't be determined, the error now names the last tag. It prints two commands to copy:

- justshipped generate --to with that tag, for the last release.
- justshipped generate --version with the next version, for unreleased work.

With no tags, it says so. The docs now state that a release tag is not required.

## Cleaner rules-only notes

Rules-only drafts now drop the trailing pull request number from item text. They fold away junk commit subjects, such as "wip", and cancel out a commit and its revert. The generate command prints a "Rules-only draft" note when no model was used.