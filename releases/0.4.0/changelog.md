---
app: Just Shipped
version: 0.4.0
date: 2026-12-12
---

## New

- Warnings for edited files that miss new items

  Once you hand-edit a file, later runs warn you when that file does not mention new release items. The warning shows up in the check command, in the preview comment and on the studio Refine screen, and strict mode turns it into an error. A new review setting for edited files can be set to append, so the tool adds the missing items in the file's own format without rewording your text. The default is keep, which leaves the file as it is.
- Keep shipped bundles on a branch or build the site from releases

  A new setting, outputs.keep, can save each shipped bundle to a branch or a pull request. It is off by default. The roundup, voice learn, engagement and site commands can read bundles from there. The site command can also build from the bundle zips on Releases with --from-releases. It now fails with a clear message when it finds no bundles, unless you pass --allow-empty.
- List scheduler channels with the configured key

  A new channels command takes a scheduler target, lists the channels or accounts your key can see, and prints the YAML to paste. Add the --write option to put the ids into your YAML config while keeping its comments. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads data.

## Improved

- Cleaner rules-only notes

  Rules-only drafts no longer end items with a pull request number. Junk commits with a very short subject are folded away, and a commit and its revert cancel each other out. The generate command now prints a "Rules-only draft" note when no model was used.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: generate with --to set to that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The docs now say a release tag is not required.

## Fixed

- Fail the run when a configured model produces nothing

  If your configured model gives nothing usable for a text stage, the run now exits with code 5, prints the cause with secrets removed, and writes nothing. To fall back to rules instead, pass --allow-rules-fallback or turn on the matching rules-fallback setting under the model settings. After the first timeout the run stops calling the model. The model timeout setting now reaches the Claude Code and Codex plugins, and the readiness check flags text written by rules only.
- Flag approvals that can't reach CI and a model CLI that isn't ready

  The doctor command now fails, and the readiness check reports approvals-not-shared, when approvals are required for review, a CI workflow runs ship, and sharing approvals on the branch is turned off. Workflows written by init now include a manual-run trigger, so you can re-run ship by hand. Doctor also checks that your agent CLI model is installed and signed in, or says it could not check.
- Bug fixes and performance improvements.
