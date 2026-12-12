---
app: Just Shipped
version: 0.4.0
date: 2026-12-12
---

## New

- List scheduler channels with the channels command

  The new channels command, run as justshipped channels with a scheduler target name, uses the key already set for that target to list the channels or accounts it can see (name, network, id). It then prints the YAML to paste. Add --write to put the ids into your YAML config; comments and formatting stay, and existing mappings are never overwritten. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Improved

- doctor now catches silent CI and target set-up failures

  doctor now warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token, because your Just Shipped workflow would never run. Target checks in doctor and publish --plan now agree, so a missing value gets a plain message and doctor exits 2 like publish does. Preview runs are no longer doubled, a release run is never cancelled, and the Action docs add a preview example that needs no personal token.

## Fixed

- Cleaner rules-only notes

  Rules-only drafts no longer end items with a pull request number. Very short commit subjects with no type, like wip or fix, are folded away, and a commit and its revert cancel each other out. generate now prints a "Rules-only draft" note above its table when no model was used.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to with that tag for the last release, and justshipped generate --version with the next version for unreleased work. With no tags, it says so and gives the command that works without them. The exit code is unchanged.
