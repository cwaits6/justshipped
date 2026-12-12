# Just Shipped 0.4.0

This release makes scheduler set-up easier and catches CI problems that used to fail silently. Notes from rules-only mode are also cleaner.

## List scheduler channels with the channels command

Run justshipped channels with a scheduler target name. It uses the key already set for that target and lists the channels or accounts it can see: name, network and id. Then it prints the YAML to paste into your config.

Add --write to put the ids into your YAML config for you. Comments and formatting stay as they are. Existing mappings are never overwritten.

It works with Buffer, Mixpost, Postiz, Publer and Typefully. It only reads.

## doctor catches silent CI and target set-up failures

doctor now warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token. If it does, your Just Shipped workflow would never run.

Other changes:

- Target checks in doctor and publish --plan now agree. A missing value gets a plain message, and doctor exits 2, as publish does.
- Preview runs are no longer doubled.
- A release run is never cancelled.
- The Action docs add a preview example that needs no personal token.

## Cleaner rules-only notes

When no model is used, drafts now read better:

- Items no longer end with a pull request number.
- Very short commit subjects with no type, like wip or fix, are folded away.
- A commit and its revert cancel each other out.
- generate prints a "Rules-only draft" note above its table when no model was used.

## Clearer error when the version is unknown

The "Cannot tell the version" error now names the last tag. It prints two commands you can copy:

- justshipped generate --to with that tag, for the last release.
- justshipped generate --version with the next version, for unreleased work.

If the repo has no tags, the error says so and gives the command that works without them. The exit code is unchanged.