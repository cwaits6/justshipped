# Just Shipped 0.4.0: list scheduler channels, and fewer silent failures

This release adds a command to find your scheduler channel ids. It also makes several failures loud instead of quiet, so you hear about a bad setup before a release goes out.

## List scheduler channels with the new channels command

Point the channels command at a configured scheduler target. It lists the channels or accounts your key can see, with name, network and id. It also prints the YAML to paste into your config.

Add the --write option and it puts the ids into your YAML config for you. Comments and formatting stay as they are. Nothing is written unless the result is valid.

It works with Buffer, Mixpost, Postiz, Publer and Typefully. It only reads data, and it never prints your key.

## A model that produces nothing now fails the run

If a configured model gives no usable text for classify, group, write or rewrite, the run exits with code 5 and prints the redacted cause. Nothing is written, so your bundle stays as it was.

If you want rules to take over instead, pass the --allow-rules-fallback option or turn on the rules fallback option in the model settings.

After a timeout or a failed CLI start, the run makes no more model calls. The model timeout setting now also applies to the Claude Code and Codex plugins.

## Catch approvals that can't reach CI, and model CLIs that aren't ready

The doctor command (the set-up health check) now fails, and the check command reports approvals-not-shared, when all of these are true:

- approvals are required
- a CI workflow runs the ship command
- approvals are not shared on the branch

doctor also checks that your agent CLI model is installed and signed in. If it can't tell, it says "could not check".

Workflows written by the init command now include a manual run trigger, so you can re-run them by hand.

## doctor catches silent CI and target set-up failures

doctor now warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token. That setup stops your Just Shipped workflow from running.

Generated workflows no longer cancel release runs, and previews run once per update.

doctor and publish --plan (the dry run of publishing) now check targets the same way. A bad target config makes doctor exit 2, as the publish command already does.

## Cleaner rules-only notes

Rules-only drafts no longer end items with a pull request number. They fold junk commit subjects, meaning ones with no type and fewer than three words. A commit and its revert now cancel out.

The generate command (which drafts the notes) prints a "Rules-only draft" note when no model was used.

## Clearer error when the version is unknown

The "Cannot tell the version" error now names the last tag and prints two commands to copy:

- justshipped generate --to, followed by your last tag, for the last release
- justshipped generate --version, followed by the next version, for unreleased work

If the repo has no tags, the error says so and gives a command that works without them. The exit code is unchanged.