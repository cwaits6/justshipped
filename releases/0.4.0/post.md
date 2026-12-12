# Just Shipped 0.4.0

This release makes hand-edited files safer, gives you more ways to keep and reuse shipped bundles, and makes model failures loud instead of silent.

## Warnings for edited files that miss new items

Once you hand-edit a file, later runs now warn you when that file does not mention new release items. You see the warning in the check command, in the preview comment, and on the studio Refine screen. Strict mode turns it into an error.

There is also a new review setting for edited files. Set it to append and the tool adds the missing items in the file's own format. It does not reword your text. The default is keep, which leaves the file as it is.

## Keep shipped bundles on a branch, or build the site from releases

A new setting, outputs.keep, can save each shipped bundle to a branch or a pull request. It is off by default.

- The roundup, voice learn, engagement and site commands can read bundles from there.
- The site command can also build from the bundle zips on Releases with --from-releases.
- The site command now fails with a clear message when it finds no bundles. Pass --allow-empty if that is what you want.

## A configured model that produces nothing now fails the run

If your configured model gives nothing usable for a text stage, the run exits with code 5. It prints the cause with secrets removed and writes nothing.

To fall back to rules instead, pass --allow-rules-fallback, or turn on the matching rules-fallback setting under the model settings.

Other changes here:

- After the first timeout, the run stops calling the model.
- The model timeout setting now reaches the Claude Code and Codex plugins.
- The readiness check flags text written by rules only.

## List scheduler channels with the configured key

The new channels command takes a scheduler target. It lists the channels or accounts your key can see and prints the YAML to paste. Add the --write option to put the ids into your YAML config while keeping its comments.

It works with Buffer, Mixpost, Postiz, Publer and Typefully. It only reads data.

## Cleaner rules-only notes

- Rules-only drafts no longer end items with a pull request number.
- Junk commits with a very short subject are folded away.
- A commit and its revert cancel each other out.
- The generate command prints a "Rules-only draft" note when no model was used.

## Doctor flags approvals that can't reach CI and a model CLI that isn't ready

The doctor command now fails, and the readiness check reports approvals-not-shared, when all three of these are true:

- approvals are required for review,
- a CI workflow runs ship,
- sharing approvals on the branch is turned off.

Workflows written by init now include a manual-run trigger, so you can re-run ship by hand. Doctor also checks that your agent CLI model is installed and signed in, or says it could not check.

## Clearer error when the version is unknown

The "Cannot tell the version" error now names the last tag. It prints two commands to copy: generate with --to set to that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The docs now say a release tag is not required.

Bug fixes and performance improvements.