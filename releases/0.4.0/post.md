# Just Shipped 0.4.0

This release makes hand edits safer, makes failures louder, and adds a few tools for set-up and publishing. Here is what changes when you run the tool.

## Edited files now tell you what they miss

Once you hand-edit a file, later runs tell you which release items it does not mention.

- The check command warns about the gap. In strict mode, it is an error.
- The preview comment and the studio Refine screen list the missing items too.
- A new review setting for edited files lets you pick what happens next. Set it to keep (the default) to leave your file as it is. Set it to append to have the tool add the missing items without rewording your text.

## Keep shipped bundles, or build the site from releases

- A new outputs.keep setting can save each shipped bundle to a branch or a pull request. It is off by default.
- The site command can now build from bundle zips on Releases with --from-releases.
- With no bundles, site now fails with a clear message unless you pass --allow-empty.

## List your scheduler channels

The new channels command takes a target. It lists the channels or accounts your scheduler key can see, then prints the YAML to paste. Add --write to put the ids into your YAML config. It only reads. It works with Buffer, Mixpost, Postiz, Publer and Typefully.

## Fewer false alarms from the claim check

- The claim check now skips questions, greetings and calls to action.
- It gives the same count on repeat runs.
- You can keep accepted sentences in an accepted-claims file. Use the studio's "remember this for later releases" option or the CLI commands.
- The review approve command records an approval for a piece.
- A new claim strictness setting lets you turn the check off, keep the standard level, or make it strict.

## A model that produces nothing now fails the run

If a configured model gives no usable text, the run exits with code 5. It prints the cause and leaves your bundle untouched.

- To let rules write pieces that have no text yet, pass --allow-rules-fallback. You can also turn on the matching rules fallback setting under the model settings.
- After a timeout, the run makes no more model calls.
- The check command now reports pieces written without a model.

## Cleaner rules-only notes

- Rules-only drafts no longer end items with pull request numbers.
- Vague commits with no type and under three words, such as "wip", are folded away.
- A commit and its revert cancel each other out.
- The generate command prints a "Rules-only draft" note when no model was used.

## A better "Cannot tell the version" error

The error now names the last tag and prints two commands to copy. One uses --to with that tag, for the last release. The other uses --version, for unreleased work. With no tags, it says so and gives a command that works. The docs now say a release tag is not required.

## Set-up problems that used to fail quietly

- The doctor and check commands now warn when the review setting that requires approval is on but the review setting that shares approvals on the branch is off. In that case, CI would send nothing.
- Workflows written by init now include a manual trigger, so you can re-run a ship by hand.
- doctor checks that your agent CLI model is installed and signed in. If it can't tell, it says "could not check".
- doctor warns when a release pull request opened with the default GitHub token leaves your preview or ship workflow waiting.
- Preview runs no longer double up, and a release run is never cancelled.
- doctor and publish --plan now check targets the same way, with plain messages for missing values.

Full project: https://github.com/cwaits6/justshipped