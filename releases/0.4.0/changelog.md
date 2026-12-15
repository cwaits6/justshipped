---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Warning when an edited file misses new changes

  Once you hand-edit a file, later runs tell you which release items it does not mention. The check command warns about it (an error in strict mode), and the preview comment and the studio Refine screen list the items too. A new review setting for edited files lets you keep the file as it is (keep, the default) or have the tool add missing items (append) without rewording your text.
- Keep shipped bundles on a branch or build the site from releases

  A new outputs.keep setting can save each shipped bundle to a branch or a pull request. It is off by default. The site command can now build from bundle zips on Releases with --from-releases. With no bundles, site now fails with a clear message unless you pass --allow-empty.
- List scheduler channels with the configured key

  The new channels command takes a target and lists the channels or accounts your scheduler key can see, then prints the YAML to paste. Add --write to put the ids into your YAML config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Improved

- Fewer false alarms from the claim check

  The claim check now skips questions, greetings and calls to action, and it gives the same count on repeat runs. You can keep accepted sentences in an accepted-claims file, using the studio's "remember this for later releases" option or CLI commands. The review approve command records an approval for a piece, and a new claim strictness setting lets you turn the check off, keep the standard level or make it strict.
- Cleaner rules-only notes

  Rules-only drafts no longer end items with pull request numbers. Vague commits with no type and under three words, such as "wip", are folded away, and a commit and its revert cancel each other out. The generate command prints a "Rules-only draft" note when no model was used.
- Version error names the last tag and the commands to run

  When the "Cannot tell the version" error appears, it now names the last tag and prints two commands to copy: one that uses --to with that tag for the last release, and one that uses --version for unreleased work. With no tags, it says so and gives a command that works. The docs now say a release tag is not required.

## Fixed

- Fail the run when a configured model produces nothing

  If a configured model gives no usable text, the run now exits with code 5, prints the cause and leaves your bundle untouched. Pass --allow-rules-fallback, or turn on the matching rules fallback setting under the model settings, to let rules write pieces that have no text yet. After a timeout, the run makes no more model calls, and the check command now reports pieces written without a model.
- Flag approvals that cannot reach CI and a model CLI that is not ready

  The doctor and check commands now warn when the review setting that requires approval is on but the review setting that shares approvals on the branch is off, so CI would send nothing. Workflows written by init now include a manual trigger so you can re-run a ship by hand. The doctor command also checks that your agent CLI model is installed and signed in, or says "could not check".
- doctor catches silent CI and target set-up failures

  The doctor command now warns when a release pull request opened with the default GitHub token leaves your preview or ship workflow waiting. Preview runs no longer double up, and a release run is never cancelled. The doctor and publish --plan commands now check targets the same way, with plain messages for missing values.
