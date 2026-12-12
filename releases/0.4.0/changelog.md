---
app: Just Shipped
version: 0.4.0
date: 2026-12-12
---

## New

- New channels command lists scheduler channels

  The new justshipped channels <target> command uses the key named by the target's *_env setting to list the channels or accounts that key can see (name, network, id). It then prints the YAML to paste. Add the --write option (off by default) to put the ids into your YAML config. Comments and formatting stay, existing mappings are not overwritten, and nothing is written unless the config stays valid. It works for Buffer, Mixpost, Postiz, Publer and Typefully, makes read-only requests, and never prints your key.

## Improved

- Clearer error when the version is unknown

  The "Cannot tell the version" error now names your last tag and prints two commands to copy: justshipped generate --to <last tag> for the last release, and justshipped generate --version <next> for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is still 4, and the docs now state that a release tag is not required.

## Fixed

- doctor catches silent CI and target set-up failures

  The doctor command now warns when release-please, Changesets or semantic-release opens its pull request or release with the default token GitHub gives workflows, while a Just Shipped workflow waits on pull request or release events. The warning names the file and the fix, and never changes the exit code. doctor and publish --plan now check targets the same way, so a missing value such as the repository gets a plain message, and doctor exits 2 like publish does. Preview runs are now cancelled only for pull requests, which stops the double run, and a release run is never cancelled.
