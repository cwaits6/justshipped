---
app: Just Shipped
version: 0.4.0
date: 2026-12-12
---

## New

- Keep shipped bundles on a branch or build the site from releases

  A new outputs.keep setting saves each shipped bundle on its own branch, or opens a pull request that adds it. It is off by default. The roundup, voice learn, engagement and site commands can read the kept bundles. site --from-releases builds the site from the bundle zips on Releases. site now fails with a clear message when it finds no bundles, unless you pass --allow-empty.
- List scheduler channels with the configured key

  The new justshipped channels <target> command uses your configured key to list the channels or accounts it can see for Buffer, Mixpost, Postiz, Publer and Typefully. It prints the YAML to paste. Add --write to put the ids into your config file. The listing is read-only and never prints your key.

## Improved

- Cleaner rules-only notes

  Rules-only drafts now drop the trailing pull request number in parentheses from item text. Commits with no conventional type and fewer than three words are folded away, and a commit and its revert cancel each other out. The generate command also prints a "Rules-only draft" note when no model was used.
- Clearer error when the version is unknown

  When the version cannot be worked out, the error now names the last tag. It also prints two commands you can copy: justshipped generate --to <last tag> for the last release, and justshipped generate --version <next> for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is still 4.

## Fixed

- Runs fail when a configured model produces nothing

  If your configured model gives no usable text, the run now exits with code 5 and prints the cause. It writes nothing, so your bundle stays as it was. To fall back to rules-written text, pass --allow-rules-fallback or turn on the rules fallback option under the model settings. After the first timeout, the run stops calling the model. The model timeout setting now reaches the Claude Code and Codex plugins.
- Flag approvals that cannot reach CI and a model CLI that is not ready

  The doctor command now fails, and check reports approvals-not-shared, when approvals are required but not shared on the branch while a CI workflow runs ship. Workflows from init now include a manual run trigger, so you can re-run by hand. doctor also checks that your agent CLI model is installed and signed in, without running a prompt.
- Make doctor catch silent CI and target set-up failures

  The doctor command now warns when release-please, Changesets or semantic-release use the default GitHub Actions token, which leaves Just Shipped workflows waiting. Preview runs no longer double up on pull request updates, and a release run is never cancelled. doctor and publish --plan now check targets the same way, with plain messages for missing values.
