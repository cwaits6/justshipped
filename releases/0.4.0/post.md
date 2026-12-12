# Just Shipped 0.4.0

This release makes failures louder and setup problems easier to catch. It also adds a way to keep your shipped bundles, and a new command to find your scheduler channel ids.

## Keep shipped bundles on a branch, or build the site from releases

A new outputs.keep setting saves each shipped bundle on its own branch. It can also open a pull request that adds the bundle. It is off by default.

- The roundup, voice learn, engagement and site commands can read the kept bundles.
- Running site with --from-releases builds the site from the bundle zips on Releases.
- The site command now fails with a clear message when it finds no bundles. Pass --allow-empty if an empty result is what you want.

## Runs fail when a configured model produces nothing

If your configured model gives no usable text, the run now exits with code 5 and prints the cause. It writes nothing, so your bundle stays as it was.

- To fall back to rules-written text, pass --allow-rules-fallback, or turn on the rules fallback option under the model settings.
- After the first timeout, the run stops calling the model.
- The model timeout setting now reaches the Claude Code and Codex plugins.

## List scheduler channels with the channels command

The new justshipped channels command takes the name of your scheduler as its target. It uses your configured key to list the channels or accounts it can see. It works for Buffer, Mixpost, Postiz, Publer and Typefully. It prints the YAML for you to paste.

- Add --write to put the ids into your config file.
- The listing is read-only and never prints your key.

## Approvals that can't reach CI, and a model CLI that isn't ready

The doctor command now fails when approvals are required but not shared on the branch while a CI workflow runs ship. The check command reports the same problem as approvals-not-shared.

- Workflows created by init now include a manual run trigger, so you can re-run by hand.
- The doctor command also checks that your agent CLI model is installed and signed in. It does not run a prompt to do so.

## Silent CI and target failures now get caught

The doctor command now warns when release-please, Changesets or semantic-release use the default GitHub Actions token. That setup leaves Just Shipped workflows waiting.

- Preview runs no longer double up on pull request updates.
- A release run is never cancelled.
- The doctor command and publish --plan now check targets the same way, with plain messages for missing values.

## Cleaner rules-only notes

Rules-only drafts are tidier.

- The trailing pull request number in parentheses is dropped from item text.
- Commits with no conventional type and fewer than three words are folded away.
- A commit and its revert cancel each other out.
- The generate command prints a "Rules-only draft" note when no model was used.

## Clearer error when the version is unknown

When the version cannot be worked out, the error now names the last tag. It also prints two commands you can copy:

- justshipped generate --to followed by the last tag, for the last release
- justshipped generate --version followed by the next version, for unreleased work

With no tags, the error says so and gives a command that works without them. The exit code is still 4.

Full project: https://github.com/cwaits6/justshipped