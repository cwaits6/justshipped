---
app: Just Shipped
version: 0.4.0
date: 2026-12-12
---

## New

- List scheduler channels with the new channels command

  The new channels command takes a configured scheduler target. It lists the channels or accounts your key can see (name, network, id) and prints the YAML to paste. Add the --write option to put the ids into your YAML config. Comments and formatting stay, and nothing is written unless the result is valid. It works with Buffer, Mixpost, Postiz, Publer and Typefully, only reads data, and never prints your key.

## Improved

- Catch approvals that can't reach CI and model CLIs that aren't ready

  The doctor command now fails, and the check command reports approvals-not-shared, when approvals are required, a CI workflow runs ship, and approvals are not shared on the branch. doctor also checks that your agent CLI model is installed and signed in, or says "could not check". Workflows written by init now include a manual run trigger so you can re-run by hand.
- Cleaner rules-only notes

  Rules-only drafts no longer end items with a pull request number. They also fold junk commit subjects: ones with no type and fewer than three words. A commit and its revert now cancel out. The generate command also prints a "Rules-only draft" note when no model was used.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> for the last release, and justshipped generate --version <next> for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.

## Fixed

- Fail the run when a configured model produces nothing

  If a configured model gives no usable text for classify, group, write or rewrite, the run now exits with code 5 and prints the redacted cause. Nothing is written, so your bundle stays as it was. To fall back to rules instead, pass --allow-rules-fallback or turn on the rules fallback option in the model settings. After a timeout or failed CLI start, the run makes no more model calls, and the model timeout setting now reaches the Claude Code and Codex plugins.
- doctor catches silent CI and target set-up failures

  The doctor command now warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token, which stops your Just Shipped workflow from running. Generated workflows no longer cancel release runs, and previews run once per update. doctor and publish --plan now check targets the same way, so doctor exits 2 on a bad target config, as publish does.
